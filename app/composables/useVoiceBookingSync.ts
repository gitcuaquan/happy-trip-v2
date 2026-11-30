import { ref, reactive, computed, watch } from 'vue'
import {
  aiVoiceService,
  type BookingFormFields,
  type AiVoiceCalculateResponse,
  type AiVoiceCreateOrderResponse,
  type AiVoiceResolveLocationPayload
} from '~/services/ai-voice.service'

export interface VoiceBookingForm {
  pickupArea: string
  pickupWard: string
  pickupDetail: string
  dropoffArea: string
  dropoffWard: string
  dropoffDetail: string
  date: string
  time: string
  car: string
  passengers: string
  notes: string
  customer_name: string
  customer_phone: string
}

export interface CskhHandoffEvent {
  reason: string
  summary?: string
  customerName?: string
  customerPhone?: string
  requestedAt: string
}

export type VoiceToolName =
  | 'list_locations'
  | 'resolve_location'
  | 'update_booking_draft'
  | 'get_booking_state'
  | 'calculate_trip_fare'
  | 'request_cskh_handoff'

const DEFAULT_BOOKING_FORM: VoiceBookingForm = {
  pickupArea: '',
  pickupWard: '',
  pickupDetail: '',
  dropoffArea: '',
  dropoffWard: '',
  dropoffDetail: '',
  date: '',
  time: '',
  car: '',
  passengers: '',
  notes: '',
  customer_name: '',
  customer_phone: ''
}

const PRIORITY_BOOKING_FIELDS: ReadonlyArray<keyof VoiceBookingForm> = [
  'pickupArea',
  'pickupWard',
  'pickupDetail',
  'dropoffArea',
  'dropoffWard',
  'dropoffDetail',
  'date',
  'time',
  'passengers',
  'car',
  'customer_name',
  'customer_phone'
]

const NEXT_QUESTION_HINTS: Record<string, string> = {
  pickupArea: 'Hỏi khách đón ở tỉnh/thành phố hoặc khu vực nào (ví dụ TP.HCM).',
  pickupWard: 'Đã có khu vực đón; hỏi khách đón ở phường/xã nào.',
  pickupDetail: 'Đã có phường đón; hỏi địa chỉ đón chi tiết (số nhà, tên đường hoặc ghi LH nếu chưa rõ).',
  dropoffArea: 'Hỏi khách đi đến tỉnh/thành phố hoặc khu vực nào.',
  dropoffWard: 'Đã có khu vực đến; hỏi điểm đến ở phường/xã nào.',
  dropoffDetail: 'Đã có phường đến; hỏi địa chỉ trả chi tiết (hoặc ghi LH nếu chưa rõ).',
  date: 'Hỏi khách dự kiến khởi hành ngày nào.',
  time: 'Hỏi khách muốn xe đón lúc mấy giờ.',
  passengers: 'Hỏi đoàn đi mấy người (số người lớn, trẻ em) và hành lý.',
  car: 'Tư vấn sức chứa và mời khách chọn xe 5 chỗ hoặc 7 chỗ.',
  customer_name: 'Hỏi họ tên khách hàng để ghi nhận thông tin đặt chuyến.',
  customer_phone: 'Hỏi số điện thoại liên hệ của khách để xác nhận và nhận mã OTP đặt xe.'
}

function parsePassengerCount(raw: string): number {
  const clean = raw.trim()
  if (!clean) return 0

  const matches = [...clean.matchAll(/(\d+)\s*(?:người\s*lớn|trẻ\s*em|người|khách|bé)?/gi)]
  if (!matches.length) return 0

  // Cộng các nhóm "X người lớn, Y trẻ em"; nếu chỉ có 1 số tổng quát thì lấy số đó
  const hasBreakdown = /người\s*lớn/i.test(clean) && /trẻ\s*em/i.test(clean)
  if (hasBreakdown) {
    return matches.reduce((sum, m) => sum + Number(m[1] || 0), 0)
  }

  return Number(matches[0]?.[1] || 0)
}

function buildCapacityWarning(car: string, passengers: string): string | null {
  const total = parsePassengerCount(passengers)
  if (!total) return null

  if (total > 6) {
    return 'Đoàn trên 6 hành khách vượt sức chứa xe 5/7 chỗ — hãy gọi request_cskh_handoff để chuyển bộ phận CSKH tư vấn riêng.'
  }
  if (car.includes('5') && total > 4) {
    return 'Xe 5 chỗ chỉ chở tối đa 4 khách (trẻ em tính 1 khách); gợi ý khách đổi sang xe 7 chỗ (tối đa 6 khách).'
  }
  return null
}

function getRealFarePrice(result: AiVoiceCalculateResponse | null): number {
  if (!result || result.supported === false) return 0
  const raw = result.price || result.discount_price || result.original_price || 0
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : 0
}

export function useVoiceBookingSync(options?: {
  onManualFieldChange?: (changes: Record<string, string>) => void
  onCskhHandoff?: (event: CskhHandoffEvent) => void
}) {
  // Dữ liệu biểu mẫu
  const bookingForm = reactive<VoiceBookingForm>({ ...DEFAULT_BOOKING_FORM })

  // Danh sách các trường người dùng tự sửa bằng tay (bảo vệ không bị AI ghi đè)
  const manualFields = reactive(new Set<keyof VoiceBookingForm>())

  // Trạng thái đồng bộ & tính cước
  const syncStatus = ref<'idle' | 'syncing' | 'synced' | 'calculating' | 'calculated' | 'error'>('idle')
  const syncMessage = ref('')
  const calculationResult = ref<AiVoiceCalculateResponse | null>(null)
  const isCalculating = ref(false)
  const calculateError = ref<string | null>(null)
  const cskhHandoff = ref<CskhHandoffEvent | null>(null)

  // Transcript tracking + sequence guards chống race condition
  let accumulatedTranscript = ''
  let lastSyncedTranscript = ''
  let extractSeq = 0
  let calcSeq = 0
  let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let calcDebounceTimer: ReturnType<typeof setTimeout> | null = null

  const MIN_TRANSCRIPT_LENGTH = 4
  const SYNC_DEBOUNCE_MS = 1000
  const CALC_DEBOUNCE_MS = 700

  /**
   * Danh sách trường còn thiếu theo thứ tự ưu tiên hỏi từng lượt
   */
  const missingFields = computed<Array<keyof VoiceBookingForm>>(() =>
    PRIORITY_BOOKING_FIELDS.filter(key => !bookingForm[key]?.trim())
  )

  /**
   * Gợi ý câu hỏi kế tiếp tự nhiên cho AI dựa trên trường thiếu đầu tiên
   */
  const nextQuestionHint = computed(() => {
    const firstMissing = missingFields.value[0]
    if (!firstMissing) {
      return getRealFarePrice(calculationResult.value) > 0
        ? 'Đã đủ thông tin và có báo giá; mời khách kiểm tra biểu mẫu và xác nhận đặt chuyến.'
        : 'Đã đủ thông tin; hãy gọi calculate_trip_fare để lấy giá cước thật trước khi báo khách.'
    }
    return NEXT_QUESTION_HINTS[firstMissing] || `Hỏi khách bổ sung thông tin ${firstMissing}.`
  })

  const capacityWarning = computed(() => buildCapacityWarning(bookingForm.car, bookingForm.passengers))

  /**
   * Đủ địa chỉ 2 đầu (Area + Ward) và loại xe để gọi tính cước thật
   */
  const isReadyToCalculate = computed(() => {
    const hasPickup = Boolean(bookingForm.pickupArea.trim() && bookingForm.pickupWard.trim())
    const hasDropoff = Boolean(bookingForm.dropoffArea.trim() && bookingForm.dropoffWard.trim())
    return hasPickup && hasDropoff && Boolean(bookingForm.car.trim())
  })

  /**
   * Điều kiện hoàn tất để đặt đơn — bắt buộc có giá cước thật từ hệ thống
   */
  const isReadyToBook = computed(() => {
    return (
      Boolean(bookingForm.pickupArea.trim() && bookingForm.pickupWard.trim())
      && Boolean(bookingForm.dropoffArea.trim() && bookingForm.dropoffWard.trim())
      && Boolean(bookingForm.car.trim())
      && Boolean(bookingForm.customer_phone?.trim())
      && getRealFarePrice(calculationResult.value) > 0
    )
  })

  /**
   * Định dạng giá cước thật (tuyệt đối không tự bịa giá ước tính khi lỗi/chưa tính)
   */
  const formattedPrice = computed(() => {
    if (calculateError.value) return 'Chưa tính được giá'
    const price = getRealFarePrice(calculationResult.value)
    if (price > 0) {
      return new Intl.NumberFormat('vi-VN', { style: 'currency', currency: 'VND' }).format(price)
    }
    return isCalculating.value ? 'Đang tính giá...' : 'Chờ báo giá'
  })

  /**
   * Định dạng khoảng cách thật từ API
   */
  const formattedDistance = computed(() => {
    const distance = calculationResult.value?.distance
    if (!distance || !Number.isFinite(distance) || distance <= 0) return '—'
    return `${distance} km`
  })

  const fareQuote = computed(() => {
    const price = getRealFarePrice(calculationResult.value)
    if (!calculationResult.value || price <= 0) return null
    return {
      price,
      originalPrice: calculationResult.value.original_price ?? price,
      discountPrice: calculationResult.value.discount_price ?? price,
      distance: calculationResult.value.distance ?? null,
      duration: calculationResult.value.duration ?? null,
      carType: calculationResult.value.car_type || bookingForm.car,
      serviceName: calculationResult.value.service_name || null,
      formattedPrice: formattedPrice.value
    }
  })

  /**
   * Merge từng phần (partial update): chỉ cập nhật các trường mới khác rỗng,
   * giữ nguyên dữ liệu đã thu thập từ các lượt trước và bảo vệ manualFields.
   */
  const applyExtractedFields = (fields: Partial<BookingFormFields>, includeContact = false) => {
    if (!fields || typeof fields !== 'object') return false

    const keys: Array<keyof VoiceBookingForm> = [
      'pickupArea',
      'pickupWard',
      'pickupDetail',
      'dropoffArea',
      'dropoffWard',
      'dropoffDetail',
      'date',
      'time',
      'car',
      'passengers',
      'notes',
      ...(includeContact ? ['customer_name', 'customer_phone'] as const : [])
    ]

    let hasChanged = false
    let routeOrCarChanged = false
    const routeOrCarKeys = new Set<keyof VoiceBookingForm>([
      'pickupArea',
      'pickupWard',
      'pickupDetail',
      'dropoffArea',
      'dropoffWard',
      'dropoffDetail',
      'car'
    ])

    for (const key of keys) {
      if (manualFields.has(key)) continue

      const newVal = fields[key]
      if (typeof newVal === 'string' && newVal.trim() !== '' && newVal.trim() !== bookingForm[key]) {
        bookingForm[key] = newVal.trim()
        hasChanged = true
        if (routeOrCarKeys.has(key)) routeOrCarChanged = true
      }
    }

    if (routeOrCarChanged) {
      calculationResult.value = null
      calculateError.value = null
    }

    if (hasChanged) {
      syncStatus.value = 'synced'
      syncMessage.value = '✓ Đã đồng bộ thông tin chuyến đi'
      if (isReadyToCalculate.value) {
        triggerAutoCalculate()
      }
    }

    return hasChanged
  }

  /**
   * Gọi API trích xuất thông tin từ đoạn hội thoại (chống race condition bằng sequence counter)
   */
  const extractFromTranscript = async (transcriptText: string) => {
    if (!transcriptText || transcriptText.trim().length < MIN_TRANSCRIPT_LENGTH) return
    if (transcriptText === lastSyncedTranscript) return

    lastSyncedTranscript = transcriptText
    const currentSeq = ++extractSeq
    syncStatus.value = 'syncing'
    syncMessage.value = 'AI đang phân tích lời nói...'

    try {
      const res = await aiVoiceService.extract({
        transcript: transcriptText,
        draft: { ...bookingForm }
      })

      if (currentSeq !== extractSeq) return

      if (res?.fields) {
        applyExtractedFields(res.fields, true)
      } else {
        syncStatus.value = 'idle'
        syncMessage.value = ''
      }
    } catch (err: unknown) {
      if (currentSeq !== extractSeq) return
      const message = err instanceof Error ? err.message : 'Không thể phân tích thông tin từ lời nói'
      console.warn('[useVoiceBookingSync] Extract API lỗi:', message)
      syncStatus.value = 'error'
      syncMessage.value = message
    }
  }

  /**
   * Tiếp nhận đoạn lời nói mới (delta hoặc full transcript)
   */
  const applySpeech = (speechText: string, immediate = false) => {
    if (!speechText) return

    accumulatedTranscript = (accumulatedTranscript + ' ' + speechText).trim().slice(-12000)

    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer)
      syncDebounceTimer = null
    }

    if (immediate) {
      void extractFromTranscript(accumulatedTranscript)
    } else {
      syncDebounceTimer = setTimeout(() => {
        void extractFromTranscript(accumulatedTranscript)
      }, SYNC_DEBOUNCE_MS)
    }
  }

  /**
   * Tự động gọi API tính cước khi đủ thông tin 2 đầu và loại xe
   */
  const triggerAutoCalculate = () => {
    if (!isReadyToCalculate.value) return

    if (calcDebounceTimer) {
      clearTimeout(calcDebounceTimer)
      calcDebounceTimer = null
    }

    calcDebounceTimer = setTimeout(async () => {
      await calculateFare()
    }, CALC_DEBOUNCE_MS)
  }

  /**
   * Tính cước chuyến đi từ API thật — lỗi hoặc không hỗ trợ thì giữ calculationResult = null
   */
  const calculateFare = async (): Promise<AiVoiceCalculateResponse | null> => {
    if (!isReadyToCalculate.value) return null

    if (calcDebounceTimer) {
      clearTimeout(calcDebounceTimer)
      calcDebounceTimer = null
    }

    const currentSeq = ++calcSeq
    isCalculating.value = true
    calculateError.value = null
    syncStatus.value = 'calculating'
    syncMessage.value = 'Đang tính toán cước chuyến đi...'

    try {
      const payload = {
        pickupArea: bookingForm.pickupArea,
        pickupWard: bookingForm.pickupWard,
        pickupDetail: bookingForm.pickupDetail || 'LH',
        dropoffArea: bookingForm.dropoffArea,
        dropoffWard: bookingForm.dropoffWard,
        dropoffDetail: bookingForm.dropoffDetail || 'LH',
        date: bookingForm.date || '',
        time: bookingForm.time || '',
        car: bookingForm.car
      }

      const res = await aiVoiceService.calculate(payload)
      if (currentSeq !== calcSeq) return null

      const validPrice = getRealFarePrice(res)
      if (res?.supported === false || validPrice <= 0) {
        calculationResult.value = null
        calculateError.value = res?.message || res?.error || 'Tuyến đường hoặc loại xe này chưa hỗ trợ báo giá tự động.'
        syncStatus.value = 'error'
        syncMessage.value = calculateError.value
        return null
      }

      calculationResult.value = res
      calculateError.value = null
      syncStatus.value = 'calculated'
      syncMessage.value = '✓ Đã cập nhật giá cước lộ trình'
      return res
    } catch (err: unknown) {
      if (currentSeq !== calcSeq) return null
      const detail = err as { data?: { message?: string }, statusMessage?: string, message?: string }
      const message = detail?.data?.message || detail?.statusMessage || detail?.message || 'Chưa tính được cước từ hệ thống'
      console.warn('[useVoiceBookingSync] Lỗi tính cước:', message)
      calculationResult.value = null
      calculateError.value = message
      syncStatus.value = 'error'
      syncMessage.value = message
      return null
    } finally {
      if (currentSeq === calcSeq) {
        isCalculating.value = false
      }
    }
  }

  /**
   * Thực thi 6 tool gọi từ OpenAI Realtime DataChannel
   */
  const handleToolCall = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    switch (name as VoiceToolName) {
      case 'list_locations': {
        try {
          const res = await aiVoiceService.listLocations({
            city: typeof args.city === 'string' ? args.city : undefined,
            query: typeof args.query === 'string' ? args.query : undefined
          })
          return { ok: true, ...res }
        } catch (err: unknown) {
          const detail = err as { data?: { message?: string }, statusMessage?: string, message?: string }
          return {
            ok: false,
            error: detail?.data?.message || detail?.statusMessage || detail?.message || 'Không lấy được danh sách địa điểm.'
          }
        }
      }

      case 'resolve_location': {
        try {
          const payload = args as AiVoiceResolveLocationPayload
          const res = await aiVoiceService.resolveLocation(payload)
          return { ok: true, ...res }
        } catch (err: unknown) {
          const detail = err as { data?: { message?: string }, statusMessage?: string, message?: string }
          return {
            ok: false,
            supported: false,
            error: detail?.data?.message || detail?.statusMessage || detail?.message || 'Không tra cứu được địa điểm.'
          }
        }
      }

      case 'update_booking_draft': {
        const incoming = (args.fields && typeof args.fields === 'object'
          ? args.fields
          : args) as Partial<BookingFormFields>

        const updated = applyExtractedFields(incoming, true)
        return {
          ok: true,
          updated,
          currentForm: { ...bookingForm },
          missingFields: missingFields.value,
          nextQuestionHint: nextQuestionHint.value,
          capacityWarning: capacityWarning.value,
          readyToCalculate: isReadyToCalculate.value,
          fareQuote: fareQuote.value,
          manualFields: [...manualFields]
        }
      }

      case 'get_booking_state': {
        return {
          ok: true,
          currentForm: { ...bookingForm },
          missingFields: missingFields.value,
          nextQuestionHint: nextQuestionHint.value,
          capacityWarning: capacityWarning.value,
          readyToCalculate: isReadyToCalculate.value,
          fareQuote: fareQuote.value,
          calculateError: calculateError.value
        }
      }

      case 'calculate_trip_fare': {
        if (args && typeof args === 'object') {
          applyExtractedFields(args as Partial<BookingFormFields>)
        }

        if (!isReadyToCalculate.value) {
          return {
            ok: false,
            readyToCalculate: false,
            missingFields: missingFields.value,
            nextQuestionHint: nextQuestionHint.value,
            error: 'Chưa đủ điểm đón, điểm đến (tỉnh/thành + phường/xã) và loại xe để tính cước.'
          }
        }

        const result = await calculateFare()
        if (!result) {
          return {
            ok: false,
            supported: false,
            fareQuote: null,
            error: calculateError.value || 'Không tính được cước cho lộ trình này.'
          }
        }

        return {
          ok: true,
          supported: true,
          fareQuote: fareQuote.value
        }
      }

      case 'request_cskh_handoff': {
        const handoff: CskhHandoffEvent = {
          reason: typeof args.reason === 'string' && args.reason.trim()
            ? args.reason.trim()
            : 'Yêu cầu cần nhân viên CSKH tư vấn và báo giá trực tiếp.',
          summary: typeof args.summary === 'string' ? args.summary.trim() : undefined,
          customerName: typeof args.customer_name === 'string' ? args.customer_name.trim() : bookingForm.customer_name || undefined,
          customerPhone: typeof args.customer_phone === 'string' ? args.customer_phone.trim() : bookingForm.customer_phone || undefined,
          requestedAt: new Date().toISOString()
        }
        cskhHandoff.value = handoff
        options?.onCskhHandoff?.(handoff)
        return {
          ok: true,
          handedOff: true,
          handoff
        }
      }

      default:
        return {
          ok: false,
          error: `Tool không được hỗ trợ: ${name}`
        }
    }
  }

  /**
   * Người dùng sửa một trường bằng tay -> đánh dấu bảo vệ và kích hoạt đồng bộ
   */
  const updateField = (key: keyof VoiceBookingForm, value: string) => {
    bookingForm[key] = value
    manualFields.add(key)

    if (options?.onManualFieldChange) {
      options.onManualFieldChange({ [key]: value })
    }

    if (['pickupArea', 'pickupWard', 'pickupDetail', 'dropoffArea', 'dropoffWard', 'dropoffDetail', 'car'].includes(key)) {
      calculationResult.value = null
      calculateError.value = null
      if (isReadyToCalculate.value) {
        triggerAutoCalculate()
      }
    }
  }

  /**
   * Tạo đơn đặt xe chính thức (chỉ cho phép khi đã có giá thật từ hệ thống)
   */
  const createBookingOrder = async (): Promise<AiVoiceCreateOrderResponse> => {
    if (!bookingForm.customer_phone?.trim()) {
      throw new Error('Vui lòng nhập số điện thoại để hoàn tất đặt chuyến')
    }

    const realPrice = getRealFarePrice(calculationResult.value)
    if (realPrice <= 0) {
      throw new Error(calculateError.value || 'Chưa có giá cước hợp lệ từ hệ thống. Vui lòng tính giá trước khi đặt chuyến.')
    }

    const payload = {
      customer_name: bookingForm.customer_name || 'Khách hàng',
      customer_phone: bookingForm.customer_phone.trim(),
      pickupArea: bookingForm.pickupArea,
      pickupWard: bookingForm.pickupWard,
      pickupDetail: bookingForm.pickupDetail,
      dropoffArea: bookingForm.dropoffArea,
      dropoffWard: bookingForm.dropoffWard,
      dropoffDetail: bookingForm.dropoffDetail,
      date: bookingForm.date,
      time: bookingForm.time,
      car: bookingForm.car,
      passengers: bookingForm.passengers,
      notes: bookingForm.notes,
      price: realPrice,
      distance: calculationResult.value?.distance
    }

    return await aiVoiceService.createOrder(payload)
  }

  /**
   * Đặt lại biểu mẫu về ban đầu
   */
  const resetForm = () => {
    if (syncDebounceTimer) clearTimeout(syncDebounceTimer)
    if (calcDebounceTimer) clearTimeout(calcDebounceTimer)

    extractSeq++
    calcSeq++
    accumulatedTranscript = ''
    lastSyncedTranscript = ''
    manualFields.clear()

    Object.assign(bookingForm, DEFAULT_BOOKING_FORM)
    calculationResult.value = null
    isCalculating.value = false
    calculateError.value = null
    cskhHandoff.value = null
    syncStatus.value = 'idle'
    syncMessage.value = ''
  }

  // Tự động kiểm tra tính cước nếu loại xe thay đổi
  watch(
    () => bookingForm.car,
    () => {
      if (isReadyToCalculate.value) {
        triggerAutoCalculate()
      }
    }
  )

  const getResumeContext = () => ({
    bookingForm: { ...bookingForm },
    missingFields: [...missingFields.value],
    fareQuote: fareQuote.value
  })

  return {
    bookingForm,
    manualFields,
    missingFields,
    nextQuestionHint,
    capacityWarning,
    fareQuote,
    cskhHandoff,
    syncStatus,
    syncMessage,
    calculationResult,
    isCalculating,
    calculateError,
    isReadyToCalculate,
    isReadyToBook,
    formattedPrice,
    formattedDistance,
    applySpeech,
    applyExtractedFields,
    updateField,
    calculateFare,
    handleToolCall,
    getResumeContext,
    createBookingOrder,
    resetForm
  }
}
