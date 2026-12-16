<script setup lang="ts">
import { ref, watch, computed, nextTick, onUnmounted } from 'vue'
import { CalendarDate, Time, today, getLocalTimeZone } from '@internationalized/date'
import { useTripVoice, useVoiceModalState } from '~/composables/useTripVoice'
import { useVoiceBookingSync, type VoiceBookingForm, type CskhHandoffEvent } from '~/composables/useVoiceBookingSync'
import { customerService } from '~/services/customer.service'
import { orderService } from '~/services/order.service'
import { aiVoiceService, type AiVoiceCreateOrderResponse } from '~/services/ai-voice.service'
import { downloadVoiceLogFile } from '~/utils/voice-log-export'
import type { CreateOrderByAjaxPayload } from '~/type'

interface Props {
  modelValue?: boolean
}

const props = defineProps<Props>()
const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'order-created', order: AiVoiceCreateOrderResponse): void
}>()

const modalState = useVoiceModalState()
const isOpen = computed({
  get: () => {
    if (typeof props.modelValue === 'boolean') return props.modelValue
    return modalState.value
  },
  set: (val: boolean) => {
    modalState.value = val
    emit('update:modelValue', val)
  }
})

// Composables
const voice = useTripVoice()
const sync = useVoiceBookingSync({
  onManualFieldChange: (changes) => {
    voice.sendManualUpdate(changes, sync.missingFields.value)
  }
})
voice.setToolHandler(sync.handleToolCall)
voice.setResumeContextProvider(sync.getResumeContext)

// Người dùng sửa tay một trường -> đánh dấu bảo vệ, tránh AI ghi đè
const handleFieldInput = (key: keyof VoiceBookingForm, event: Event) => {
  const target = event.target as HTMLInputElement | HTMLTextAreaElement | null
  sync.updateField(key, target?.value ?? '')
}

// Lắng nghe transcript giọng nói từ voice composable đẩy sang sync composable
const stopSpeechListener = voice.onSpeechDelta((delta) => {
  sync.applySpeech(delta)
})

// Trạng thái cục bộ modal
const isRequestingPermission = ref(false)
const showOtpStep = ref(false)
const isSubmittingOrder = ref(false)
const orderSuccessData = ref<AiVoiceCreateOrderResponse | null>(null)
const orderSubmitError = ref<string | null>(null)
const formError = ref<string | null>(null)
const copiedOrderCode = ref(false)

// Bước xác thực OTP — dùng chung API với luồng đặt tay (OrderContactModal)
const otpValue = ref<string[]>([])
const otpLoading = ref(false)
const otpSending = ref(false)
const otpSent = ref(false)
const otpError = ref<string | null>(null)
const resendCooldown = ref(0)
let resendTimer: ReturnType<typeof setInterval> | null = null

const { token, getCustomer, isLoggedIn, setAuth, syncMe } = useAuth()

// Đồng bộ thông tin khách đã đăng nhập vào form (không khóa manualFields)
watch(
  getCustomer,
  (cust) => {
    if (cust && isOpen.value) {
      sync.prefillCustomer(cust.full_name, cust.phone)
    }
  },
  { immediate: true }
)

// Người dùng chủ động nhập tay (bỏ qua bước chờ kết nối giọng nói)
const isManualEntry = ref(false)
const isVoiceBootstrapping = ref(false)
const cskhSubmitted = ref(false)
let voiceBootstrapTimer: ReturnType<typeof setTimeout> | null = null

// Form khách hàng bổ sung khi xác nhận đặt đơn
const customerName = ref('')
const customerPhone = ref('')

// ─── Tiện ích ngày giờ ───────────────────────────────────
const pad2 = (value: number) => String(value).padStart(2, '0')

const toDateInput = (date: Date) =>
  `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

const toTimeInput = (date: Date) => `${pad2(date.getHours())}:${pad2(date.getMinutes())}`

const ensureDefaultDateTime = () => {
  if (sync.bookingForm.date && sync.bookingForm.time) return
  const suggested = new Date(Date.now() + 30 * 60 * 1000)
  suggested.setSeconds(0, 0)
  const roundedMinutes = Math.ceil(suggested.getMinutes() / 5) * 5
  if (roundedMinutes >= 60) {
    suggested.setHours(suggested.getHours() + 1, 0, 0, 0)
  } else {
    suggested.setMinutes(roundedMinutes, 0, 0)
  }
  if (!sync.bookingForm.date) sync.bookingForm.date = toDateInput(suggested)
  if (!sync.bookingForm.time) sync.bookingForm.time = toTimeInput(suggested)
}

const minCalendarDate = computed(() => today(getLocalTimeZone()))

const departureCalendarDate = computed<CalendarDate | null>({
  get: () => {
    const value = sync.bookingForm.date
    if (!value) return null
    const [year, month, day] = value.split('-').map(Number)
    if (!year || !month || !day) return null
    return new CalendarDate(year, month, day)
  },
  set: (value) => {
    if (!value) {
      sync.updateField('date', '')
      return
    }
    sync.updateField('date', `${value.year}-${pad2(value.month)}-${pad2(value.day)}`)
  }
})

const departureTimeValue = computed<Time | null>({
  get: () => {
    const [hour, minute] = (sync.bookingForm.time || '').split(':').map(Number)
    if (Number.isNaN(hour) || Number.isNaN(minute)) return null
    return new Time(hour, minute)
  },
  set: (value) => {
    if (!value) {
      sync.updateField('time', '')
      return
    }
    sync.updateField('time', `${pad2(value.hour)}:${pad2(value.minute)}`)
  }
})

const departureDateLabel = computed(() => {
  if (!sync.bookingForm.date) return 'Chọn ngày khởi hành'
  const date = new Date(`${sync.bookingForm.date}T00:00:00`)
  if (Number.isNaN(date.getTime())) return 'Chọn ngày khởi hành'
  return new Intl.DateTimeFormat('vi-VN', {
    weekday: 'long',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric'
  }).format(date)
})

const departureShortDate = computed(() => {
  if (!sync.bookingForm.date) return ''
  const [year, month, day] = sync.bookingForm.date.split('-')
  if (!year || !month || !day) return sync.bookingForm.date
  return `${day}/${month}/${year}`
})

// ─── Trạng thái kết nối / skeleton ───────────────────────
const clearVoiceBootstrapTimer = () => {
  if (voiceBootstrapTimer) {
    clearTimeout(voiceBootstrapTimer)
    voiceBootstrapTimer = null
  }
}

const beginVoiceBootstrap = () => {
  isVoiceBootstrapping.value = true
  clearVoiceBootstrapTimer()
  voiceBootstrapTimer = setTimeout(() => {
    isVoiceBootstrapping.value = false
  }, 12000)
}

const endVoiceBootstrap = () => {
  isVoiceBootstrapping.value = false
  clearVoiceBootstrapTimer()
}

const showConnectingSkeleton = computed(() =>
  voice.permissionStatus.value === 'granted'
  && voice.isConnecting.value
  && !voice.isConnected.value
  && !isManualEntry.value
  && !showOtpStep.value
  && !orderSuccessData.value
)

watch(
  () => voice.isConnected.value,
  (connected) => {
    if (connected) endVoiceBootstrap()
  }
)

watch(
  () => voice.isConnecting.value,
  (connecting) => {
    if (!connecting) endVoiceBootstrap()
  }
)

watch(
  () => voice.voiceError.value,
  (err) => {
    if (err) endVoiceBootstrap()
  }
)

const startVoiceFromManual = async () => {
  isManualEntry.value = false
  beginVoiceBootstrap()
  try {
    await voice.startSession()
  } finally {
    endVoiceBootstrap()
  }
}

const resumeVoiceSession = async () => {
  isManualEntry.value = false
  beginVoiceBootstrap()
  try {
    await voice.resumeSession(sync.getResumeContext())
  } finally {
    endVoiceBootstrap()
  }
}

const useManualEntry = () => {
  endVoiceBootstrap()
  isManualEntry.value = true
  voice.permissionStatus.value = 'granted'
  voice.clearVoiceError()
  ensureDefaultDateTime()
}

const showVoiceStatus = computed(() =>
  voice.permissionStatus.value === 'granted'
  && !showOtpStep.value
  && !orderSuccessData.value
)

const hasSessionInterruption = computed(() =>
  Boolean(voice.voiceError.value || voice.sessionEndedReason.value === 'timeout' || voice.sessionEndedReason.value === 'disconnected')
)

const activeCskhHandoff = computed<CskhHandoffEvent | null>(() => {
  if (sync.cskhHandoff.value) return sync.cskhHandoff.value
  const ev = voice.cskhHandoffEvent.value
  if (!ev) return null
  return {
    reason: typeof ev.reason === 'string' && ev.reason.trim()
      ? ev.reason.trim()
      : 'Yêu cầu vượt phạm vi báo giá tự động. Chuyên viên điều phối Happy Trip sẽ báo giá và xác nhận trong 3 phút.',
    summary: typeof ev.summary === 'string' ? ev.summary : undefined,
    customerName: typeof ev.customerName === 'string' ? ev.customerName : undefined,
    customerPhone: typeof ev.customerPhone === 'string' ? ev.customerPhone : undefined,
    requestedAt: typeof ev.requestedAt === 'string' ? ev.requestedAt : new Date().toISOString()
  }
})

const replayAssistant = (textOverride?: string) => {
  const text = textOverride || voice.assistantTranscript.value
  if (text) voice.speakTrip(text)
}

const formattedRemainingTime = computed(() => {
  const sec = Math.max(0, voice.remainingSeconds.value)
  const mins = Math.floor(sec / 60)
  const secs = sec % 60
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
})

const isSessionExpiringSoon = computed(() =>
  voice.isConnected.value && voice.remainingSeconds.value > 0 && voice.remainingSeconds.value <= 30
)

const conversationScrollRef = ref<HTMLElement | null>(null)

watch(
  () => voice.transcriptMessages.value.map(m => `${m.id}:${m.text.length}`).join('|'),
  async () => {
    await nextTick()
    if (conversationScrollRef.value) {
      conversationScrollRef.value.scrollTop = conversationScrollRef.value.scrollHeight
    }
  },
  { flush: 'post' }
)

const activeToolLabel = computed(() => {
  switch (voice.activeToolName.value) {
    case 'resolve_location':
    case 'list_locations':
      return 'Trip đang xác minh địa điểm...'
    case 'calculate_trip_fare':
      return 'Trip đang tính giá cước thật...'
    case 'update_booking_draft':
      return 'Trip đang cập nhật biểu mẫu...'
    case 'request_cskh_handoff':
      return 'Trip đang kết nối bộ phận CSKH...'
    default:
      return null
  }
})

const currentProgressStep = computed(() => {
  if (orderSuccessData.value || showOtpStep.value) return 3
  if (hasPrice.value) return 2
  return 1
})

const hasAnyFormData = computed(() => {
  const f = sync.bookingForm
  return Boolean(
    f.pickupArea || f.pickupWard || f.pickupDetail
    || f.dropoffArea || f.dropoffWard || f.dropoffDetail
    || f.car || f.passengers || f.notes
  )
})

const formatCompactPrice = (amount: number) => {
  if (!amount || amount <= 0) return ''
  return new Intl.NumberFormat('vi-VN').format(amount) + 'đ'
}

const handleResetBooking = () => {
  formError.value = null
  orderSubmitError.value = null
  cskhSubmitted.value = false
  voice.clearTranscript()
  voice.resetDraftLog()
  sync.resetForm()
  ensureDefaultDateTime()
  const cust = getCustomer.value
  if (cust) {
    sync.prefillCustomer(cust.full_name, cust.phone)
  }
}

const cskhPhoneInput = ref('')

const submitCskhHandoff = () => {
  const phone = (cskhPhoneInput.value || sync.bookingForm.customer_phone || '').trim()
  if (phone && !sync.bookingForm.customer_phone) {
    sync.updateField('customer_phone', phone, { immediate: true })
  }
  cskhSubmitted.value = true
}

// ─── Tải log hội thoại TEST (JSON / TXT) ─────────────────
const hasVoiceLogData = computed(() =>
  voice.callSessions.value.length > 0
  || voice.transcriptMessages.value.length > 0
  || voice.diagnosticEvents.value.length > 0
)

const handleDownloadVoiceLog = (format: 'json' | 'txt') => {
  downloadVoiceLogFile(format, {
    draftId: voice.draftId.value,
    sessions: voice.callSessions.value,
    bookingForm: { ...sync.bookingForm },
    fareQuote: sync.calculationResult.value ? { ...sync.calculationResult.value } : null,
    orderResult: orderSuccessData.value ? { ...orderSuccessData.value } : null,
    diagnosticEvents: voice.diagnosticEvents.value
  })
}

const downloadLogMenuItems = computed(() => [
  [
    {
      label: 'Tải file JSON (.json)',
      icon: 'i-lucide-file-code',
      onSelect: () => handleDownloadVoiceLog('json')
    },
    {
      label: 'Tải file TXT (.txt)',
      icon: 'i-lucide-file-text',
      onSelect: () => handleDownloadVoiceLog('txt')
    }
  ]
])

// ─── Trạng thái xác minh điểm đón / điểm đến / liên hệ ──
const pickupStatus = computed(() => {
  const f = sync.bookingForm
  if (!f.pickupArea || !f.pickupWard) return { ok: false, label: 'Thiếu điểm đón' }
  if (!f.pickupDetail?.trim()) return { ok: false, label: 'Thiếu số nhà' }
  return { ok: true, label: 'Đã xác minh' }
})

const dropoffStatus = computed(() => {
  const f = sync.bookingForm
  if (!f.dropoffArea || !f.dropoffWard) return { ok: false, label: 'Thiếu điểm đến' }
  if (!f.dropoffDetail?.trim()) return { ok: false, label: 'Thiếu số nhà' }
  return { ok: true, label: 'Đã xác minh' }
})

const contactRecorded = computed(() =>
  Boolean(sync.bookingForm.customer_phone?.trim() && sync.bookingForm.customer_phone.trim().length >= 9)
)

// ─── Tiêu đề & mô tả modal đồng bộ theo từng bước ────────
const modalTitle = computed(() => {
  if (orderSuccessData.value) return 'Đặt xe thành công'
  if (showOtpStep.value) {
    return isLoggedIn.value && token.value
      ? 'Xác nhận thông tin đặt chuyến'
      : 'Xác nhận SĐT & Nhập mã OTP'
  }
  if (voice.permissionStatus.value !== 'granted') return 'Cấp quyền Microphone'
  if (showConnectingSkeleton.value) return 'Đang kết nối trợ lý Trip'
  return 'Đặt xe bằng giọng nói'
})

const modalDescription = computed(() => {
  if (orderSuccessData.value) return 'Chuyến đi của bạn đã được ghi nhận trên hệ thống Happy Trip.'
  if (showOtpStep.value) {
    return isLoggedIn.value && token.value
      ? 'Kiểm tra lại lộ trình, giá cước và thông tin người đi trước khi xác nhận.'
      : 'Kiểm tra thông tin liên hệ và nhập mã OTP để hoàn tất đặt chuyến.'
  }
  if (voice.permissionStatus.value !== 'granted') return 'Cho phép sử dụng micro để trò chuyện với AI Trip.'
  if (showConnectingSkeleton.value) return 'Vui lòng chờ trong giây lát để bắt đầu phiên đàm thoại.'
  return 'Nói điểm đón, điểm đến và giờ đi tự nhiên để nhận báo giá tức thì.'
})

// ─── Vòng đời modal ──────────────────────────────────────
watch(isOpen, async (newVal) => {
  if (newVal) {
    voice.resetDraftLog()
    orderSuccessData.value = null
    showOtpStep.value = false
    otpValue.value = []
    otpError.value = null
    otpSent.value = false
    resendCooldown.value = 0
    clearResendTimer()
    orderSubmitError.value = null
    formError.value = null
    isManualEntry.value = false
    isVoiceBootstrapping.value = false
    cskhSubmitted.value = false
    cskhPhoneInput.value = ''
    copiedOrderCode.value = false
    ensureDefaultDateTime()

    if (token.value && !getCustomer.value) {
      void syncMe()
    }
    if (getCustomer.value) {
      sync.prefillCustomer(getCustomer.value.full_name, getCustomer.value.phone)
    }

    const status = await voice.checkPermission()
    if (status === 'granted') {
      beginVoiceBootstrap()
      await voice.startSession()
    }
  } else {
    endVoiceBootstrap()
    voice.stopSession()
    voice.releaseMicrophone()
    sync.resetForm()
    clearResendTimer()
    otpValue.value = []
    showOtpStep.value = false
    otpSent.value = false
    resendCooldown.value = 0
  }
})

onUnmounted(() => {
  clearVoiceBootstrapTimer()
  clearResendTimer()
  stopSpeechListener()
})

// Yêu cầu quyền Microphone
const handleRequestPermission = async () => {
  isRequestingPermission.value = true
  formError.value = null
  try {
    const granted = await voice.requestPermissions()
    if (granted) {
      beginVoiceBootstrap()
      await voice.startSession()
    }
  } finally {
    isRequestingPermission.value = false
  }
}

// ─── OTP (dùng chung API với luồng đặt tay OrderContactModal) ──
function clearResendTimer() {
  if (resendTimer) {
    clearInterval(resendTimer)
    resendTimer = null
  }
}

function startResendCooldown() {
  clearResendTimer()
  resendCooldown.value = 60
  resendTimer = setInterval(() => {
    resendCooldown.value--
    if (resendCooldown.value <= 0) clearResendTimer()
  }, 1000)
}

const normalizePhone = (value: string) => value.trim().replace(/\s+/g, '')

const sendOtpToPhone = async () => {
  const phone = normalizePhone(customerPhone.value)
  if (!phone || phone.length < 9) {
    otpError.value = 'Vui lòng nhập số điện thoại hợp lệ (tối thiểu 9 chữ số).'
    return false
  }

  otpSending.value = true
  otpError.value = null
  orderSubmitError.value = null
  try {
    sync.updateField('customer_name', customerName.value.trim() || 'Khách hàng')
    sync.updateField('customer_phone', phone)
    await customerService.sendLoginOtp(phone)
    otpSent.value = true
    otpValue.value = []
    startResendCooldown()
    return true
  } catch (err: unknown) {
    otpError.value = extractErrorMessage(
      err,
      'Không thể gửi mã OTP. Vui lòng kiểm tra số điện thoại và thử lại.'
    )
    return false
  } finally {
    otpSending.value = false
  }
}

// Mở bước xác nhận đặt chuyến (State 3a: 1 chạm nếu đã đăng nhập, hoặc xác thực OTP nếu chưa đăng nhập)
const handleOpenOtpStep = async () => {
  orderSubmitError.value = null
  otpError.value = null
  customerName.value = sync.bookingForm.customer_name?.trim() || getCustomer.value?.full_name || 'Khách hàng'
  customerPhone.value = sync.bookingForm.customer_phone?.trim() || getCustomer.value?.phone || ''

  endVoiceBootstrap()
  voice.releaseMicrophone()
  showOtpStep.value = true

  // Đã đăng nhập -> không cần gửi OTP, chuyển thẳng sang màn xác nhận 1 chạm
  if (isLoggedIn.value && token.value) {
    otpSent.value = false
    return
  }

  const phone = normalizePhone(customerPhone.value)
  if (phone.length >= 9) {
    await sendOtpToPhone()
  } else {
    otpSent.value = false
  }
}

/** Gửi lại OTP */
const handleResendOtp = async () => {
  if (resendCooldown.value > 0 || otpLoading.value || otpSending.value) return
  await sendOtpToPhone()
}

/** Chuẩn hóa tên tỉnh/thành & phường/xã khớp catalog trước khi tạo đơn thật */
const resolveCatalogLocation = async (
  area: string,
  ward: string,
  role: 'pickup' | 'dropoff'
): Promise<{ area: string, ward: string }> => {
  const cleanArea = area.trim()
  const cleanWard = ward.trim()
  if (!cleanArea && !cleanWard) return { area: cleanArea, ward: cleanWard }
  try {
    const res = await aiVoiceService.resolveLocation({
      area: cleanArea,
      ward: cleanWard,
      role
    })
    if (res?.found || res?.supported) {
      return {
        area: (res.area || res.city || cleanArea).trim(),
        ward: (res.ward || cleanWard).trim()
      }
    }
  } catch {
    // Giữ nguyên giá trị hiện có nếu API resolve-location tạm lỗi
  }
  return { area: cleanArea, ward: cleanWard }
}

/** Tạo đơn đặt xe chính thức bằng authToken (dùng chung cho cả khách đã login & sau khi verify OTP) */
const submitOrderWithToken = async (authToken: string, phone: string) => {
  const form = sync.bookingForm
  const calc = await sync.ensureLatestFare()
  const priceGuestAfter = calc?.price || calc?.discount_price || calc?.original_price
  if (!priceGuestAfter || priceGuestAfter <= 0) {
    throw new Error('Chưa có báo giá hợp lệ từ hệ thống. Vui lòng quay lại để tính giá.')
  }

  const [pickupResolved, dropoffResolved] = await Promise.all([
    resolveCatalogLocation(form.pickupArea, form.pickupWard, 'pickup'),
    resolveCatalogLocation(form.dropoffArea, form.dropoffWard, 'dropoff')
  ])

  const serviceId = form.car?.includes('7')
    ? '66947cea17482239472b88e8'
    : '66947d0917482239472b9807'

  const matchedPreview = Array.isArray(calc?.previews)
    ? calc.previews.find(p => p.id_service === serviceId)
    : undefined

  const previewAfter = Number(matchedPreview?.price_guest_after || 0) || priceGuestAfter
  const previewGuest = Number(matchedPreview?.price_guest || 0) || calc?.original_price || previewAfter
  const previewOriginal = Number(matchedPreview?.price_original || matchedPreview?.price || 0) || previewGuest

  const payload: CreateOrderByAjaxPayload = {
    departure_city: pickupResolved.area,
    departure_dictrict: pickupResolved.ward,
    departure_address_1: form.pickupDetail?.trim() || 'LH',
    destination_city: dropoffResolved.area,
    destination_dictrict: dropoffResolved.ward,
    destination_address_1: form.dropoffDetail?.trim() || 'LH',
    date_of_destination: form.date
      ? `${form.date}T${form.time || '07:00'}:00+07:00`
      : null,
    id_service: serviceId,
    full_name: customerName.value.trim() || 'Khách hàng',
    phone,
    note: [form.passengers ? `Số khách: ${form.passengers}` : '', form.notes?.trim(), 'Đơn đặt qua trợ lý AI Voice Happy Trip']
      .filter(Boolean)
      .join(' | '),
    price_guest_after: previewAfter,
    price_guest: previewGuest,
    price: previewOriginal,
    discount: { type: null }
  }

  const order = await orderService.createOrderByAjax(authToken, payload)

  const result: AiVoiceCreateOrderResponse = {
    success: true,
    order_id: order.id,
    short_id: order.short_id,
    message: 'Đặt chuyến thành công'
  }

  orderSuccessData.value = result
  emit('order-created', result)
  voice.stopSession()
  showOtpStep.value = false
  clearResendTimer()
  resendCooldown.value = 0
}

/** Xác thực OTP (hoặc đặt trực tiếp nếu đã đăng nhập) rồi tạo đơn đặt xe */
const handleVerifyOtp = async () => {
  const phone = normalizePhone(customerPhone.value)
  if (!phone || !/^0\d{8,10}$/.test(phone)) {
    otpError.value = 'Vui lòng nhập số điện thoại hợp lệ (bắt đầu bằng 0, 9–11 chữ số).'
    return
  }

  // Luồng 1 chạm cho khách đã đăng nhập
  if (isLoggedIn.value && token.value) {
    otpLoading.value = true
    otpError.value = null
    try {
      sync.updateField('customer_name', customerName.value.trim() || 'Khách hàng', { immediate: true })
      sync.updateField('customer_phone', phone, { immediate: true })
      await submitOrderWithToken(token.value, phone)
    } catch (err: unknown) {
      console.error('Lỗi khi đặt chuyến (đã đăng nhập):', err)
      otpError.value = extractErrorMessage(
        err,
        'Không thể hoàn tất đặt chuyến. Vui lòng kiểm tra lại thông tin và thử lại.'
      )
    } finally {
      otpLoading.value = false
    }
    return
  }

  if (!otpSent.value) {
    await sendOtpToPhone()
    return
  }

  const otp = otpValue.value.join('')
  if (otp.length < 6) return

  otpLoading.value = true
  otpError.value = null

  try {
    sync.updateField('customer_name', customerName.value.trim() || 'Khách hàng', { immediate: true })
    sync.updateField('customer_phone', phone, { immediate: true })

    // 1. Xác thực OTP -> nhận token khách hàng
    const res = await customerService.verifyLoginOtp(phone, otp)
    const authToken = res?.token || ''

    if (!authToken) {
      otpError.value = 'Không nhận được phiên xác thực. Vui lòng thử lại.'
      return
    }

    if (res?.customer) {
      setAuth(authToken, res.customer)
    }

    // 2. Tạo đơn thật với giá và địa chỉ đã chuẩn hóa
    await submitOrderWithToken(authToken, phone)
  } catch (err: unknown) {
    console.error('Lỗi khi xác thực OTP / đặt chuyến:', err)
    otpError.value = extractErrorMessage(
      err,
      'Không thể hoàn tất đặt chuyến. Vui lòng kiểm tra lại mã OTP hoặc thử lại.'
    )
  } finally {
    otpLoading.value = false
  }
}

/** Quay lại form State 1 */
const handleBackToForm = () => {
  showOtpStep.value = false
  otpValue.value = []
  otpError.value = null
  otpSent.value = false
  clearResendTimer()
  resendCooldown.value = 0
  if (token.value && !sync.bookingForm.customer_phone) {
    syncMe?.()
  }
}

const handleCopyOrderCode = async () => {
  const code = orderSuccessData.value?.short_id || orderSuccessData.value?.order_id
  if (!code || typeof navigator === 'undefined' || !navigator.clipboard) return
  try {
    await navigator.clipboard.writeText(code)
    copiedOrderCode.value = true
    setTimeout(() => {
      copiedOrderCode.value = false
    }, 2000)
  } catch {
    // bỏ qua nếu trình duyệt chặn clipboard
  }
}

// ─── Nút hành động chính trên form ───────────────────────
const carOptions = [
  { value: '5 chỗ', label: '5 chỗ', icon: 'i-lucide-car' },
  { value: '7 chỗ', label: '7 chỗ', icon: 'i-lucide-car-front' }
]

const hasPrice = computed(() => {
  const result = sync.calculationResult.value
  return Boolean(result && (result.price || result.discount_price || result.original_price))
})

const primaryActionLabel = computed(() => {
  if (sync.isCalculating.value) return 'Đang tính giá...'
  if (hasPrice.value) return 'Đặt chuyến ngay'
  return 'Xem báo giá'
})

const handlePrimaryAction = async () => {
  formError.value = null
  if (sync.isCalculating.value) return

  const form = sync.bookingForm
  if (!form.pickupArea || !form.pickupWard || !form.dropoffArea || !form.dropoffWard) {
    formError.value = 'Vui lòng chọn đầy đủ Tỉnh/TP và Phường/Xã cho điểm đón và điểm đến.'
    return
  }

  if (sync.isSameEndpoint.value) {
    formError.value = 'Điểm đón và điểm đến đang trùng cùng phường/xã. Vui lòng chọn khác phường/xã.'
    return
  }

  if (!form.car) {
    formError.value = 'Vui lòng chọn loại xe 5 chỗ hoặc 7 chỗ.'
    return
  }

  if (sync.capacityWarning.value) {
    formError.value = sync.capacityWarning.value
    return
  }

  // Bảo đảm giá cước mới nhất trước khi chuyển bước đặt chuyến
  await sync.ensureLatestFare()

  if (!hasPrice.value) {
    formError.value = sync.calculateError.value || 'Chưa thể tính giá cho lộ trình này. Vui lòng kiểm tra lại thông tin.'
    return
  }

  if (!form.pickupDetail?.trim() || !form.dropoffDetail?.trim()) {
    formError.value = 'Vui lòng nhập số nhà/tên đường (hoặc bấm "Chưa rõ (LH)") cho cả điểm đón và điểm đến.'
    return
  }

  if (!form.date || !form.time) {
    formError.value = 'Vui lòng chọn ngày và giờ khởi hành.'
    return
  }

  await handleOpenOtpStep()
}

// Đóng modal
const handleClose = () => {
  isOpen.value = false
  modalState.value = false
}
</script>

<template>
  <UModal
    v-model:open="isOpen"
    :title="modalTitle"
    :description="modalDescription"
    :dismissible="!isSubmittingOrder && !otpLoading"
    :ui="{
      content: 'w-[calc(100vw-0.5rem)] sm:max-w-[680px] max-h-[calc(100dvh-0.5rem)] sm:max-h-[calc(100dvh-3rem)] rounded-2xl bg-white ring-1 ring-slate-900/5 shadow-[0_24px_60px_-15px_rgba(15,23,42,0.18)] overflow-hidden p-0 divide-y-0',
      overlay: 'bg-slate-950/60 backdrop-blur-[2px]'
    }"
  >
    <template #content>
      <div class="flex max-h-[inherit] flex-col bg-white text-slate-900">
        <!-- ========================================== -->
        <!-- HEADER 1 HÀNG GỌN                          -->
        <!-- ========================================== -->
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 bg-white px-4 py-3 sm:px-5">
          <!-- Header cho State 1 & State 2 -->
          <template v-if="showVoiceStatus">
            <div class="flex min-w-0 items-center gap-2.5">
              <!-- Pill trạng thái -->
              <span
                v-if="voice.isConnected.value"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700"
              >
                <span class="size-2 rounded-full bg-emerald-500" />
                Đang nghe
              </span>
              <span
                v-else-if="voice.isConnecting.value"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-700"
              >
                <span class="size-2 animate-pulse rounded-full bg-amber-500" />
                Đang kết nối
              </span>
              <span
                v-else-if="hasSessionInterruption"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-700"
              >
                <span class="size-2 rounded-full bg-red-500" />
                Lỗi kết nối
              </span>
              <span
                v-else-if="isManualEntry"
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-700"
              >
                <UIcon
                  name="i-lucide-keyboard"
                  class="size-3.5 text-slate-500"
                />
                Nhập tay
              </span>
              <span
                v-else
                class="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-1 text-xs font-semibold text-slate-600"
              >
                <span class="size-2 rounded-full bg-slate-400" />
                Đã dừng
              </span>

              <!-- 5 thanh sóng âm mảnh + đếm ngược kết thúc phiên khi đang nghe -->
              <div
                v-if="voice.isConnected.value && !showConnectingSkeleton"
                class="flex items-center gap-2"
              >
                <div
                  class="flex h-4 items-center gap-[3px]"
                  aria-hidden="true"
                >
                  <div
                    v-for="(height, idx) in voice.waveformData.value.slice(0, 5)"
                    :key="idx"
                    class="w-[2.5px] rounded-full bg-[#ea580c] transition-all duration-75"
                    :style="{ height: `${Math.max(25, Math.min(height, 100))}%` }"
                  />
                </div>
                <span
                  class="inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums"
                  :class="isSessionExpiringSoon
                    ? 'animate-pulse bg-red-50 text-red-600 ring-1 ring-red-200'
                    : 'bg-slate-100 text-slate-600'"
                  title="Thời gian hội thoại còn lại (tối đa 3 phút mỗi phiên)"
                >
                  <UIcon name="i-lucide-clock" class="size-3" />
                  <span>{{ isSessionExpiringSoon ? `Sắp hết ${formattedRemainingTime}` : `Còn ${formattedRemainingTime}` }}</span>
                </span>
              </div>
              <span
                v-else-if="voice.sessionEndedReason.value === 'timeout'"
                class="inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums text-amber-700"
              >
                <UIcon name="i-lucide-clock" class="size-3" />
                <span>Hết phiên 00:00</span>
              </span>
              <span
                v-else-if="hasSessionInterruption"
                class="truncate text-xs font-semibold text-slate-700"
              >
                Trợ lý AI Giọng nói
              </span>
            </div>

            <!-- Nhóm nút điều khiển bên phải -->
            <div class="flex shrink-0 items-center gap-1.5">
              <template v-if="voice.isConnected.value && !showConnectingSkeleton">
                <button
                  type="button"
                  class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-slate-100 px-2.5 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200/75"
                  :class="voice.isMuted.value ? 'bg-red-50 text-red-600 hover:bg-red-100' : ''"
                  @click="voice.toggleMute"
                >
                  <UIcon
                    :name="voice.isMuted.value ? 'i-lucide-mic-off' : 'i-lucide-mic'"
                    class="size-3.5"
                  />
                  <span>{{ voice.isMuted.value ? 'Bật mic' : 'Tắt mic' }}</span>
                </button>
                <button
                  type="button"
                  class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-red-50 px-2.5 text-xs font-semibold text-red-600 transition-colors hover:bg-red-100"
                  @click="voice.stopSession"
                >
                  <UIcon
                    name="i-lucide-phone-off"
                    class="size-3.5"
                  />
                  <span>Dừng</span>
                </button>
              </template>
              <button
                v-else-if="!showConnectingSkeleton && !voice.isConnecting.value"
                type="button"
                class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[#fff7ed] px-2.5 text-xs font-semibold text-[#ea580c] transition-colors hover:bg-orange-100"
                @click="voice.canResumeSession.value ? resumeVoiceSession() : startVoiceFromManual()"
              >
                <UIcon
                  :name="hasSessionInterruption ? 'i-lucide-rotate-cw' : 'i-lucide-mic'"
                  class="size-3.5"
                />
                <span>{{ hasSessionInterruption ? 'Kết nối lại' : 'Bật trợ lý' }}</span>
              </button>

              <button
                v-if="hasAnyFormData && !showConnectingSkeleton"
                type="button"
                title="Xóa thông tin để đặt chuyến mới"
                class="inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl bg-slate-100 px-2.5 text-xs font-semibold text-slate-600 transition-colors hover:bg-slate-200/75 hover:text-slate-900"
                @click="handleResetBooking"
              >
                <UIcon
                  name="i-lucide-refresh-ccw"
                  class="size-3.5"
                />
                <span class="hidden sm:inline">Làm mới</span>
              </button>

              <button
                type="button"
                class="inline-flex size-8 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                aria-label="Đóng cửa sổ đặt xe"
                @click="handleClose"
              >
                <UIcon
                  name="i-lucide-x"
                  class="size-4"
                />
              </button>
            </div>
          </template>

          <!-- Header cho State 3a / State 3b / Cấp quyền Mic -->
          <template v-else>
            <div class="flex min-w-0 items-center gap-2.5">
              <div
                class="flex size-7 shrink-0 items-center justify-center rounded-full"
                :class="orderSuccessData ? 'bg-emerald-50 text-emerald-600' : 'bg-[#fff7ed] text-[#ea580c]'"
              >
                <UIcon
                  :name="orderSuccessData ? 'i-lucide-check-circle-2' : showOtpStep ? 'i-lucide-shield-check' : 'i-lucide-mic'"
                  class="size-4"
                />
              </div>
              <span class="truncate text-sm font-bold text-slate-900">{{ modalTitle }}</span>
            </div>
            <button
              type="button"
              class="inline-flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-xl text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
              aria-label="Đóng cửa sổ đặt xe"
              @click="handleClose"
            >
              <UIcon
                name="i-lucide-x"
                class="size-4"
              />
            </button>
          </template>
        </div>

        <!-- THANH TIẾN TRÌNH 3 BƯỚC RÕ RÀNG -->
        <div
          v-if="voice.permissionStatus.value === 'granted' && !showConnectingSkeleton"
          class="flex shrink-0 items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2 text-[11px] font-semibold sm:px-5"
        >
          <div class="flex items-center gap-1.5" :class="currentProgressStep >= 1 ? 'text-[#ea580c]' : 'text-slate-400'">
            <span
              class="flex size-4 items-center justify-center rounded-full text-[10px] font-bold"
              :class="currentProgressStep > 1 ? 'bg-emerald-500 text-white' : 'bg-[#ea580c] text-white'"
            >
              <UIcon v-if="currentProgressStep > 1" name="i-lucide-check" class="size-2.5" />
              <template v-else>1</template>
            </span>
            <span>Lộ trình &amp; Xe</span>
          </div>
          <div class="h-px flex-1 bg-slate-200" :class="currentProgressStep >= 2 ? 'bg-[#ea580c]/40' : ''" />
          <div class="flex items-center gap-1.5" :class="currentProgressStep >= 2 ? 'text-[#ea580c]' : 'text-slate-400'">
            <span
              class="flex size-4 items-center justify-center rounded-full text-[10px] font-bold"
              :class="currentProgressStep > 2 ? 'bg-emerald-500 text-white' : currentProgressStep === 2 ? 'bg-[#ea580c] text-white' : 'bg-slate-200 text-slate-500'"
            >
              <UIcon v-if="currentProgressStep > 2" name="i-lucide-check" class="size-2.5" />
              <template v-else>2</template>
            </span>
            <span>Báo giá &amp; Liên hệ</span>
          </div>
          <div class="h-px flex-1 bg-slate-200" :class="currentProgressStep >= 3 ? 'bg-[#ea580c]/40' : ''" />
          <div class="flex items-center gap-1.5" :class="currentProgressStep >= 3 ? 'text-[#ea580c]' : 'text-slate-400'">
            <span
              class="flex size-4 items-center justify-center rounded-full text-[10px] font-bold"
              :class="orderSuccessData ? 'bg-emerald-500 text-white' : currentProgressStep === 3 ? 'bg-[#ea580c] text-white' : 'bg-slate-200 text-slate-500'"
            >
              <UIcon v-if="orderSuccessData" name="i-lucide-check" class="size-2.5" />
              <template v-else>3</template>
            </span>
            <span>Xác nhận</span>
          </div>
        </div>

        <!-- ========================================== -->
        <!-- NỘI DUNG CUỘN                              -->
        <!-- ========================================== -->
        <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <!-- BƯỚC 1: GATE CẤP QUYỀN MICROPHONE -->
          <div
            v-if="voice.permissionStatus.value !== 'granted'"
            class="px-5 pb-6 pt-8 text-center sm:px-6 sm:pb-8"
          >
            <div class="relative mx-auto flex size-14 items-center justify-center">
              <div class="absolute inset-0 animate-ping rounded-full bg-[#ea580c]/20 opacity-60" />
              <div class="relative flex size-14 items-center justify-center rounded-full bg-[#fff7ed] text-[#ea580c] ring-1 ring-[#ea580c]/30">
                <UIcon
                  name="i-lucide-mic"
                  class="size-7"
                />
              </div>
            </div>

            <div class="mx-auto mt-4 max-w-md space-y-1.5">
              <h3 class="text-base font-bold text-slate-900 sm:text-lg">
                Cho phép truy cập Microphone
              </h3>
              <p class="text-xs leading-relaxed text-slate-500 sm:text-sm">
                Trò chuyện trực tiếp bằng giọng nói với Trợ lý Trip để nhận báo giá tự động cho chuyến đi của bạn.
              </p>
            </div>

            <div class="mx-auto mt-5 max-w-lg space-y-2.5 rounded-2xl bg-slate-50/80 p-4 text-left">
              <div class="flex items-center gap-2.5 text-xs text-slate-700">
                <UIcon
                  name="i-lucide-check-circle-2"
                  class="size-4 shrink-0 text-[#ea580c]"
                />
                <span>Nói điểm đón, điểm đến và giờ đi tự nhiên bằng tiếng Việt</span>
              </div>
              <div class="flex items-center gap-2.5 text-xs text-slate-700">
                <UIcon
                  name="i-lucide-check-circle-2"
                  class="size-4 shrink-0 text-[#ea580c]"
                />
                <span>Tự động tính cước minh bạch, bao gồm cao tốc, không phát sinh</span>
              </div>
              <div class="flex items-center gap-2.5 text-xs text-slate-700">
                <UIcon
                  name="i-lucide-check-circle-2"
                  class="size-4 shrink-0 text-[#ea580c]"
                />
                <span>Bảo mật an toàn, chỉ thu âm trực tiếp trong phiên đàm thoại (tối đa 3 phút/phiên)</span>
              </div>
            </div>

            <div
              v-if="voice.permissionStatus.value === 'denied'"
              class="mt-4 rounded-2xl bg-red-50/75 p-3.5 text-left text-xs text-red-700"
            >
              <p class="font-bold">
                Microphone đã bị chặn
              </p>
              <p class="mt-0.5 leading-relaxed">
                Nhấn vào biểu tượng Ổ khóa trên thanh địa chỉ URL, chuyển Microphone sang "Cho phép" và bấm Thử lại.
              </p>
            </div>

            <div class="mt-5 flex flex-col items-center justify-center gap-2.5 sm:flex-row">
              <UButton
                color="primary"
                size="lg"
                icon="i-lucide-mic"
                :loading="isRequestingPermission"
                :label="voice.permissionStatus.value === 'denied' ? 'Thử lại cấp quyền' : 'Cấp quyền Micro & Bắt đầu'"
                class="h-11 w-full cursor-pointer rounded-xl bg-[#ea580c] px-6 font-bold text-white hover:bg-[#c2410c] sm:w-auto"
                @click="handleRequestPermission"
              />
              <UButton
                color="neutral"
                variant="outline"
                size="lg"
                icon="i-lucide-keyboard"
                label="Nhập thông tin bằng tay"
                class="h-11 w-full cursor-pointer rounded-xl bg-white text-slate-700 sm:w-auto"
                @click="useManualEntry"
              />
            </div>
          </div>

          <!-- BƯỚC 2: ĐANG KẾT NỐI - HIỂN THỊ SKELETON -->
          <div
            v-else-if="showConnectingSkeleton"
            class="px-4 pb-6 pt-8 sm:px-6 sm:pb-8"
          >
            <div class="flex flex-col items-center gap-2.5 pb-1 text-center">
              <div class="relative flex size-14 items-center justify-center rounded-full bg-[#fff7ed] text-[#ea580c]">
                <span class="absolute inset-0 animate-ping rounded-full bg-[#ea580c]/20 opacity-70" />
                <UIcon
                  name="i-lucide-mic"
                  class="relative size-6"
                />
              </div>
              <div class="max-w-xs space-y-0.5">
                <p class="flex items-center justify-center gap-2 text-sm font-bold text-slate-900">
                  <UIcon
                    name="i-lucide-loader-2"
                    class="size-4 animate-spin text-[#ea580c]"
                  />
                  Đang kết nối trợ lý Trip...
                </p>
                <p class="text-xs text-slate-500">
                  {{ voice.statusMessage.value || 'Vui lòng chờ trong giây lát để bắt đầu phiên đàm thoại.' }}
                </p>
              </div>
            </div>

            <div
              class="mt-5 space-y-3"
              aria-hidden="true"
            >
              <USkeleton class="h-24 rounded-2xl" />
              <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <USkeleton class="h-32 rounded-2xl" />
                <USkeleton class="h-32 rounded-2xl" />
              </div>
              <USkeleton class="h-14 rounded-2xl" />
            </div>

            <div class="mt-4 text-center">
              <button
                type="button"
                class="cursor-pointer text-xs font-semibold text-[#ea580c] hover:underline"
                @click="useManualEntry"
              >
                Nhập thông tin bằng tay
              </button>
            </div>
          </div>

          <!-- ========================================== -->
          <!-- STATE 1 & STATE 2: HỘI THOẠI + FORM / LỖI -->
          <!-- ========================================== -->
          <div
            v-else-if="!showOtpStep && !orderSuccessData"
            class="flex flex-col"
          >
            <div class="space-y-3.5 px-4 pb-4 pt-3.5 sm:px-5 sm:pb-5">
              <!-- STATE 2a: KHỐI LỖI / NGẮT PHIÊN 3 PHÚT -->
              <div
                v-if="hasSessionInterruption"
                class="rounded-2xl bg-red-50/65 p-4"
              >
                <div class="flex items-start gap-3">
                  <div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-red-100/90 text-red-600">
                    <UIcon
                      name="i-lucide-triangle-alert"
                      class="size-4.5"
                    />
                  </div>
                  <div class="min-w-0 flex-1">
                    <h4 class="text-sm font-bold text-slate-900">
                      {{
                        voice.voiceErrorKind.value === 'not_configured'
                          ? 'Trợ lý AI chưa được cấu hình'
                          : voice.canResumeSession.value
                            ? 'Phiên thoại bị ngắt hoặc hết thời lượng 3 phút'
                            : 'Không kết nối được trợ lý AI'
                      }}
                    </h4>
                    <p class="mt-1 text-xs leading-relaxed text-slate-600">
                      {{
                        voice.voiceError.value
                          || 'Mỗi phiên hỗ trợ tối đa 3 phút hoặc kết nối vừa bị gián đoạn. Toàn bộ lộ trình và thông tin liên hệ bạn đã nói vẫn được giữ nguyên.'
                      }}
                    </p>
                  </div>
                </div>

                <div class="mt-3.5 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    class="inline-flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-4 text-xs font-bold text-white transition-colors hover:bg-[#c2410c]"
                    @click="voice.canResumeSession.value ? resumeVoiceSession() : startVoiceFromManual()"
                  >
                    <UIcon
                      name="i-lucide-mic"
                      class="size-4"
                    />
                    <span>{{ voice.canResumeSession.value ? 'Tiếp tục phiên' : 'Thử kết nối lại' }}</span>
                  </button>
                  <button
                    type="button"
                    class="inline-flex h-10 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-white px-4 text-xs font-semibold text-slate-700 shadow-xs ring-1 ring-slate-200/80 transition-colors hover:bg-slate-50"
                    @click="useManualEntry"
                  >
                    <UIcon
                      name="i-lucide-keyboard"
                      class="size-4 text-slate-500"
                    />
                    <span>Nhập thông tin bằng tay</span>
                  </button>
                </div>
              </div>

              <!-- STATE 2b: KHỐI CHUYỂN CSKH (TUYẾN VƯỢT PHẠM VI) -->
              <div
                v-if="activeCskhHandoff"
                class="rounded-2xl bg-amber-50/60 p-4"
              >
                <div class="flex items-start gap-3">
                  <div class="flex size-9 shrink-0 items-center justify-center rounded-xl bg-amber-100/90 text-amber-700">
                    <UIcon
                      name="i-lucide-headset"
                      class="size-4.5"
                    />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="flex flex-wrap items-center gap-2">
                      <h4 class="text-sm font-bold text-slate-900">
                        Tuyến vượt phạm vi báo giá tự động
                      </h4>
                      <span class="rounded-full bg-amber-100 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800">
                        Chuyển CSKH
                      </span>
                    </div>
                    <p class="mt-1 text-xs leading-relaxed text-slate-600">
                      {{ activeCskhHandoff.reason }}
                    </p>
                  </div>
                </div>

                <div class="mt-3 space-y-1.5 rounded-xl bg-white/90 p-3 text-xs">
                  <div class="flex items-start justify-between gap-3">
                    <span class="shrink-0 text-slate-500">Yêu cầu đã ghi nhận:</span>
                    <span class="text-right font-semibold text-slate-900">
                      {{
                        activeCskhHandoff.summary
                          || [sync.bookingForm.pickupArea, sync.bookingForm.dropoffArea].filter(Boolean).join(' ➔ ')
                          || 'Chuyến đi theo yêu cầu'
                      }}
                    </span>
                  </div>
                  <div
                    v-if="sync.bookingForm.car || sync.bookingForm.passengers"
                    class="flex items-start justify-between gap-3"
                  >
                    <span class="shrink-0 text-slate-500">Dòng xe / Hành khách:</span>
                    <span class="text-right font-semibold text-slate-900">
                      {{ [sync.bookingForm.car, sync.bookingForm.passengers].filter(Boolean).join(' · ') }}
                    </span>
                  </div>
                </div>

                <div
                  v-if="cskhSubmitted"
                  class="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700"
                >
                  Đã ghi nhận yêu cầu chuyển CSKH. Chuyên viên Happy Trip sẽ liên hệ tư vấn sớm nhất.
                </div>
                <div
                  v-else-if="!sync.bookingForm.customer_phone"
                  class="mt-3 flex items-center gap-2 rounded-xl bg-white/90 px-3 py-2 ring-1 ring-amber-300/60"
                >
                  <span class="shrink-0 text-[11px] font-medium text-slate-500">SĐT liên hệ lại</span>
                  <input
                    v-model="cskhPhoneInput"
                    type="tel"
                    placeholder="0901 234 567"
                    class="min-w-0 flex-1 bg-transparent text-right font-mono text-xs font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none"
                  >
                </div>

                <div class="mt-3.5 flex flex-col gap-2 sm:flex-row">
                  <button
                    type="button"
                    class="inline-flex h-10 flex-[1.5] cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-4 text-xs font-bold text-white transition-colors hover:bg-[#c2410c]"
                    @click="submitCskhHandoff"
                  >
                    <UIcon
                      name="i-lucide-headset"
                      class="size-4"
                    />
                    <span>{{ cskhSubmitted ? 'Đã gửi yêu cầu CSKH' : 'Gửi yêu cầu CSKH' }}</span>
                  </button>
                  <a
                    href="tel:0972970000"
                    class="inline-flex h-10 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-xs font-semibold text-slate-700 shadow-xs ring-1 ring-slate-200/80 transition-colors hover:bg-slate-50"
                  >
                    <UIcon
                      name="i-lucide-phone"
                      class="size-4 text-slate-500"
                    />
                    <span>Gọi 0972 970 000</span>
                  </a>
                </div>
              </div>

              <!-- STATE 1: KHỐI HỘI THOẠI TRỰC TIẾP (MỖI LẦN NÓI 1 BLOCK RIÊNG) -->
              <div
                v-if="!isManualEntry || hasVoiceLogData"
                class="rounded-2xl bg-slate-50/80 p-3.5"
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="flex min-w-0 items-center gap-2">
                    <span class="size-2 shrink-0 rounded-full bg-[#ea580c]" />
                    <span class="truncate text-xs font-semibold text-slate-700">
                      Hội thoại trực tiếp với Trợ lý Trip
                    </span>
                    <span
                      v-if="voice.transcriptMessages.value.length > 0"
                      class="rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-500 ring-1 ring-slate-200/70"
                    >
                      {{ voice.transcriptMessages.value.length }} lượt
                    </span>
                    <span
                      v-if="activeToolLabel"
                      class="inline-flex shrink-0 items-center gap-1 rounded-full bg-[#fff7ed] px-2 py-0.5 text-[10px] font-semibold text-[#ea580c]"
                    >
                      <UIcon name="i-lucide-loader-2" class="size-3 animate-spin" />
                      {{ activeToolLabel }}
                    </span>
                  </div>
                  <div class="flex shrink-0 items-center gap-2.5">
                    <UDropdownMenu v-if="hasVoiceLogData" :items="downloadLogMenuItems">
                      <button
                        type="button"
                        class="inline-flex cursor-pointer items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-semibold text-slate-600 shadow-xs ring-1 ring-slate-200/80 transition-colors hover:bg-slate-50 hover:text-slate-900"
                        title="Tải log hội thoại, prompt, phản hồi và 6 tool (JSON / TXT)"
                      >
                        <UIcon
                          name="i-lucide-download"
                          class="size-3"
                        />
                        <span>Tải log hội thoại</span>
                      </button>
                    </UDropdownMenu>
                    <button
                      type="button"
                      :disabled="!voice.assistantTranscript.value"
                      class="inline-flex shrink-0 cursor-pointer items-center gap-1 text-xs font-semibold text-[#ea580c] transition-opacity hover:opacity-80 disabled:cursor-not-allowed disabled:opacity-40"
                      @click="replayAssistant()"
                    >
                      <UIcon
                        name="i-lucide-volume-2"
                        class="size-3.5"
                      />
                      <span>Nghe lại</span>
                    </button>
                  </div>
                </div>

                <div
                  v-if="voice.audioPlaybackBlocked.value"
                  class="mt-2.5 flex items-center justify-between gap-2 rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800 ring-1 ring-amber-200"
                >
                  <span>Trình duyệt đang tạm chặn phát loa tự động.</span>
                  <button
                    type="button"
                    class="cursor-pointer rounded-lg bg-[#ea580c] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#c2410c]"
                    @click="voice.resumeAudioPlayback"
                  >
                    Bật loa ngay
                  </button>
                </div>

                <div
                  ref="conversationScrollRef"
                  class="mt-2.5 max-h-56 space-y-2.5 overflow-y-auto pr-1"
                >
                  <!-- Mỗi lượt nói của khách hoặc Trip là 1 block riêng -->
                  <template v-if="voice.transcriptMessages.value.length > 0">
                    <div
                      v-for="msg in voice.transcriptMessages.value"
                      :key="msg.id"
                      class="flex"
                      :class="msg.role === 'user' ? 'justify-end' : 'justify-start'"
                    >
                      <div
                        v-if="msg.role === 'user'"
                        class="max-w-[88%] rounded-2xl rounded-tr-sm bg-[#fff7ed] px-3.5 py-2.5 text-xs leading-relaxed text-slate-900 ring-1 ring-[#ea580c]/15"
                      >
                        <div class="mb-1 flex items-center justify-between gap-3">
                          <span class="text-[11px] font-bold text-[#ea580c]">Bạn nói</span>
                          <span class="font-mono text-[10px] text-slate-400">{{ msg.timestamp }}</span>
                        </div>
                        <p class="whitespace-pre-wrap break-words">
                          {{ msg.text.trim() }}
                          <span
                            v-if="!msg.isFinal"
                            class="ml-1 inline-block size-1.5 animate-pulse rounded-full bg-[#ea580c]"
                          />
                        </p>
                      </div>

                      <div
                        v-else
                        class="max-w-[92%] rounded-2xl rounded-tl-sm bg-white px-3.5 py-2.5 text-xs leading-relaxed text-slate-800 shadow-[0_1px_2px_rgba(15,23,42,0.05)] ring-1 ring-slate-200/60"
                      >
                        <div class="mb-1 flex items-center justify-between gap-3">
                          <span class="text-[11px] font-bold text-emerald-600">Trợ lý Trip</span>
                          <div class="flex items-center gap-2">
                            <span class="font-mono text-[10px] text-slate-400">{{ msg.timestamp }}</span>
                            <button
                              v-if="msg.isFinal && msg.text.trim()"
                              type="button"
                              title="Nghe lại câu này"
                              class="inline-flex cursor-pointer items-center gap-0.5 text-[10px] font-semibold text-[#ea580c] hover:underline"
                              @click="replayAssistant(msg.text)"
                            >
                              <UIcon name="i-lucide-volume-2" class="size-3" />
                              <span>Nghe</span>
                            </button>
                          </div>
                        </div>
                        <p class="whitespace-pre-wrap break-words">
                          {{ msg.text.trim() }}
                          <span
                            v-if="!msg.isFinal"
                            class="ml-1 inline-block size-1.5 animate-pulse rounded-full bg-emerald-500"
                          />
                        </p>
                      </div>
                    </div>
                  </template>

                  <!-- Placeholder khi chưa có lời thoại -->
                  <div
                    v-else
                    class="rounded-xl bg-white/80 px-3 py-2.5 text-center text-xs text-slate-500 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
                  >
                    <template v-if="voice.isConnected.value">
                      <p class="font-medium text-slate-700">
                        Đang lắng nghe... Trip sẽ chào anh/chị ngay hoặc anh/chị có thể nói lộ trình muốn đi.
                      </p>
                      <p class="mt-0.5 text-[11px] text-slate-400">
                        Ví dụ: "Đón tôi ở Phường Bàn Cờ đi Vũng Tàu sáng mai 7 giờ, xe 5 chỗ"
                      </p>
                    </template>
                    <template v-else-if="voice.isConnecting.value">
                      <p class="font-medium text-slate-700">
                        Đang kết nối tới Trợ lý Trip...
                      </p>
                    </template>
                    <template v-else>
                      <p class="font-medium text-slate-700">
                        Phiên thoại đã dừng. Bấm <strong>Bật trợ lý</strong> để nói tiếp hoặc nhập thông tin bên dưới.
                      </p>
                    </template>
                  </div>
                </div>
              </div>

              <!-- ĐIỂM ĐÓN & ĐIỂM ĐẾN (2 CỘT DESKTOP, 1 CỘT MOBILE) -->
              <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <!-- Điểm đón -->
                <div
                  class="voice-address-card rounded-2xl bg-slate-50/75 p-3.5"
                  :class="{ 'is-missing-detail': !pickupStatus.ok && sync.bookingForm.pickupArea && sync.bookingForm.pickupWard }"
                >
                  <div class="mb-2.5 flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="size-2.5 rounded-full bg-[#ea580c]" />
                      <span class="text-[13px] font-bold text-slate-800">Điểm đón</span>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <button
                        v-if="sync.bookingForm.pickupArea && sync.bookingForm.pickupWard && !sync.bookingForm.pickupDetail?.trim()"
                        type="button"
                        class="cursor-pointer rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200 hover:text-[#ea580c]"
                        @click="sync.updateField('pickupDetail', 'LH', { immediate: true })"
                      >
                        Chưa rõ (LH)
                      </button>
                      <span
                        v-if="pickupStatus.ok"
                        class="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600"
                      >
                        <UIcon
                          name="i-lucide-check-circle-2"
                          class="size-3.5"
                        />
                        {{ pickupStatus.label }}
                      </span>
                      <span
                        v-else
                        class="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-400/40"
                      >
                        <UIcon
                          name="i-lucide-alert-circle"
                          class="size-3"
                        />
                        {{ pickupStatus.label }}
                      </span>
                    </div>
                  </div>

                  <ElementAddress
                    :city="sync.bookingForm.pickupArea"
                    :province="sync.bookingForm.pickupWard"
                    :address="sync.bookingForm.pickupDetail"
                    name-prefix="departure"
                    icon="i-lucide-locate-fixed"
                    label="Điểm đón"
                    placeholder="Bạn đang ở đâu?"
                    :exclude-district="sync.bookingForm.dropoffWard"
                    @update:city="(value) => sync.updateField('pickupArea', value, { immediate: true })"
                    @update:province="(value) => sync.updateField('pickupWard', value, { immediate: true })"
                    @update:address="(value) => sync.updateField('pickupDetail', value)"
                    @address-blur="sync.flushDetailBlur"
                  />
                </div>

                <!-- Điểm đến -->
                <div
                  class="voice-address-card rounded-2xl bg-slate-50/75 p-3.5"
                  :class="{ 'is-missing-detail': !dropoffStatus.ok && sync.bookingForm.dropoffArea && sync.bookingForm.dropoffWard }"
                >
                  <div class="mb-2.5 flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="size-2.5 rounded-full bg-blue-500" />
                      <span class="text-[13px] font-bold text-slate-800">Điểm đến</span>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <button
                        v-if="sync.bookingForm.dropoffArea && sync.bookingForm.dropoffWard && !sync.bookingForm.dropoffDetail?.trim()"
                        type="button"
                        class="cursor-pointer rounded-full bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200 hover:text-[#ea580c]"
                        @click="sync.updateField('dropoffDetail', 'LH', { immediate: true })"
                      >
                        Chưa rõ (LH)
                      </button>
                      <span
                        v-if="dropoffStatus.ok"
                        class="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600"
                      >
                        <UIcon
                          name="i-lucide-check-circle-2"
                          class="size-3.5"
                        />
                        {{ dropoffStatus.label }}
                      </span>
                      <span
                        v-else
                        class="inline-flex items-center gap-1 rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-700 ring-1 ring-amber-400/40"
                      >
                        <UIcon
                          name="i-lucide-alert-circle"
                          class="size-3"
                        />
                        {{ dropoffStatus.label }}
                      </span>
                    </div>
                  </div>

                  <ElementAddress
                    :city="sync.bookingForm.dropoffArea"
                    :province="sync.bookingForm.dropoffWard"
                    :address="sync.bookingForm.dropoffDetail"
                    name-prefix="destination"
                    icon="i-lucide-map-pin"
                    label="Điểm đến"
                    placeholder="Điểm đến của bạn?"
                    :exclude-district="sync.bookingForm.pickupWard"
                    @update:city="(value) => sync.updateField('dropoffArea', value, { immediate: true })"
                    @update:province="(value) => sync.updateField('dropoffWard', value, { immediate: true })"
                    @update:address="(value) => sync.updateField('dropoffDetail', value)"
                    @address-blur="sync.flushDetailBlur"
                  />
                </div>
              </div>

              <!-- NGÀY & GIỜ + LOẠI XE & HÀNH KHÁCH -->
              <div class="grid grid-cols-1 gap-3 md:grid-cols-2">
                <!-- Ngày & Giờ khởi hành -->
                <div>
                  <span class="text-xs font-semibold text-slate-600">Ngày & Giờ khởi hành</span>
                  <div class="mt-1.5 flex items-center gap-2">
                    <UPopover>
                      <UButton
                        color="neutral"
                        variant="ghost"
                        icon="i-lucide-calendar"
                        :ui="{ leadingIcon: 'text-slate-500', label: 'truncate' }"
                        class="h-10 min-w-0 flex-1 justify-start rounded-xl bg-slate-50/85 px-3 text-left text-xs font-medium text-slate-900 hover:bg-slate-100"
                      >
                        {{ departureDateLabel }}
                      </UButton>

                      <template #content>
                        <UCalendar
                          v-model="departureCalendarDate"
                          :min-value="minCalendarDate"
                          size="sm"
                          class="p-3"
                        />
                      </template>
                    </UPopover>

                    <UInputTime
                      v-model="departureTimeValue"
                      variant="none"
                      color="neutral"
                      icon="i-lucide-clock"
                      :ui="{ leadingIcon: 'text-slate-500', base: 'h-10 w-[100px] justify-center rounded-xl bg-slate-50/85 text-xs font-semibold font-mono tabular-nums text-slate-900' }"
                      class="shrink-0"
                    />
                  </div>
                </div>

                <!-- Loại xe & Hành khách -->
                <div>
                  <span class="text-xs font-semibold text-slate-600">Loại xe & Hành khách</span>
                  <div class="mt-1.5 flex items-center gap-2">
                    <button
                      v-for="option in carOptions"
                      :key="option.value"
                      type="button"
                      class="inline-flex min-h-10 flex-1 cursor-pointer flex-col items-center justify-center rounded-xl px-2 py-1 text-xs font-semibold transition-colors"
                      :class="sync.bookingForm.car === option.value
                        ? 'bg-[#fff7ed] text-[#ea580c] ring-1 ring-[#ea580c]/45'
                        : 'bg-slate-50/85 text-slate-700 hover:bg-slate-100'"
                      @click="sync.updateField('car', option.value, { immediate: true })"
                    >
                      <span class="inline-flex items-center gap-1.5">
                        <UIcon
                          :name="option.icon"
                          class="size-3.5 shrink-0"
                        />
                        <span>{{ option.label }}</span>
                      </span>
                      <span
                        v-if="option.value === '5 chỗ' ? sync.carPriceHints.value.fiveSeat : sync.carPriceHints.value.sevenSeat"
                        class="font-mono text-[10px] font-bold opacity-85"
                      >
                        {{ formatCompactPrice(option.value === '5 chỗ' ? sync.carPriceHints.value.fiveSeat : sync.carPriceHints.value.sevenSeat) }}
                      </span>
                    </button>

                    <div class="relative w-[104px] shrink-0">
                      <UIcon
                        name="i-lucide-users"
                        class="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-slate-400"
                      />
                      <input
                        :value="sync.bookingForm.passengers"
                        type="text"
                        placeholder="Số khách"
                        aria-label="Số hành khách"
                        class="h-10 w-full rounded-xl bg-slate-50/85 pl-8 pr-2.5 text-xs font-medium text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#ea580c]/50"
                        @input="handleFieldInput('passengers', $event)"
                      >
                    </div>
                  </div>
                </div>
              </div>

              <!-- THÔNG TIN LIÊN HỆ (HỌ TÊN & SỐ ĐT) -->
              <div>
                <div class="flex items-center justify-between gap-2">
                  <span class="text-xs font-semibold text-slate-600">Thông tin liên hệ</span>
                  <span
                    v-if="contactRecorded"
                    class="inline-flex items-center gap-1 text-xs font-semibold text-emerald-600"
                  >
                    <UIcon
                      name="i-lucide-check-circle-2"
                      class="size-3.5"
                    />
                    Đã ghi nhận
                  </span>
                  <span
                    v-else
                    class="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-600"
                  >
                    Thiếu SĐT liên hệ
                  </span>
                </div>

                <div class="mt-1.5 grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <div class="flex h-10 items-center gap-2 rounded-xl bg-slate-50/85 px-3">
                    <span class="shrink-0 text-[11px] font-medium text-slate-400">Họ tên</span>
                    <input
                      :value="sync.bookingForm.customer_name"
                      type="text"
                      placeholder="Nhập họ tên"
                      aria-label="Họ và tên"
                      class="min-w-0 flex-1 bg-transparent text-right text-xs font-semibold text-slate-900 placeholder:text-slate-400 focus:outline-none"
                      @input="handleFieldInput('customer_name', $event)"
                    >
                  </div>
                  <div
                    class="flex h-10 items-center gap-2 rounded-xl px-3"
                    :class="contactRecorded
                      ? 'bg-slate-50/85'
                      : 'bg-amber-50/70 ring-1 ring-amber-400/50'"
                  >
                    <span class="shrink-0 text-[11px] font-medium text-slate-400">Số ĐT</span>
                    <input
                      :value="sync.bookingForm.customer_phone"
                      type="tel"
                      placeholder="0901 234 567"
                      aria-label="Số điện thoại"
                      class="min-w-0 flex-1 bg-transparent text-right font-mono text-xs font-semibold tabular-nums text-slate-900 placeholder:text-slate-400 focus:outline-none"
                      @input="handleFieldInput('customer_phone', $event)"
                    >
                  </div>
                </div>
              </div>

              <!-- GHI CHÚ CHO TÀI XẾ -->
              <div>
                <span class="text-xs font-semibold text-slate-600">Ghi chú cho tài xế</span>
                <textarea
                  :value="sync.bookingForm.notes"
                  rows="2"
                  maxlength="500"
                  placeholder="Ví dụ: có người già, trẻ em, hành lý nhiều, đón đúng giờ..."
                  class="mt-1.5 w-full resize-none rounded-xl bg-slate-50/85 px-3 py-2.5 text-xs leading-relaxed text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#ea580c]/50"
                  @input="handleFieldInput('notes', $event)"
                />
              </div>

              <!-- CẢNH BÁO SỨC CHỨA / LỖI FORM -->
              <div
                v-if="sync.capacityWarning.value"
                class="rounded-xl bg-amber-50/80 px-3 py-2 text-xs text-amber-800"
              >
                {{ sync.capacityWarning.value }}
              </div>

              <div
                v-if="formError || sync.calculateError.value"
                class="rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-700"
              >
                {{ formError || sync.calculateError.value }}
              </div>

              <!-- DESKTOP: THẺ BÁO GIÁ TRỌN GÓI + CTA -->
              <div class="hidden items-center justify-between gap-4 rounded-2xl bg-[#fff7ed]/85 px-4 py-3.5 md:flex">
                <div class="min-w-0">
                  <div class="flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
                    <span>Báo giá trọn gói · Bao cao tốc · Không cọc</span>
                    <span
                      v-if="hasPrice && sync.formattedDistance.value !== '—'"
                      class="inline-flex items-center gap-1 rounded-full bg-white/90 px-2 py-0.5 text-[11px] font-semibold text-slate-700"
                    >
                      {{ sync.formattedDistance.value }}{{ sync.formattedDuration.value ? ` · ${sync.formattedDuration.value}` : '' }}
                    </span>
                  </div>
                  <p class="mt-0.5 font-mono text-2xl font-extrabold tabular-nums text-[#ea580c]">
                    {{ sync.formattedPrice.value }}
                  </p>
                </div>

                <button
                  type="button"
                  :disabled="sync.isCalculating.value"
                  class="inline-flex h-11 shrink-0 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-6 text-sm font-bold text-white shadow-xs transition-colors hover:bg-[#c2410c] disabled:cursor-not-allowed disabled:opacity-60"
                  @click="handlePrimaryAction"
                >
                  <UIcon
                    v-if="sync.isCalculating.value"
                    name="i-lucide-loader-2"
                    class="size-4 animate-spin"
                  />
                  <span>{{ primaryActionLabel }}</span>
                  <UIcon
                    v-if="!sync.isCalculating.value"
                    name="i-lucide-arrow-right"
                    class="size-4"
                  />
                </button>
              </div>
            </div>

            <!-- MOBILE: THANH DÍNH ĐÁY THAO TÁC MỘT TAY -->
            <div class="sticky bottom-0 z-20 flex items-center justify-between gap-3 border-t border-slate-100 bg-white/95 px-4 py-3 shadow-[0_-6px_20px_rgba(15,23,42,0.06)] backdrop-blur-md md:hidden">
              <div class="min-w-0">
                <p class="truncate text-[11px] font-medium text-slate-500">
                  Trọn gói · Bao cao tốc<template v-if="hasPrice && sync.formattedDistance.value !== '—'"> · {{ sync.formattedDistance.value }}</template>
                </p>
                <p class="font-mono text-xl font-extrabold tabular-nums text-[#ea580c]">
                  {{ sync.formattedPrice.value }}
                </p>
              </div>

              <button
                type="button"
                :disabled="sync.isCalculating.value"
                class="inline-flex min-h-11 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-[#ea580c] px-5 text-sm font-bold text-white transition-colors hover:bg-[#c2410c] disabled:cursor-not-allowed disabled:opacity-60"
                @click="handlePrimaryAction"
              >
                <UIcon
                  v-if="sync.isCalculating.value"
                  name="i-lucide-loader-2"
                  class="size-4 animate-spin"
                />
                <span>{{ hasPrice ? 'Đặt chuyến' : primaryActionLabel }}</span>
                <UIcon
                  v-if="!sync.isCalculating.value"
                  name="i-lucide-arrow-right"
                  class="size-4"
                />
              </button>
            </div>
          </div>

          <!-- ========================================== -->
          <!-- STATE 3a: XÁC NHẬN SĐT & NHẬP MÃ OTP       -->
          <!-- ========================================== -->
          <div
            v-else-if="showOtpStep && !orderSuccessData"
            class="space-y-4 px-4 py-4 sm:px-6 sm:py-5"
          >
            <!-- Họ tên & Số ĐT kế thừa sẵn từ State 1 -->
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label class="mb-1.5 block text-xs font-semibold text-slate-700">
                  Họ và tên <span class="text-red-500">*</span>
                </label>
                <input
                  v-model="customerName"
                  type="text"
                  placeholder="Nguyễn Văn A"
                  class="h-11 w-full rounded-xl bg-slate-50/90 px-3.5 text-sm font-medium text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#ea580c]"
                >
              </div>
              <div>
                <label class="mb-1.5 block text-xs font-semibold text-slate-700">
                  Số điện thoại (Zalo/SMS) <span class="text-red-500">*</span>
                </label>
                <input
                  v-model="customerPhone"
                  type="tel"
                  placeholder="0901 234 567"
                  class="h-11 w-full rounded-xl bg-slate-50/90 px-3.5 font-mono text-sm font-semibold tabular-nums text-slate-900 placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-1 focus:ring-[#ea580c]"
                >
              </div>
            </div>

            <!-- Khối trạng thái đã đăng nhập (1 chạm) hoặc nhập OTP 6 ô -->
            <div
              v-if="isLoggedIn && token"
              class="flex items-center gap-3 rounded-2xl bg-emerald-50/75 p-4 text-xs text-emerald-800"
            >
              <UIcon
                name="i-lucide-badge-check"
                class="size-5 shrink-0 text-emerald-600"
              />
              <div>
                <p class="font-bold text-emerald-900">
                  Tài khoản đã xác thực
                </p>
                <p class="mt-0.5 text-emerald-700">
                  Kiểm tra lại lộ trình, địa chỉ chi tiết và giá cước bên dưới rồi bấm <strong>Xác nhận đặt xe</strong> (không cần nhập lại OTP).
                </p>
              </div>
            </div>

            <!-- Khối nhập OTP 6 ô (chỉ dành cho khách chưa đăng nhập) -->
            <div
              v-else
              class="rounded-2xl bg-slate-50/80 p-4 text-center sm:p-5"
            >
              <p class="text-xs leading-relaxed text-slate-600">
                <template v-if="otpSent">
                  Mã OTP 6 số đã được gửi tới
                  <strong class="font-mono font-bold tabular-nums text-slate-900">{{ customerPhone }}</strong>
                  qua Zalo / SMS.
                </template>
                <template v-else>
                  Nhập số điện thoại và bấm <strong>Gửi mã OTP</strong> để xác thực chuyến xe.
                </template>
              </p>

              <div class="mt-3.5 flex justify-center">
                <UPinInput
                  v-model="otpValue"
                  otp
                  :length="6"
                  size="xl"
                  :ui="{
                    base: 'size-11 sm:size-12 rounded-xl bg-white ring-1 ring-slate-200 font-mono text-lg font-bold text-slate-900 focus:ring-2 focus:ring-[#ea580c]'
                  }"
                />
              </div>

              <div class="mt-3 text-xs text-slate-500">
                <template v-if="otpSent">
                  Không nhận được mã?
                  <button
                    type="button"
                    class="cursor-pointer font-semibold text-[#ea580c] disabled:cursor-not-allowed disabled:opacity-50"
                    :disabled="resendCooldown > 0 || otpLoading || otpSending"
                    @click="handleResendOtp"
                  >
                    {{ resendCooldown > 0 ? `Gửi lại (${resendCooldown}s)` : 'Gửi lại' }}
                  </button>
                </template>
                <button
                  v-else
                  type="button"
                  class="cursor-pointer font-semibold text-[#ea580c] hover:underline disabled:opacity-50"
                  :disabled="otpSending"
                  @click="sendOtpToPhone"
                >
                  {{ otpSending ? 'Đang gửi mã OTP...' : 'Gửi mã OTP ngay' }}
                </button>
              </div>
            </div>

            <div
              v-if="otpError"
              class="rounded-xl bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-700"
            >
              {{ otpError }}
            </div>

            <!-- Thẻ tóm tắt lộ trình & cước thật -->
            <div class="space-y-2 rounded-2xl bg-slate-50/75 p-4 text-xs">
              <div class="flex items-start justify-between gap-3">
                <span class="text-slate-500">Điểm đón</span>
                <strong class="text-right text-slate-900">
                  {{ [sync.bookingForm.pickupDetail, sync.bookingForm.pickupWard, sync.bookingForm.pickupArea].filter(Boolean).join(', ') }}
                </strong>
              </div>
              <div class="flex items-start justify-between gap-3">
                <span class="text-slate-500">Điểm đến</span>
                <strong class="text-right text-slate-900">
                  {{ [sync.bookingForm.dropoffDetail, sync.bookingForm.dropoffWard, sync.bookingForm.dropoffArea].filter(Boolean).join(', ') }}
                </strong>
              </div>
              <div class="flex items-start justify-between gap-3">
                <span class="text-slate-500">Khởi hành</span>
                <span class="text-right font-medium text-slate-900">
                  {{ sync.bookingForm.time || '07:00' }} · {{ departureDateLabel }}
                </span>
              </div>
              <div class="flex items-start justify-between gap-3">
                <span class="text-slate-500">Loại xe</span>
                <span class="text-right font-medium text-slate-900">
                  Xe {{ sync.bookingForm.car || '5 chỗ' }}{{ sync.bookingForm.passengers ? ` · ${sync.bookingForm.passengers}` : '' }}
                </span>
              </div>
              <div
                v-if="sync.formattedDistance.value !== '—'"
                class="flex items-start justify-between gap-3"
              >
                <span class="text-slate-500">Quãng đường dự kiến</span>
                <span class="text-right font-medium text-slate-900">
                  {{ sync.formattedDistance.value }}{{ sync.formattedDuration.value ? ` (${sync.formattedDuration.value})` : '' }}
                </span>
              </div>
              <div class="flex items-center justify-between gap-3 border-t border-slate-200/70 pt-2">
                <span class="text-slate-500">Tổng cước</span>
                <strong class="font-mono text-base font-extrabold tabular-nums text-[#ea580c]">
                  {{ sync.formattedPrice.value }}
                </strong>
              </div>
            </div>

            <!-- 2 nút hành động -->
            <div class="flex items-center gap-3 pt-1">
              <button
                type="button"
                :disabled="otpLoading"
                class="inline-flex h-11 flex-1 cursor-pointer items-center justify-center rounded-xl bg-slate-100 px-4 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-200/75 disabled:opacity-50"
                @click="handleBackToForm"
              >
                Quay lại
              </button>
              <button
                type="button"
                :disabled="otpLoading || otpSending || (!(isLoggedIn && token) && otpSent && otpValue.length < 6)"
                class="inline-flex h-11 flex-1 cursor-pointer items-center justify-center gap-2 rounded-xl bg-[#ea580c] px-4 text-sm font-bold text-white transition-colors hover:bg-[#c2410c] disabled:cursor-not-allowed disabled:opacity-60"
                @click="handleVerifyOtp"
              >
                <UIcon
                  v-if="otpLoading || otpSending"
                  name="i-lucide-loader-2"
                  class="size-4 animate-spin"
                />
                <span>{{ (isLoggedIn && token) || otpSent ? 'Xác nhận đặt xe' : 'Gửi mã OTP' }}</span>
              </button>
            </div>
          </div>

          <!-- ========================================== -->
          <!-- STATE 3b: ĐẶT XE THÀNH CÔNG                -->
          <!-- ========================================== -->
          <div
            v-else-if="orderSuccessData"
            class="space-y-4 px-4 py-6 text-center sm:px-6 sm:py-8"
          >
            <div class="mx-auto flex size-14 items-center justify-center rounded-full bg-emerald-50 text-emerald-600">
              <UIcon
                name="i-lucide-check-circle-2"
                class="size-8"
              />
            </div>

            <div class="space-y-1">
              <h3 class="text-lg font-bold text-slate-900">
                Đặt xe thành công!
              </h3>
              <p class="mx-auto max-w-sm text-xs leading-relaxed text-slate-500">
                Hệ thống Happy Trip đã ghi nhận chuyến đi của bạn. Tài xế sẽ liên hệ xác nhận qua số điện thoại trong ít phút.
              </p>
            </div>

            <div class="space-y-2 rounded-2xl bg-slate-50/80 p-4 text-left text-xs">
              <div class="flex items-center justify-between gap-3">
                <span class="text-slate-500">Mã chuyến xe</span>
                <div class="flex items-center gap-1.5">
                  <strong class="font-mono text-sm font-bold tabular-nums text-slate-900">
                    {{ orderSuccessData.short_id || orderSuccessData.order_id }}
                  </strong>
                  <button
                    type="button"
                    class="inline-flex size-7 cursor-pointer items-center justify-center rounded-lg bg-white text-slate-500 shadow-xs ring-1 ring-slate-200/80 hover:text-[#ea580c]"
                    aria-label="Sao chép mã chuyến xe"
                    @click="handleCopyOrderCode"
                  >
                    <UIcon
                      :name="copiedOrderCode ? 'i-lucide-check' : 'i-lucide-copy'"
                      class="size-3.5"
                    />
                  </button>
                </div>
              </div>
              <div class="flex items-start justify-between gap-3">
                <span class="shrink-0 text-slate-500">Điểm đón</span>
                <span class="text-right font-medium text-slate-800">
                  {{ [sync.bookingForm.pickupDetail, sync.bookingForm.pickupWard, sync.bookingForm.pickupArea].filter(Boolean).join(', ') }}
                </span>
              </div>
              <div class="flex items-start justify-between gap-3">
                <span class="shrink-0 text-slate-500">Điểm đến</span>
                <span class="text-right font-medium text-slate-800">
                  {{ [sync.bookingForm.dropoffDetail, sync.bookingForm.dropoffWard, sync.bookingForm.dropoffArea].filter(Boolean).join(', ') }}
                </span>
              </div>
              <div class="flex items-start justify-between gap-3">
                <span class="shrink-0 text-slate-500">Khởi hành</span>
                <span class="text-right font-medium text-slate-800">
                  {{ sync.bookingForm.time || '07:00' }} · {{ departureShortDate }} (Xe {{ sync.bookingForm.car || '5 chỗ' }})
                </span>
              </div>
              <div class="flex items-center justify-between gap-3 border-t border-slate-200/70 pt-2">
                <span class="text-slate-500">Cước trọn gói</span>
                <strong class="font-mono text-base font-extrabold tabular-nums text-[#ea580c]">
                  {{ sync.formattedPrice.value }}
                </strong>
              </div>
            </div>

            <div class="flex flex-col gap-2">
              <UDropdownMenu v-if="hasVoiceLogData" :items="downloadLogMenuItems">
                <button
                  type="button"
                  class="inline-flex h-10 w-full cursor-pointer items-center justify-center gap-1.5 rounded-xl bg-slate-100 px-4 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-200/75"
                >
                  <UIcon name="i-lucide-download" class="size-3.5" />
                  <span>Tải log hội thoại (JSON / TXT)</span>
                </button>
              </UDropdownMenu>
              <button
                type="button"
                class="inline-flex h-11 w-full cursor-pointer items-center justify-center rounded-xl bg-[#ea580c] px-4 text-sm font-bold text-white transition-colors hover:bg-[#c2410c]"
                @click="handleClose"
              >
                Đóng
              </button>
            </div>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>

<style scoped>
.voice-address-card :deep(button),
.voice-address-card :deep(input) {
  background-color: #ffffff;
  border-color: transparent;
  border-radius: 0.75rem;
  box-shadow: 0 1px 2px rgba(15, 23, 42, 0.03);
}

.voice-address-card.is-missing-detail :deep(input) {
  background-color: rgba(255, 251, 235, 0.7);
  box-shadow: 0 0 0 1px rgba(251, 191, 36, 0.5);
}
</style>
