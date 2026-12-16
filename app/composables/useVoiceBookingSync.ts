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

const TEXT_DEBOUNCE_FIELDS = new Set<keyof VoiceBookingForm>([
  'pickupDetail',
  'dropoffDetail',
  'passengers',
  'notes',
  'customer_name',
  'customer_phone'
])

const CALC_RELEVANT_FIELDS = new Set<keyof VoiceBookingForm>([
  'pickupArea',
  'pickupWard',
  'pickupDetail',
  'dropoffArea',
  'dropoffWard',
  'dropoffDetail',
  'date',
  'time',
  'car'
])

const SERVICE_ID_5 = '66947d0917482239472b9807'
const SERVICE_ID_7 = '66947cea17482239472b88e8'

function normalizeFieldValue(key: keyof VoiceBookingForm, raw: string): string {
  const val = String(raw || '').trim()
  if (!val) return ''

  if (key === 'car') {
    if (val.includes('7')) return '7 chỗ'
    if (val.includes('5')) return '5 chỗ'
    return ''
  }

  if (key === 'date') {
    if (/^\d{4}-\d{2}-\d{2}$/.test(val)) return val
    const dmy = val.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
    if (dmy?.[1] && dmy[2] && dmy[3]) {
      return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`
    }
    return ''
  }

  if (key === 'time') {
    if (/^([01]\d|2[0-3]):[0-5]\d$/.test(val)) return val
    const tm = val.match(/(\d{1,2})\s*(?::|h|giờ)\s*(\d{1,2})?/i)
    if (tm?.[1]) {
      const hh = Number(tm[1])
      const mm = Number(tm[2] || 0)
      if (hh >= 0 && hh <= 23 && mm >= 0 && mm <= 59) {
        return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
      }
    }
    return ''
  }

  if (key === 'customer_phone') {
    return val.replace(/[\s.-]+/g, '')
  }

  return val
}

function parsePassengerCount(raw: string): number {
  const clean = raw.trim()
  if (!clean) return 0

  const matches = [...clean.matchAll(/(\d+)\s*(?:người\s*lớn|trẻ\s*em|người|khách|bé)?/gi)]
  if (!matches.length) return 0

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

  // Đánh dấu địa điểm đã được xác minh qua resolve_location để extract fallback không ghi đè thô
  const verifiedLocations = reactive({
    pickup: false,
    dropoff: false
  })

  // Trạng thái đồng bộ & tính cước
  const syncStatus = ref<'idle' | 'syncing' | 'synced' | 'calculating' | 'calculated' | 'error'>('idle')
  const syncMessage = ref('')
  const calculationResult = ref<AiVoiceCalculateResponse | null>(null)
  const isCalculating = ref(false)
  const calculateError = ref<string | null>(null)
  const cskhHandoff = ref<CskhHandoffEvent | null>(null)

  // Transcript tracking + sequence guards chống race condition & gọi trùng
  let accumulatedTranscript = ''
  let lastSyncedTranscript = ''
  let lastToolActivityAt = 0
  let extractSeq = 0
  let calcSeq = 0
  let lastCalculatedKey = ''
  let inFlightCalcKey = ''
  let inFlightCalcPromise: Promise<AiVoiceCalculateResponse | null> | null = null
  let pendingManualChanges: Record<string, string> = {}
  let syncDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let calcDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let manualUpdateTimer: ReturnType<typeof setTimeout> | null = null

  const MIN_TRANSCRIPT_LENGTH = 6
  const SYNC_DEBOUNCE_MS = 2200
  const CALC_DEBOUNCE_MS = 700
  const DETAIL_CALC_DEBOUNCE_MS = 1100
  const MANUAL_NOTIFY_DEBOUNCE_MS = 900

  const isSameEndpoint = computed(() => {
    const pA = bookingForm.pickupArea.trim()
    const pW = bookingForm.pickupWard.trim()
    const dA = bookingForm.dropoffArea.trim()
    const dW = bookingForm.dropoffWard.trim()
    return Boolean(pA && pW && dA && dW && pA === dA && pW === dW)
  })

  /**
   * Danh sách trường còn thiếu theo thứ tự ưu tiên hỏi từng lượt
   */
  const missingFields = computed<Array<keyof VoiceBookingForm>>(() =>
    PRIORITY_BOOKING_FIELDS.filter(key => !bookingForm[key]?.trim())
  )

  const capacityWarning = computed(() => buildCapacityWarning(bookingForm.car, bookingForm.passengers))

  /**
   * Gợi ý câu hỏi kế tiếp tự nhiên cho AI dựa trên cảnh báo hoặc trường thiếu đầu tiên
   */
  const nextQuestionHint = computed(() => {
    if (capacityWarning.value) {
      return capacityWarning.value
    }
    if (isSameEndpoint.value) {
      return 'Điểm đón và điểm đến đang trùng cùng phường/xã; hỏi lại khách điểm đến chính xác.'
    }
    const firstMissing = missingFields.value[0]
    if (!firstMissing) {
      return getRealFarePrice(calculationResult.value) > 0
        ? 'Đã đủ thông tin và có báo giá; mời khách kiểm tra biểu mẫu và xác nhận đặt chuyến.'
        : 'Đã đủ thông tin; hãy gọi calculate_trip_fare để lấy giá cước thật trước khi báo khách.'
    }
    return NEXT_QUESTION_HINTS[firstMissing] || `Hỏi khách bổ sung thông tin ${firstMissing}.`
  })

  /**
   * Đủ địa chỉ 2 đầu (Area + Ward), không trùng nhau và có loại xe để gọi tính cước thật
   */
  const isReadyToCalculate = computed(() => {
    const hasPickup = Boolean(bookingForm.pickupArea.trim() && bookingForm.pickupWard.trim())
    const hasDropoff = Boolean(bookingForm.dropoffArea.trim() && bookingForm.dropoffWard.trim())
    return hasPickup && hasDropoff && !isSameEndpoint.value && Boolean(bookingForm.car.trim())
  })

  /**
   * Điều kiện hoàn tất để đặt đơn — bắt buộc có giá cước thật từ hệ thống
   */
  const isReadyToBook = computed(() => {
    return (
      Boolean(bookingForm.pickupArea.trim() && bookingForm.pickupWard.trim())
      && Boolean(bookingForm.dropoffArea.trim() && bookingForm.dropoffWard.trim())
      && !isSameEndpoint.value
      && Boolean(bookingForm.car.trim())
      && Boolean(bookingForm.customer_phone?.trim())
      && !capacityWarning.value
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

  const formattedDuration = computed(() => {
    const minutes = calculationResult.value?.duration
    if (!minutes || !Number.isFinite(minutes) || minutes <= 0) return ''
    if (minutes < 60) return `~${Math.round(minutes)} phút`
    const hrs = Math.floor(minutes / 60)
    const mins = Math.round(minutes % 60)
    return mins > 0 ? `~${hrs} giờ ${mins} phút` : `~${hrs} giờ`
  })

  /**
   * Giá tham khảo cho cả xe 5 chỗ & 7 chỗ từ previews (nếu partner trả về)
   */
  const carPriceHints = computed(() => {
    const previews = calculationResult.value?.previews
    if (!Array.isArray(previews) || previews.length === 0) {
      return { fiveSeat: 0, sevenSeat: 0 }
    }
    const findPrice = (serviceId: string) => {
      const item = previews.find(p => p.id_service === serviceId)
      return Number(item?.price_guest_after || item?.price_guest || item?.price || 0) || 0
    }
    return {
      fiveSeat: findPrice(SERVICE_ID_5),
      sevenSeat: findPrice(SERVICE_ID_7)
    }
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

  function buildCalcKey(): string {
    return [
      bookingForm.pickupArea.trim(),
      bookingForm.pickupWard.trim(),
      bookingForm.pickupDetail.trim() || 'LH',
      bookingForm.dropoffArea.trim(),
      bookingForm.dropoffWard.trim(),
      bookingForm.dropoffDetail.trim() || 'LH',
      bookingForm.date.trim(),
      bookingForm.time.trim(),
      bookingForm.car.trim()
    ].join('|')
  }

  /**
   * Merge từng phần (partial update): chỉ cập nhật các trường mới khác rỗng,
   * xóa phường cũ nếu tỉnh/thành thay đổi mà không kèm phường mới, bảo vệ manualFields.
   */
  const applyExtractedFields = (
    fields: Partial<BookingFormFields>,
    includeContact = false,
    fromFallbackExtract = false
  ) => {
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
    let calcFieldChanged = false
    let detailOnlyChanged = false
    let nonDetailCalcChanged = false

    const prevPickupArea = bookingForm.pickupArea
    const prevDropoffArea = bookingForm.dropoffArea

    for (const key of keys) {
      if (manualFields.has(key)) continue
      if (fromFallbackExtract) {
        if ((key === 'pickupArea' || key === 'pickupWard') && verifiedLocations.pickup) continue
        if ((key === 'dropoffArea' || key === 'dropoffWard') && verifiedLocations.dropoff) continue
      }

      const rawVal = fields[key]
      if (typeof rawVal !== 'string' || rawVal.trim() === '') continue

      const normalized = normalizeFieldValue(key, rawVal)
      if (!normalized || normalized === bookingForm[key]) continue

      bookingForm[key] = normalized
      hasChanged = true

      if (CALC_RELEVANT_FIELDS.has(key)) {
        calcFieldChanged = true
        if (key === 'pickupDetail' || key === 'dropoffDetail') {
          detailOnlyChanged = true
        } else {
          nonDetailCalcChanged = true
        }
      }
    }

    // Nếu tỉnh/thành thay đổi sang tỉnh khác mà lượt này không truyền phường mới -> xóa phường cũ tránh sai cặp (Tỉnh mới, Phường cũ)
    if (bookingForm.pickupArea !== prevPickupArea && !fields.pickupWard && !manualFields.has('pickupWard')) {
      if (bookingForm.pickupWard) {
        bookingForm.pickupWard = ''
        verifiedLocations.pickup = false
        nonDetailCalcChanged = true
        calcFieldChanged = true
      }
    }
    if (bookingForm.dropoffArea !== prevDropoffArea && !fields.dropoffWard && !manualFields.has('dropoffWard')) {
      if (bookingForm.dropoffWard) {
        bookingForm.dropoffWard = ''
        verifiedLocations.dropoff = false
        nonDetailCalcChanged = true
        calcFieldChanged = true
      }
    }

    if (calcFieldChanged) {
      lastCalculatedKey = ''
      calculationResult.value = null
      calculateError.value = null
    }

    if (hasChanged) {
      syncStatus.value = 'synced'
      syncMessage.value = '✓ Đã đồng bộ thông tin chuyến đi'
      if (isReadyToCalculate.value && (nonDetailCalcChanged || detailOnlyChanged)) {
        triggerAutoCalculate(nonDetailCalcChanged ? CALC_DEBOUNCE_MS : DETAIL_CALC_DEBOUNCE_MS)
      }
    }

    return hasChanged
  }

  /**
   * Gọi API trích xuất dự phòng từ đoạn hội thoại (chỉ chạy khi WebRTC tool không vừa xử lý)
   */
  const extractFromTranscript = async (transcriptText: string) => {
    if (!transcriptText || transcriptText.trim().length < MIN_TRANSCRIPT_LENGTH) return
    if (transcriptText === lastSyncedTranscript) return
    if (Date.now() - lastToolActivityAt < 2000) {
      lastSyncedTranscript = transcriptText
      return
    }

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
      if (Date.now() - lastToolActivityAt < 1800) {
        syncStatus.value = 'idle'
        return
      }

      if (res?.fields) {
        applyExtractedFields(res.fields, true, true)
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
   * Tiếp nhận đoạn lời nói mới (chỉ làm fallback nếu WebRTC tool chưa cập nhật)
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
  const triggerAutoCalculate = (delayMs = CALC_DEBOUNCE_MS) => {
    if (!isReadyToCalculate.value) return

    if (calcDebounceTimer) {
      clearTimeout(calcDebounceTimer)
      calcDebounceTimer = null
    }

    calcDebounceTimer = setTimeout(async () => {
      calcDebounceTimer = null
      await calculateFare()
    }, delayMs)
  }

  /**
   * Tính cước chuyến đi từ API thật — có dedupe theo calcKey và chống race condition
   */
  const calculateFare = async (): Promise<AiVoiceCalculateResponse | null> => {
    if (isSameEndpoint.value) {
      calculationResult.value = null
      calculateError.value = 'Điểm đón và điểm đến đang trùng cùng phường/xã.'
      return null
    }

    if (!isReadyToCalculate.value) return null

    if (calcDebounceTimer) {
      clearTimeout(calcDebounceTimer)
      calcDebounceTimer = null
    }

    const calcKey = buildCalcKey()
    if (calcKey === lastCalculatedKey && getRealFarePrice(calculationResult.value) > 0) {
      return calculationResult.value
    }

    if (calcKey === inFlightCalcKey && inFlightCalcPromise) {
      return await inFlightCalcPromise
    }

    const currentSeq = ++calcSeq
    inFlightCalcKey = calcKey
    isCalculating.value = true
    calculateError.value = null
    syncStatus.value = 'calculating'
    syncMessage.value = 'Đang tính toán cước chuyến đi...'

    const task = (async (): Promise<AiVoiceCalculateResponse | null> => {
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
          lastCalculatedKey = ''
          calculateError.value = res?.message || res?.error || 'Tuyến đường hoặc loại xe này chưa hỗ trợ báo giá tự động.'
          syncStatus.value = 'error'
          syncMessage.value = calculateError.value
          return null
        }

        calculationResult.value = res
        lastCalculatedKey = calcKey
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
        lastCalculatedKey = ''
        calculateError.value = message
        syncStatus.value = 'error'
        syncMessage.value = message
        return null
      } finally {
        if (inFlightCalcKey === calcKey) {
          inFlightCalcKey = ''
          inFlightCalcPromise = null
        }
        if (currentSeq === calcSeq) {
          isCalculating.value = false
        }
      }
    })()

    inFlightCalcPromise = task
    return await task
  }

  /**
   * Bảo đảm đã hoàn tất tính giá mới nhất trước khi bấm xác nhận đặt chuyến
   */
  const ensureLatestFare = async (): Promise<AiVoiceCalculateResponse | null> => {
    if (calcDebounceTimer) {
      clearTimeout(calcDebounceTimer)
      calcDebounceTimer = null
      return await calculateFare()
    }
    if (inFlightCalcPromise) {
      return await inFlightCalcPromise
    }
    const calcKey = buildCalcKey()
    if (isReadyToCalculate.value && (calcKey !== lastCalculatedKey || getRealFarePrice(calculationResult.value) <= 0)) {
      return await calculateFare()
    }
    return calculationResult.value
  }

  /**
   * Thực thi 6 tool gọi từ OpenAI Realtime DataChannel
   */
  const handleToolCall = async (name: string, args: Record<string, unknown>): Promise<Record<string, unknown>> => {
    lastToolActivityAt = Date.now()
    if (syncDebounceTimer) {
      clearTimeout(syncDebounceTimer)
      syncDebounceTimer = null
    }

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
          const role = payload.role === 'dropoff' ? 'dropoff' : 'pickup'

          // Tự động đồng bộ địa danh đã chuẩn hóa (hoặc tỉnh mới xác định) vào biểu mẫu
          const resolvedCity = typeof res.city === 'string' ? res.city : (typeof res.area === 'string' ? res.area : '')
          const resolvedWard = typeof res.ward === 'string' ? res.ward : ''
          const resolvedDetail = typeof res.detail === 'string' && res.detail !== 'LH' ? res.detail : ''

          if (res.found) {
            verifiedLocations[role] = true
            if (role === 'pickup') {
              applyExtractedFields({
                pickupArea: resolvedCity,
                pickupWard: resolvedWard,
                ...(resolvedDetail ? { pickupDetail: resolvedDetail } : {})
              })
            } else {
              applyExtractedFields({
                dropoffArea: resolvedCity,
                dropoffWard: resolvedWard,
                ...(resolvedDetail ? { dropoffDetail: resolvedDetail } : {})
              })
            }
          } else if (resolvedCity) {
            verifiedLocations[role] = false
            if (role === 'pickup' && resolvedCity !== bookingForm.pickupArea) {
              applyExtractedFields({ pickupArea: resolvedCity })
            } else if (role === 'dropoff' && resolvedCity !== bookingForm.dropoffArea) {
              applyExtractedFields({ dropoffArea: resolvedCity })
            }
          }

          return {
            ok: true,
            ...res,
            currentForm: { ...bookingForm },
            missingFields: missingFields.value
          }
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
          isSameEndpoint: isSameEndpoint.value,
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
          isSameEndpoint: isSameEndpoint.value,
          readyToCalculate: isReadyToCalculate.value,
          fareQuote: fareQuote.value,
          calculateError: calculateError.value
        }
      }

      case 'calculate_trip_fare': {
        if (args && typeof args === 'object') {
          applyExtractedFields(args as Partial<BookingFormFields>)
        }

        if (isSameEndpoint.value) {
          return {
            ok: false,
            supported: false,
            error: 'Điểm đón và điểm đến đang trùng cùng phường/xã. Vui lòng hỏi lại khách.'
          }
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
          fareQuote: fareQuote.value,
          carPriceHints: carPriceHints.value,
          missingFields: missingFields.value,
          nextQuestionHint: nextQuestionHint.value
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

  function flushManualNotify() {
    if (manualUpdateTimer) {
      clearTimeout(manualUpdateTimer)
      manualUpdateTimer = null
    }
    const keys = Object.keys(pendingManualChanges)
    if (keys.length > 0 && options?.onManualFieldChange) {
      const batch = { ...pendingManualChanges }
      pendingManualChanges = {}
      options.onManualFieldChange(batch)
    }
  }

  /**
   * Người dùng sửa một trường bằng tay -> đánh dấu bảo vệ và kích hoạt đồng bộ
   */
  const updateField = (key: keyof VoiceBookingForm, value: string, opts?: { immediate?: boolean }) => {
    const cleaned = (key === 'date' || key === 'time' || key === 'car')
      ? (normalizeFieldValue(key, value) || value)
      : value

    if (bookingForm[key] === cleaned) return
    bookingForm[key] = cleaned
    manualFields.add(key)

    if (key === 'pickupArea' || key === 'pickupWard') verifiedLocations.pickup = true
    if (key === 'dropoffArea' || key === 'dropoffWard') verifiedLocations.dropoff = true

    if (options?.onManualFieldChange) {
      pendingManualChanges[key] = cleaned
      if (!opts?.immediate && TEXT_DEBOUNCE_FIELDS.has(key)) {
        if (manualUpdateTimer) clearTimeout(manualUpdateTimer)
        manualUpdateTimer = setTimeout(flushManualNotify, MANUAL_NOTIFY_DEBOUNCE_MS)
      } else {
        flushManualNotify()
      }
    }

    if (CALC_RELEVANT_FIELDS.has(key)) {
      lastCalculatedKey = ''
      calculationResult.value = null
      calculateError.value = null

      if (isSameEndpoint.value) {
        if (calcDebounceTimer) {
          clearTimeout(calcDebounceTimer)
          calcDebounceTimer = null
        }
        calculateError.value = 'Điểm đón và điểm đến đang trùng cùng phường/xã.'
        return
      }

      if (isReadyToCalculate.value) {
        const isDetail = key === 'pickupDetail' || key === 'dropoffDetail'
        triggerAutoCalculate(isDetail && !opts?.immediate ? DETAIL_CALC_DEBOUNCE_MS : CALC_DEBOUNCE_MS)
      }
    }
  }

  /**
   * Khi ô địa chỉ chi tiết mất focus: gửi cập nhật và tính giá ngay nếu có thay đổi
   */
  const flushDetailBlur = () => {
    flushManualNotify()
    if (calcDebounceTimer) {
      clearTimeout(calcDebounceTimer)
      calcDebounceTimer = null
      if (isReadyToCalculate.value) {
        void calculateFare()
      }
    }
  }

  /**
   * Điền sẵn thông tin tài khoản đã đăng nhập (không khóa manualFields)
   */
  const prefillCustomer = (name?: string, phone?: string) => {
    if (name?.trim() && !bookingForm.customer_name && !manualFields.has('customer_name')) {
      bookingForm.customer_name = name.trim()
    }
    if (phone?.trim() && !bookingForm.customer_phone && !manualFields.has('customer_phone')) {
      bookingForm.customer_phone = normalizeFieldValue('customer_phone', phone)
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
    if (manualUpdateTimer) clearTimeout(manualUpdateTimer)
    syncDebounceTimer = null
    calcDebounceTimer = null
    manualUpdateTimer = null
    pendingManualChanges = {}

    extractSeq++
    calcSeq++
    accumulatedTranscript = ''
    lastSyncedTranscript = ''
    lastToolActivityAt = 0
    lastCalculatedKey = ''
    inFlightCalcKey = ''
    inFlightCalcPromise = null
    manualFields.clear()
    verifiedLocations.pickup = false
    verifiedLocations.dropoff = false

    Object.assign(bookingForm, DEFAULT_BOOKING_FORM)
    calculationResult.value = null
    isCalculating.value = false
    calculateError.value = null
    cskhHandoff.value = null
    syncStatus.value = 'idle'
    syncMessage.value = ''
  }

  // Tự động kiểm tra tính cước nếu loại xe thay đổi qua AI hoặc thao tác trực tiếp
  watch(
    () => bookingForm.car,
    () => {
      if (isReadyToCalculate.value && buildCalcKey() !== lastCalculatedKey) {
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
    isSameEndpoint,
    fareQuote,
    carPriceHints,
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
    formattedDuration,
    applySpeech,
    applyExtractedFields,
    updateField,
    flushDetailBlur,
    ensureLatestFare,
    prefillCustomer,
    calculateFare,
    handleToolCall,
    getResumeContext,
    createBookingOrder,
    resetForm
  }
}
