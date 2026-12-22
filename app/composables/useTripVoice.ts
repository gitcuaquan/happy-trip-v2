import { ref, onMounted, onUnmounted } from 'vue'
import { aiVoiceService } from '~/services/ai-voice.service'

export type PermissionStatus = 'prompt' | 'granted' | 'denied' | 'unsupported'
export type VoiceSpeakerMode = 'idle' | 'user' | 'assistant'
export type VoiceServerMode = 'live' | 'checking' | 'error'
export type VoiceErrorKind = 'not_configured' | 'auth' | 'rate_limited' | 'connection'
export type SessionEndedReason = 'timeout' | 'disconnected' | null

export interface TranscriptMessage {
  id: string
  role: 'user' | 'assistant'
  text: string
  timestamp: string
  isFinal: boolean
  itemId?: string
}

export interface VoiceDiagnosticEvent {
  timestamp: string
  level: 'info' | 'warn' | 'error'
  type: string
  message?: string
  data?: unknown
}

export interface VoiceTranscriptDeltaLog {
  seq: number
  draft_id: string
  session_id: string
  event_type: string
  role: 'user' | 'assistant'
  delta: string
  start_ms: number | null
  end_ms: number | null
  item_id?: string
  event_id?: string
  timestamp: string
}

export interface VoiceToolCallLog {
  call_id: string
  draft_id: string
  session_id: string
  tool_name: string
  args: Record<string, unknown>
  output: unknown
  error: string | null
  duration_ms: number | null
  started_at: string
  ended_at: string | null
}

export interface VoiceDataChannelLog {
  seq: number
  draft_id: string
  session_id: string
  direction: 'prompt_in' | 'response_out' | 'error'
  event_type: string
  event_id?: string
  payload: unknown
  timestamp: string
}

export interface VoiceTimelineTurn {
  seq: number
  draft_id: string
  session_id: string
  role: 'user' | 'assistant'
  text: string
  start_ms: number | null
  end_ms: number | null
  item_id?: string
  timestamp: string
}

export interface VoiceSessionRecord {
  session_id: string
  draft_id: string
  openai_session_id: string | null
  is_resume: boolean
  started_at: string
  ended_at: string | null
  duration_seconds: number
  ended_reason: SessionEndedReason | 'error' | null
  prompts: VoiceDataChannelLog[]
  responses: VoiceDataChannelLog[]
  errors: VoiceDataChannelLog[]
  transcript_deltas: VoiceTranscriptDeltaLog[]
  tool_calls: VoiceToolCallLog[]
}

const SENSITIVE_KEY_PATTERN = /^(api[-_]?key|openai[-_]?key|partner[-_]?key|token|auth[-_]?token|access[-_]?token|refresh[-_]?token|secret|password|pass|otp|pin|authorization|bearer|cookie|credential|sdp)$/i
const SENSITIVE_KEY_PARTIAL_PATTERN = /(api[-_]?key|token|secret|password|authorization|cookie|credential)/i

function sanitizeVoiceLogString(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{10,}\b/g, '[REDACTED_API_KEY]')
    .replace(/\bhip_[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_KEY]')
    .replace(/\bBearer\s+[A-Za-z0-9._-]{10,}\b/gi, 'Bearer [REDACTED_TOKEN]')
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]*\b/g, '[REDACTED_JWT]')
}

export function sanitizeVoiceLogValue(value: unknown, keyHint = '', depth = 0): unknown {
  if (keyHint && (SENSITIVE_KEY_PATTERN.test(keyHint) || SENSITIVE_KEY_PARTIAL_PATTERN.test(keyHint))) {
    return '[REDACTED]'
  }
  if (value === null || value === undefined) return value
  if (typeof value === 'string') return sanitizeVoiceLogString(value)
  if (typeof value === 'number' || typeof value === 'boolean') return value
  if (depth >= 6) return '[TRUNCATED]'
  if (Array.isArray(value)) {
    return value.map(item => sanitizeVoiceLogValue(item, '', depth + 1))
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = sanitizeVoiceLogValue(v, k, depth + 1)
    }
    return out
  }
  return String(value)
}

function createLogUid(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
}

export interface ResumeSessionContext {
  bookingForm?: Record<string, unknown>
  missingFields?: string[]
  fareQuote?: unknown
  summary?: string
}

export type VoiceToolHandler = (name: string, args: Record<string, unknown>) => Promise<unknown> | unknown

export const useVoiceModalState = () => useState<boolean>('voice-booking-modal-open', () => false)

export function useTripVoice(options?: {
  onToolCall?: VoiceToolHandler
  getResumeContext?: () => ResumeSessionContext
}) {
  // Trạng thái quyền micro
  const permissionStatus = ref<PermissionStatus>('prompt')
  const permissionError = ref<string | null>(null)
  const isPermissionRequested = ref(false)

  // Trạng thái phiên kết nối
  const mode = ref<VoiceServerMode>('checking')
  const isConnected = ref(false)
  const isConnecting = ref(false)
  const isStopping = ref(false)
  const isMuted = ref(false)
  const audioPlaybackBlocked = ref(false)
  const statusMessage = ref('Sẵn sàng kết nối')

  // Lỗi kết nối trợ lý AI & trạng thái tiếp tục phiên (không fallback sang Demo)
  const voiceError = ref<string | null>(null)
  const voiceErrorKind = ref<VoiceErrorKind | null>(null)
  const canResumeSession = ref(false)
  const sessionEndedReason = ref<SessionEndedReason>(null)

  // Transcript hội thoại (tách từng lượt nói thành 1 block riêng)
  const transcriptMessages = ref<TranscriptMessage[]>([])
  const userTranscript = ref('')
  const assistantTranscript = ref('')
  const inputParts = ref<string[]>([])
  const outputParts = ref<string[]>([])
  let transcriptSeq = 0
  let activeUserTurn: { id: string, itemId?: string } | null = null
  let activeAssistantTurn: { id: string, itemId?: string } | null = null

  // Sự kiện chuyển CSKH phát sinh từ tool call (khi UI lắng nghe)
  const cskhHandoffEvent = ref<Record<string, unknown> | null>(null)
  const activeToolName = ref<string | null>(null)
  let activeToolCount = 0

  // Nhật ký kỹ thuật phiên gọi (WebRTC / Live / Tool calls / Lỗi)
  const diagnosticEvents = ref<VoiceDiagnosticEvent[]>([])

  // Nhật ký chuẩn hóa theo Draft ID & từng Session ID (dùng cho tải log trên TEST)
  const draftId = ref<string>(createLogUid('draft'))
  const activeSessionId = ref<string>('')
  const callSessions = ref<VoiceSessionRecord[]>([])
  let logSeq = 0

  const getActiveSessionRecord = (): VoiceSessionRecord | null => {
    if (!activeSessionId.value) return null
    return callSessions.value.find(s => s.session_id === activeSessionId.value) || null
  }

  const ensureActiveSessionRecord = (): VoiceSessionRecord => {
    const existing = getActiveSessionRecord()
    if (existing) return existing
    const newId = createLogUid('sess')
    activeSessionId.value = newId
    const created: VoiceSessionRecord = {
      session_id: newId,
      draft_id: draftId.value,
      openai_session_id: null,
      is_resume: false,
      started_at: new Date().toISOString(),
      ended_at: null,
      duration_seconds: 0,
      ended_reason: null,
      prompts: [],
      responses: [],
      errors: [],
      transcript_deltas: [],
      tool_calls: []
    }
    callSessions.value.push(created)
    return created
  }

  const beginSessionLogRecord = (isResume: boolean): VoiceSessionRecord => {
    const newId = createLogUid('sess')
    activeSessionId.value = newId
    const rec: VoiceSessionRecord = {
      session_id: newId,
      draft_id: draftId.value,
      openai_session_id: null,
      is_resume: isResume,
      started_at: new Date().toISOString(),
      ended_at: null,
      duration_seconds: 0,
      ended_reason: null,
      prompts: [],
      responses: [],
      errors: [],
      transcript_deltas: [],
      tool_calls: []
    }
    callSessions.value.push(rec)
    return rec
  }

  const finalizeSessionLogRecord = (reason: SessionEndedReason | 'error' | null) => {
    const rec = getActiveSessionRecord()
    if (!rec) return
    const endedAt = new Date().toISOString()
    rec.ended_at = endedAt
    rec.ended_reason = reason
    const startedMs = Date.parse(rec.started_at) || Date.now()
    const endedMs = Date.parse(endedAt) || Date.now()
    rec.duration_seconds = Math.max(0, Math.round((endedMs - startedMs) / 1000))
  }

  const recordDataChannelLog = (
    direction: VoiceDataChannelLog['direction'],
    eventType: string,
    payload: unknown,
    eventId?: string
  ) => {
    const rec = ensureActiveSessionRecord()
    const entry: VoiceDataChannelLog = {
      seq: ++logSeq,
      draft_id: rec.draft_id,
      session_id: rec.session_id,
      direction,
      event_type: eventType,
      event_id: eventId,
      payload: sanitizeVoiceLogValue(payload),
      timestamp: new Date().toISOString()
    }
    if (direction === 'prompt_in') {
      rec.prompts.push(entry)
    } else if (direction === 'error') {
      rec.errors.push(entry)
    } else {
      rec.responses.push(entry)
    }
  }

  const recordTranscriptDeltaLog = (params: {
    eventType: string
    role: 'user' | 'assistant'
    delta: string
    startMs: number | null
    endMs: number | null
    itemId?: string
    eventId?: string
  }) => {
    const rec = ensureActiveSessionRecord()
    rec.transcript_deltas.push({
      seq: ++logSeq,
      draft_id: rec.draft_id,
      session_id: rec.session_id,
      event_type: params.eventType,
      role: params.role,
      delta: sanitizeVoiceLogString(params.delta),
      start_ms: params.startMs,
      end_ms: params.endMs,
      item_id: params.itemId,
      event_id: params.eventId,
      timestamp: new Date().toISOString()
    })
  }

  const resetDraftLog = () => {
    draftId.value = createLogUid('draft')
    activeSessionId.value = ''
    callSessions.value = []
    logSeq = 0
    diagnosticEvents.value = []
  }

  const recordDiagnostic = (
    level: VoiceDiagnosticEvent['level'],
    type: string,
    message?: string,
    data?: unknown
  ) => {
    const cleanMessage = typeof message === 'string' ? sanitizeVoiceLogString(message) : message
    const cleanData = data !== undefined ? sanitizeVoiceLogValue(data) : undefined
    diagnosticEvents.value.push({
      timestamp: new Date().toISOString(),
      level,
      type,
      message: cleanMessage,
      data: cleanData
    })
    if (diagnosticEvents.value.length > 250) {
      diagnosticEvents.value.shift()
    }
    if (level === 'error' && activeSessionId.value) {
      recordDataChannelLog('error', type, { message: cleanMessage, data: cleanData })
    }
  }

  const clearDiagnosticEvents = () => {
    diagnosticEvents.value = []
  }

  // Âm thanh và visualizer
  const audioLevel = ref(0)
  const waveformData = ref<number[]>(new Array(24).fill(8))
  const speakerMode = ref<VoiceSpeakerMode>('idle')

  // Web Audio Context & Streams
  let audioContext: AudioContext | null = null
  let localStream: MediaStream | null = null
  let localAnalyser: AnalyserNode | null = null
  let localSource: MediaStreamAudioSourceNode | null = null

  let remoteAudioElement: HTMLAudioElement | null = null
  let remoteStream: MediaStream | null = null
  let remoteAnalyser: AnalyserNode | null = null
  let remoteSource: MediaStreamAudioSourceNode | null = null

  // Giọng nữ tiếng Việt (MP3 từ POST /api/ai-voice/tts)
  let ttsAudio: HTMLAudioElement | null = null
  let ttsObjectUrl: string | null = null
  let ttsAnalyser: AnalyserNode | null = null
  let ttsMediaSource: MediaElementAudioSourceNode | null = null
  let ttsPlaybackId = 0
  let ttsStopCurrent: (() => void) | null = null
  const isTtsPlaying = ref(false)

  let animationFrameId: number | null = null
  let sessionTimer: ReturnType<typeof setTimeout> | null = null
  let countdownInterval: ReturnType<typeof setInterval> | null = null
  let sessionEndsAt = 0
  const MAX_SESSION_MS = 180000 // Tối đa 3 phút mỗi phiên
  const sessionDurationSeconds = Math.floor(MAX_SESSION_MS / 1000)
  const remainingSeconds = ref<number>(sessionDurationSeconds)

  // WebRTC & DataChannel
  let pc: RTCPeerConnection | null = null
  let dc: RTCDataChannel | null = null
  let currentSessionSeq = 0
  let lastInputEndMs = 0
  let lastOutputEndMs = 0
  const handledCallIds = new Set<string>()
  let activeToolHandler: VoiceToolHandler | null = options?.onToolCall ?? null
  let resumeContextProvider: (() => ResumeSessionContext) | null = options?.getResumeContext ?? null
  let onSessionReadyCallback: (() => void) | null = null

  // Danh sách callbacks lắng nghe transcript mới
  const speechDeltaListeners = new Set<(delta: string, fullTranscript: string) => void>()

  const setToolHandler = (handler: VoiceToolHandler | null) => {
    activeToolHandler = handler
  }

  const setResumeContextProvider = (provider: (() => ResumeSessionContext) | null) => {
    resumeContextProvider = provider
  }

  /**
   * Đăng ký callback khi có đoạn lời nói mới từ khách
   */
  const onSpeechDelta = (callback: (delta: string, fullTranscript: string) => void) => {
    speechDeltaListeners.add(callback)
    return () => speechDeltaListeners.delete(callback)
  }

  const emitSpeechDelta = (delta: string) => {
    const full = userTranscript.value
    speechDeltaListeners.forEach((listener) => {
      try {
        listener(delta, full)
      } catch (e) {
        console.error('[useTripVoice] listener error:', e)
      }
    })
  }

  /**
   * Kiểm tra quyền micro trên trình duyệt mà không kích hoạt prompt (nếu có API)
   */
  const checkPermission = async (): Promise<PermissionStatus> => {
    if (typeof window === 'undefined') return 'prompt'

    if (!navigator?.mediaDevices?.getUserMedia) {
      permissionStatus.value = 'unsupported'
      permissionError.value = 'Trình duyệt hoặc thiết bị của bạn không hỗ trợ thu âm Microphone.'
      return 'unsupported'
    }

    try {
      if (navigator.permissions && navigator.permissions.query) {
        const result = await navigator.permissions.query({ name: 'microphone' as PermissionName })
        if (result.state === 'granted') {
          permissionStatus.value = 'granted'
          permissionError.value = null
        } else if (result.state === 'denied') {
          permissionStatus.value = 'denied'
          permissionError.value = 'Quyền Microphone đã bị chặn trong cài đặt trình duyệt.'
        } else {
          permissionStatus.value = 'prompt'
        }

        result.onchange = () => {
          if (result.state === 'granted') {
            permissionStatus.value = 'granted'
            permissionError.value = null
          } else if (result.state === 'denied') {
            permissionStatus.value = 'denied'
            permissionError.value = 'Quyền Microphone đã bị chặn trong cài đặt trình duyệt.'
          } else {
            permissionStatus.value = 'prompt'
          }
        }
      }
    } catch {
      // Permissions API có thể không hỗ trợ microphone query trên một số trình duyệt
    }

    return permissionStatus.value
  }

  /**
   * Khởi tạo Web Audio Context và Analyser
   */
  const initAudioContext = async (stream: MediaStream) => {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
      if (!AudioCtx) return

      if (!audioContext || audioContext.state === 'closed') {
        audioContext = new AudioCtx()
      }

      if (audioContext.state === 'suspended') {
        await audioContext.resume()
      }

      localAnalyser = audioContext.createAnalyser()
      localAnalyser.fftSize = 64
      localAnalyser.smoothingTimeConstant = 0.85

      localSource = audioContext.createMediaStreamSource(stream)
      localSource.connect(localAnalyser)

      startVisualizerLoop()
    } catch (e) {
      console.warn('[useTripVoice] Lỗi khởi tạo AudioContext visualizer:', e)
    }
  }

  /**
   * Bắt đầu vòng lặp vẽ sóng âm thanh (Audio Visualizer)
   */
  const startVisualizerLoop = () => {
    if (animationFrameId !== null) return

    const bufferLength = 32
    const dataArrayLocal = new Uint8Array(bufferLength)
    const dataArrayRemote = new Uint8Array(bufferLength)

    const updateVisualizer = () => {
      let activeLevel = 0
      const bars: number[] = []

      let assistantSignal = 0
      const assistantAnalyser = remoteAnalyser || ttsAnalyser
      if (assistantAnalyser) {
        assistantAnalyser.getByteFrequencyData(dataArrayRemote)
        let sum = 0
        for (let i = 0; i < 24; i++) {
          sum += dataArrayRemote[i] || 0
        }
        assistantSignal = Math.min(100, Math.round((sum / 24 / 255) * 100))
      }

      if (assistantSignal > 8 || isTtsPlaying.value) {
        speakerMode.value = 'assistant'
        const useSimWave = isTtsPlaying.value && assistantSignal <= 8
        activeLevel = useSimWave
          ? Math.max(assistantSignal, 45 + Math.sin(Date.now() / 90) * 35)
          : assistantSignal

        for (let i = 0; i < 24; i++) {
          const raw = dataArrayRemote[i] || 0
          const synthSim = Math.abs(Math.sin((Date.now() / 150) + i * 0.4)) * 75 + 15
          const val = useSimWave ? Math.round(synthSim) : Math.round((raw / 255) * 100)
          bars.push(Math.max(12, Math.min(val, 100)))
        }
      } else {
        let userSignal = 0
        if (localAnalyser && !isMuted.value) {
          localAnalyser.getByteFrequencyData(dataArrayLocal)
          let sum = 0
          for (let i = 0; i < 24; i++) {
            sum += dataArrayLocal[i] || 0
          }
          userSignal = Math.min(100, Math.round((sum / 24 / 255) * 100))
        }

        if (userSignal > 12) {
          speakerMode.value = 'user'
          activeLevel = userSignal
          for (let i = 0; i < 24; i++) {
            const raw = dataArrayLocal[i] || 0
            const val = Math.round((raw / 255) * 100)
            bars.push(Math.max(10, Math.min(val, 100)))
          }
        } else {
          speakerMode.value = 'idle'
          activeLevel = 4
          const time = Date.now() / 400
          for (let i = 0; i < 24; i++) {
            const idleWave = Math.sin(time + i * 0.3) * 6 + 10
            bars.push(Math.round(idleWave))
          }
        }
      }

      audioLevel.value = Math.round(activeLevel)
      waveformData.value = bars

      animationFrameId = requestAnimationFrame(updateVisualizer)
    }

    animationFrameId = requestAnimationFrame(updateVisualizer)
  }

  const stopVisualizerLoop = () => {
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId)
      animationFrameId = null
    }
    audioLevel.value = 0
    waveformData.value = new Array(24).fill(8)
    speakerMode.value = 'idle'
  }

  /**
   * Xin cấp quyền Microphone trên trình duyệt
   */
  const requestPermissions = async (): Promise<boolean> => {
    if (typeof window === 'undefined') return false

    isPermissionRequested.value = true
    permissionError.value = null

    if (!navigator?.mediaDevices?.getUserMedia) {
      permissionStatus.value = 'unsupported'
      permissionError.value = 'Thiết bị hoặc trình duyệt của bạn không hỗ trợ tính năng thu âm Micro.'
      return false
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      })

      localStream = stream
      permissionStatus.value = 'granted'
      permissionError.value = null

      await initAudioContext(stream)
      return true
    } catch (err: unknown) {
      const detail = err as { name?: string, message?: string }
      console.warn('[useTripVoice] Quyền Micro bị từ chối hoặc lỗi:', err)
      if (detail?.name === 'NotAllowedError' || detail?.name === 'PermissionDeniedError') {
        permissionStatus.value = 'denied'
        permissionError.value = 'Trình duyệt chưa được cấp quyền Microphone. Vui lòng nhấn vào biểu tượng ổ khóa hoặc cài đặt trên thanh địa chỉ để BẬT Micro và thử lại.'
      } else if (detail?.name === 'NotFoundError' || detail?.name === 'DevicesNotFoundError') {
        permissionStatus.value = 'unsupported'
        permissionError.value = 'Không tìm thấy Microphone nào trên thiết bị của bạn. Vui lòng cắm tai nghe hoặc kiểm tra lại thiết bị thu âm.'
      } else {
        permissionStatus.value = 'denied'
        permissionError.value = `Lỗi truy cập Microphone: ${detail?.message || 'Không xác định'}`
      }
      return false
    }
  }

  // ─── Phát lại MP3 TTS từ server ────────────────────────────────────────
  const stopAssistantPlayback = () => {
    ttsPlaybackId++

    if (ttsStopCurrent) {
      try {
        ttsStopCurrent()
      } catch {
        // bỏ qua lỗi khi huỷ audio đang phát
      }
      ttsStopCurrent = null
    }

    if (ttsAudio) {
      try {
        ttsAudio.pause()
      } catch {
        // bỏ qua khi audio chưa sẵn sàng
      }
      try {
        ttsAudio.removeAttribute('src')
        ttsAudio.load()
      } catch {
        // bỏ qua khi audio đã bị giải phóng
      }
    }

    if (ttsObjectUrl) {
      try {
        URL.revokeObjectURL(ttsObjectUrl)
      } catch {
        // bỏ qua khi URL đã được thu hồi
      }
      ttsObjectUrl = null
    }

    isTtsPlaying.value = false
    speakerMode.value = 'idle'
  }

  const ensureTtsAudio = (): HTMLAudioElement | null => {
    if (typeof window === 'undefined') return null

    if (!ttsAudio) {
      ttsAudio = new Audio()
      ttsAudio.preload = 'auto'
      ttsAudio.setAttribute('playsinline', '')
    }

    if (!ttsMediaSource && audioContext && audioContext.state === 'running') {
      try {
        ttsAnalyser = audioContext.createAnalyser()
        ttsAnalyser.fftSize = 64
        ttsAnalyser.smoothingTimeConstant = 0.85
        ttsMediaSource = audioContext.createMediaElementSource(ttsAudio)
        ttsMediaSource.connect(ttsAnalyser)
        ttsAnalyser.connect(audioContext.destination)
      } catch (err) {
        console.warn('[useTripVoice] Không gắn được analyser cho giọng TTS:', err)
        ttsAnalyser = null
        ttsMediaSource = null
      }
    }

    return ttsAudio
  }

  const playTtsBlob = (blob: Blob, playbackId: number): Promise<boolean> => {
    return new Promise((resolve) => {
      const audio = ensureTtsAudio()
      if (!audio) {
        resolve(false)
        return
      }

      if (ttsObjectUrl) {
        try {
          URL.revokeObjectURL(ttsObjectUrl)
        } catch {
          // bỏ qua khi URL đã được thu hồi
        }
        ttsObjectUrl = null
      }

      const objectUrl = URL.createObjectURL(blob)
      ttsObjectUrl = objectUrl
      let settled = false
      let stopFn: (() => void) | null = null

      const finish = (played: boolean) => {
        if (settled) return
        settled = true
        audio.onended = null
        audio.onerror = null
        if (stopFn && ttsStopCurrent === stopFn) ttsStopCurrent = null

        if (ttsObjectUrl === objectUrl) {
          try {
            URL.revokeObjectURL(objectUrl)
          } catch {
            // bỏ qua khi URL đã được thu hồi
          }
          ttsObjectUrl = null
        }

        if (playbackId === ttsPlaybackId) {
          isTtsPlaying.value = false
          speakerMode.value = 'idle'
        }
        resolve(played)
      }
      stopFn = () => finish(false)

      audio.onended = () => finish(true)
      audio.onerror = () => finish(false)

      ttsStopCurrent = stopFn
      audio.src = objectUrl
      isTtsPlaying.value = true
      speakerMode.value = 'assistant'

      audio.play().catch((err) => {
        console.warn('[useTripVoice] Không phát được MP3 TTS:', err)
        finish(false)
      })
    })
  }

  /**
   * Phát lại câu trả lời của trợ lý bằng MP3 TTS từ server /api/ai-voice/tts
   */
  const speakTrip = async (text: string): Promise<void> => {
    const clean = (text || '').trim()
    if (!clean) return

    stopAssistantPlayback()
    const playbackId = ttsPlaybackId
    speakerMode.value = 'assistant'

    try {
      if (audioContext && audioContext.state === 'suspended') {
        try {
          await audioContext.resume()
        } catch {
          // bỏ qua nếu AudioContext đã đóng
        }
      }

      const blob = await aiVoiceService.synthesize(clean)
      if (playbackId !== ttsPlaybackId) return

      if (blob && blob.size > 0) {
        await playTtsBlob(blob, playbackId)
      } else {
        speakerMode.value = 'idle'
      }
    } catch (err) {
      console.warn('[useTripVoice] Lỗi TTS server:', err)
      if (playbackId === ttsPlaybackId) speakerMode.value = 'idle'
    }
  }

  // ─── Xử lý Tool Calling trên WebRTC DataChannel ───────────────────────
  const sendDataChannelEvent = (payload: Record<string, unknown>): boolean => {
    if (!dc || dc.readyState !== 'open') return false
    const eventType = String(payload.type || '')
    const eventId = typeof payload.event_id === 'string' ? payload.event_id : undefined
    if (
      eventType === 'response.item.create'
      || eventType === 'response.create'
      || eventType === 'session.update'
    ) {
      recordDataChannelLog('prompt_in', eventType, payload, eventId)
    }
    try {
      dc.send(JSON.stringify(payload))
      return true
    } catch (err) {
      console.warn('[useTripVoice] Không gửi được event qua DataChannel:', err)
      return false
    }
  }

  const parseToolArgs = (rawArgs: unknown): Record<string, unknown> => {
    if (!rawArgs) return {}
    if (typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      return rawArgs as Record<string, unknown>
    }
    if (typeof rawArgs === 'string') {
      try {
        const parsed = JSON.parse(rawArgs)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
          ? parsed as Record<string, unknown>
          : {}
      } catch {
        return {}
      }
    }
    return {}
  }

  const executeFunctionCall = async (callId: string, name: string, rawArgs: unknown) => {
    if (!callId || !name || handledCallIds.has(callId)) return
    handledCallIds.add(callId)

    const args = parseToolArgs(rawArgs)
    const startedAt = Date.now()
    const startedAtIso = new Date(startedAt).toISOString()
    const sessionRec = ensureActiveSessionRecord()
    const toolLogEntry: VoiceToolCallLog = {
      call_id: callId,
      draft_id: sessionRec.draft_id,
      session_id: sessionRec.session_id,
      tool_name: name,
      args: sanitizeVoiceLogValue(args) as Record<string, unknown>,
      output: null,
      error: null,
      duration_ms: null,
      started_at: startedAtIso,
      ended_at: null
    }
    sessionRec.tool_calls.push(toolLogEntry)
    let output: unknown
    let thrownError: string | null = null

    activeToolCount++
    activeToolName.value = name
    recordDiagnostic('info', `tool.start:${name}`, `Bắt đầu tool ${name}`, args)

    try {
      if (activeToolHandler) {
        output = await activeToolHandler(name, args)
      } else if (name === 'list_locations') {
        const res = await aiVoiceService.listLocations({
          city: typeof args.city === 'string' ? args.city : undefined,
          query: typeof args.query === 'string' ? args.query : undefined
        })
        output = { ok: true, ...res }
      } else if (name === 'resolve_location') {
        output = await aiVoiceService.resolveLocation(args)
      } else if (name === 'calculate_trip_fare') {
        output = await aiVoiceService.calculate(args as Parameters<typeof aiVoiceService.calculate>[0])
      } else if (name === 'request_cskh_handoff') {
        cskhHandoffEvent.value = { ...args, requestedAt: new Date().toISOString() }
        output = { ok: true, handedOff: true, ...args }
      } else {
        output = { ok: false, error: `Chưa đăng ký bộ xử lý tool ${name}` }
      }

      if (name === 'request_cskh_handoff') {
        cskhHandoffEvent.value = (output && typeof output === 'object'
          ? output as Record<string, unknown>
          : { handedOff: true })
      }
    } catch (err: unknown) {
      const detail = err as { data?: { message?: string }, statusMessage?: string, message?: string }
      thrownError = detail?.data?.message || detail?.statusMessage || detail?.message || `Lỗi thực thi tool ${name}`
      output = {
        ok: false,
        error: thrownError
      }
    } finally {
      activeToolCount = Math.max(0, activeToolCount - 1)
      if (activeToolCount === 0) {
        activeToolName.value = null
      }
    }

    const durationMs = Date.now() - startedAt
    const outObj = output && typeof output === 'object' ? (output as Record<string, unknown>) : null
    const hasToolError = Boolean(thrownError) || outObj?.ok === false || Boolean(outObj?.error)
    toolLogEntry.output = sanitizeVoiceLogValue(output)
    toolLogEntry.error = thrownError
      ? sanitizeVoiceLogString(thrownError)
      : (hasToolError ? sanitizeVoiceLogString(String(outObj?.error || outObj?.message || 'Tool failed')) : null)
    toolLogEntry.duration_ms = durationMs
    toolLogEntry.ended_at = new Date().toISOString()
    recordDiagnostic(
      hasToolError ? 'warn' : 'info',
      `tool.done:${name}`,
      `Tool ${name} xong (${durationMs}ms)`,
      output
    )

    if (!dc || dc.readyState !== 'open') return

    console.info(`[useTripVoice] Tool "${name}" completed:`, output)

    sendDataChannelEvent({
      type: 'response.item.create',
      event_id: `tool_out_${Date.now()}`,
      item: {
        type: 'function_call_output',
        call_id: callId,
        output: JSON.stringify(output)
      }
    })

    sendDataChannelEvent({
      type: 'response.create',
      event_id: `resp_tool_${Date.now()}`
    })
  }

  const formatTurnTime = () => {
    const now = new Date()
    return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  }

  const syncSummaryTranscripts = () => {
    const latestUser = [...transcriptMessages.value].reverse().find(m => m.role === 'user')
    const latestAssistant = [...transcriptMessages.value].reverse().find(m => m.role === 'assistant')
    userTranscript.value = latestUser ? latestUser.text.trim().slice(-800) : ''
    assistantTranscript.value = latestAssistant ? latestAssistant.text.trim().slice(-800) : ''
  }

  const finalizeTurn = (role: 'user' | 'assistant', finalText?: string, itemId?: string) => {
    const activeTurn = role === 'user' ? activeUserTurn : activeAssistantTurn
    let target = itemId
      ? [...transcriptMessages.value].reverse().find(m => m.role === role && m.itemId === itemId)
      : undefined
    if (!target && activeTurn) {
      target = transcriptMessages.value.find(m => m.id === activeTurn.id)
    }

    const cleanFinal = typeof finalText === 'string' ? finalText.trim() : ''
    if (target) {
      if (cleanFinal) target.text = cleanFinal
      target.isFinal = true
      if (!target.text.trim()) {
        transcriptMessages.value = transcriptMessages.value.filter(m => m.id !== target!.id)
      }
    } else if (cleanFinal) {
      transcriptMessages.value.push({
        id: `${role}_${++transcriptSeq}`,
        role,
        text: cleanFinal,
        timestamp: formatTurnTime(),
        isFinal: true,
        itemId
      })
    }

    if (role === 'user') activeUserTurn = null
    else activeAssistantTurn = null
    syncSummaryTranscripts()
  }

  const appendTurnDelta = (role: 'user' | 'assistant', delta: string, itemId?: string) => {
    if (!delta) return

    // Đóng lượt nói của phía còn lại nếu vẫn đang mở
    if (role === 'user' && activeAssistantTurn) {
      finalizeTurn('assistant')
    } else if (role === 'assistant' && activeUserTurn) {
      finalizeTurn('user')
    }

    const activeTurn = role === 'user' ? activeUserTurn : activeAssistantTurn
    const shouldStartNew = !activeTurn
      || (Boolean(itemId) && Boolean(activeTurn.itemId) && activeTurn.itemId !== itemId)

    if (shouldStartNew) {
      if (activeTurn) {
        finalizeTurn(role)
      }
      const newId = `${role}_${++transcriptSeq}`
      const msg: TranscriptMessage = {
        id: newId,
        role,
        text: delta,
        timestamp: formatTurnTime(),
        isFinal: false,
        itemId
      }
      transcriptMessages.value.push(msg)
      if (role === 'user') activeUserTurn = { id: newId, itemId }
      else activeAssistantTurn = { id: newId, itemId }
    } else if (activeTurn) {
      const existing = transcriptMessages.value.find(m => m.id === activeTurn.id)
      if (existing) {
        existing.text += delta
        if (itemId && !existing.itemId) existing.itemId = itemId
      }
    }

    syncSummaryTranscripts()
  }

  const clearTranscript = () => {
    transcriptMessages.value = []
    inputParts.value = []
    outputParts.value = []
    userTranscript.value = ''
    assistantTranscript.value = ''
    activeUserTurn = null
    activeAssistantTurn = null
  }

  const stopSessionCountdown = () => {
    if (countdownInterval) {
      clearInterval(countdownInterval)
      countdownInterval = null
    }
    sessionEndsAt = 0
  }

  const startSessionCountdown = () => {
    stopSessionCountdown()
    sessionEndsAt = Date.now() + MAX_SESSION_MS
    remainingSeconds.value = sessionDurationSeconds
    countdownInterval = setInterval(() => {
      if (!sessionEndsAt) return
      const left = Math.max(0, Math.ceil((sessionEndsAt - Date.now()) / 1000))
      remainingSeconds.value = left
      if (left <= 0) {
        stopSessionCountdown()
      }
    }, 1000)
  }

  const resetTurnTracking = () => {
    lastInputEndMs = 0
    lastOutputEndMs = 0
  }

  const dispatchFunctionCallFromPayload = (payload: Record<string, unknown>) => {
    const payloadType = String(payload.type || '')

    if (payloadType === 'response.function_call_arguments.done') {
      const callId = String(payload.call_id || '')
      const name = String(payload.name || '')
      console.info(`[useTripVoice] Function call args done: ${name} (${callId})`)
      void executeFunctionCall(callId, name, payload.arguments)
      return true
    }

    if (payloadType === 'response.output_item.done') {
      const item = payload.item as Record<string, unknown> | undefined
      if (item?.type === 'function_call') {
        const callId = String(item.call_id || '')
        const name = String(item.name || '')
        console.info(`[useTripVoice] Function call item done: ${name} (${callId})`)
        void executeFunctionCall(callId, name, item.arguments)
        return true
      }
    }

    return false
  }

  /**
   * Xử lý sự kiện nhận từ OpenAI Live WebRTC DataChannel
   */
  const handleLiveEvent = (e: Record<string, unknown>) => {
    const eventType = String(e.type || '')
    const itemId = typeof e.item_id === 'string'
      ? e.item_id
      : (typeof e.response_id === 'string' ? e.response_id : undefined)

    if (eventType === 'session.started' || eventType === 'session.created') {
      console.info(`[useTripVoice] Live ${eventType}:`, e.session || '')
      const sessionObj = e.session && typeof e.session === 'object' ? (e.session as Record<string, unknown>) : null
      const rec = ensureActiveSessionRecord()
      if (sessionObj && typeof sessionObj.id === 'string' && sessionObj.id) {
        rec.openai_session_id = sessionObj.id
      }
      recordDataChannelLog('response_out', eventType, { session_id: sessionObj?.id || rec.openai_session_id }, typeof e.event_id === 'string' ? e.event_id : undefined)
      recordDiagnostic('info', eventType, 'Phiên OpenAI Live đã sẵn sàng')
      isConnected.value = true
      isConnecting.value = false
      mode.value = 'live'
      statusMessage.value = 'Trip đang lắng nghe 🎙️ (OpenAI Live WebRTC)'
      onSessionReadyCallback?.()
      return
    }

    if (eventType === 'session.delegation.created') {
      if (activeUserTurn) finalizeTurn('user')
      console.info('[useTripVoice] Delegation created:', e.delegation)
      recordDiagnostic('info', eventType, 'Khởi tạo luồng xử lý tool', e.delegation)
      return
    }

    if (eventType === 'info') {
      console.info('[useTripVoice] Live info:', e.code, e.message)
      recordDiagnostic('info', 'live.info', String(e.message || e.code || ''), { code: e.code })
      return
    }

    if (eventType === 'input_audio_buffer.speech_started') {
      if (activeUserTurn) finalizeTurn('user')
      if (activeAssistantTurn) finalizeTurn('assistant')
      return
    }

    if (
      (eventType === 'session.input_transcript.delta' || eventType === 'conversation.item.input_audio_transcription.delta')
      && typeof e.delta === 'string'
    ) {
      const startMs = typeof e.start_ms === 'number' ? e.start_ms : null
      const endMs = typeof e.end_ms === 'number' ? e.end_ms : null
      recordTranscriptDeltaLog({
        eventType,
        role: 'user',
        delta: e.delta,
        startMs,
        endMs,
        itemId,
        eventId: typeof e.event_id === 'string' ? e.event_id : undefined
      })
      if (startMs !== null && lastInputEndMs > 0 && startMs - lastInputEndMs > 1800 && activeUserTurn) {
        finalizeTurn('user')
      }
      if (endMs !== null) lastInputEndMs = endMs
      inputParts.value.push(e.delta)
      appendTurnDelta('user', e.delta, itemId)
      emitSpeechDelta(e.delta)
      return
    }

    if (
      eventType === 'session.input_transcript.done'
      || eventType === 'conversation.item.input_audio_transcription.completed'
    ) {
      const fullText = typeof e.transcript === 'string' ? e.transcript : undefined
      recordDataChannelLog('response_out', eventType, { transcript: fullText, item_id: itemId }, typeof e.event_id === 'string' ? e.event_id : undefined)
      finalizeTurn('user', fullText, itemId)
      return
    }

    if (eventType === 'response.created') {
      if (activeAssistantTurn) finalizeTurn('assistant')
      return
    }

    if (
      (eventType === 'session.output_transcript.delta'
        || eventType === 'response.output_audio_transcript.delta'
        || eventType === 'response.audio_transcript.delta')
      && typeof e.delta === 'string'
    ) {
      const startMs = typeof e.start_ms === 'number' ? e.start_ms : null
      const endMs = typeof e.end_ms === 'number' ? e.end_ms : null
      recordTranscriptDeltaLog({
        eventType,
        role: 'assistant',
        delta: e.delta,
        startMs,
        endMs,
        itemId,
        eventId: typeof e.event_id === 'string' ? e.event_id : undefined
      })
      if (startMs !== null && lastOutputEndMs > 0 && startMs - lastOutputEndMs > 1800 && activeAssistantTurn) {
        finalizeTurn('assistant')
      }
      if (endMs !== null) lastOutputEndMs = endMs
      outputParts.value.push(e.delta)
      appendTurnDelta('assistant', e.delta, itemId)
      return
    }

    if (
      eventType === 'session.output_transcript.done'
      || eventType === 'response.output_audio_transcript.done'
      || eventType === 'response.audio_transcript.done'
      || eventType === 'response.done'
    ) {
      const fullText = typeof e.transcript === 'string' ? e.transcript : undefined
      recordDataChannelLog('response_out', eventType, { transcript: fullText, item_id: itemId, response: e.response }, typeof e.event_id === 'string' ? e.event_id : undefined)
      finalizeTurn('assistant', fullText, itemId)
      return
    }

    // OpenAI Live bọc các sự kiện của Responses delegation bên trong `response.event`
    if (eventType === 'response.event' && e.event && typeof e.event === 'object') {
      const inner = e.event as Record<string, unknown>
      const innerType = String(inner.type || '')
      if (dispatchFunctionCallFromPayload(inner)) return

      if (innerType === 'response.failed') {
        const resp = inner.response as { error?: { message?: string, code?: string } } | undefined
        console.error('[useTripVoice] Delegated response.failed:', resp?.error || inner)
        recordDataChannelLog('error', 'response.failed', resp?.error || inner, typeof inner.event_id === 'string' ? inner.event_id : undefined)
        recordDiagnostic('error', 'response.failed', resp?.error?.message || 'Delegated response failed', resp?.error || inner)
      }
      if (innerType === 'response.done' || innerType === 'response.completed') {
        recordDataChannelLog('response_out', `response.event:${innerType}`, inner.response || inner, typeof inner.event_id === 'string' ? inner.event_id : undefined)
        if (activeAssistantTurn) finalizeTurn('assistant')
      }
      return
    }

    if (dispatchFunctionCallFromPayload(e)) return

    if (eventType === 'session.closed') {
      const reason = String(e.reason || '')
      console.warn('[useTripVoice] Live session.closed:', reason, e.usage || '')
      recordDiagnostic('warn', 'session.closed', `OpenAI đóng phiên: ${reason || 'unknown'}`, e.usage)
      if (reason === 'expired') {
        statusMessage.value = 'Phiên Live kết thúc sau 3 phút. Nhấn "Tiếp tục phiên" để trò chuyện tiếp.'
        endSession('timeout')
      } else if (reason === 'close_requested') {
        endSession(null)
      } else {
        mode.value = 'error'
        setVoiceError(
          'connection',
          `Phiên kết nối OpenAI Live đã đóng (${reason || 'disconnected'}). Vui lòng bấm "Tiếp tục phiên".`
        )
        endSession('disconnected')
      }
      return
    }

    if (eventType === 'error') {
      const errObj = (e.error || {}) as Record<string, unknown>
      const code = String(errObj.code || e.code || '')
      const msg = String(errObj.message || e.message || '')
      const param = String(errObj.param || '')
      console.error('[useTripVoice] Live event error:', { code, msg, param, clientEventId: e.client_event_id, raw: e })

      if (code === 'missing_scope' && msg.toLowerCase().includes('history compaction')) return
      if (code === 'response_cancel_not_active') return

      const signature = `${code} ${msg}`
      const kind: VoiceErrorKind = /rate_limit|quota|429/i.test(signature)
        ? 'rate_limited'
        : /invalid_api_key|unauthorized|authentication|permission|forbidden|401|403/i.test(signature)
          ? 'auth'
          : 'connection'

      const detail = msg ? `${msg}${code ? ` (${code})` : ''}` : code
      mode.value = 'error'
      setVoiceError(
        kind,
        detail
          ? `Lỗi OpenAI Live: ${detail}. Vui lòng bấm "Tiếp tục phiên" hoặc "Thử lại" để kết nối lại.`
          : 'Lỗi kết nối OpenAI Live. Vui lòng bấm "Tiếp tục phiên" hoặc "Thử lại" để kết nối lại.'
      )

      endSession('disconnected')
    }
  }

  // ─── Quản lý lỗi kết nối (KHÔNG fallback sang Demo) ───────────────────
  const clearVoiceError = () => {
    voiceError.value = null
    voiceErrorKind.value = null
  }

  const setVoiceError = (kind: VoiceErrorKind, message: string) => {
    voiceErrorKind.value = kind
    voiceError.value = message
    statusMessage.value = message
    isConnecting.value = false
    recordDiagnostic('error', `voice.error:${kind}`, message)
  }

  const describeSessionError = (err: unknown): { kind: VoiceErrorKind, message: string } => {
    const detail = (err || {}) as { statusCode?: number, status?: number, statusMessage?: string, message?: string }
    const status = Number(detail.statusCode || detail.status || 0)
    const raw = String(detail.statusMessage || detail.message || '').trim()
    const looksTechnical = /failed to fetch|networkerror|load failed|timeout|aborted|http error|sdp|webrtc|ice/i.test(raw)

    if (status === 429) {
      return {
        kind: 'rate_limited',
        message: raw && !looksTechnical
          ? raw
          : 'Trợ lý AI đang giới hạn số phiên kết nối. Vui lòng thử lại sau ít phút.'
      }
    }

    if (status === 401 || status === 403) {
      return {
        kind: 'auth',
        message: 'Không xác thực được với OpenAI (API key không hợp lệ hoặc thiếu quyền). Vui lòng kiểm tra cấu hình.'
      }
    }

    if (raw && !looksTechnical) {
      return { kind: 'connection', message: raw }
    }

    return {
      kind: 'connection',
      message: 'Không kết nối được tới trợ lý AI. Vui lòng kiểm tra kết nối mạng và thử lại.'
    }
  }

  const buildResumeContextMessage = (ctx: ResumeSessionContext): string => {
    const filledForm: Record<string, string> = {}
    if (ctx.bookingForm && typeof ctx.bookingForm === 'object') {
      for (const [k, v] of Object.entries(ctx.bookingForm)) {
        if (typeof v === 'string' && v.trim()) {
          filledForm[k] = v.trim()
        }
      }
    }

    const missing = Array.isArray(ctx.missingFields) ? ctx.missingFields : []
    const parts = [
      '[Khôi phục phiên hội thoại sau khi kết nối bị ngắt hoặc hết thời lượng]: Khách đang tiếp tục cuộc gọi đặt xe đang dở. Không chào lại từ đầu và không bắt khách đọc lại các thông tin đã có.',
      `Thông tin biểu mẫu hiện có: ${JSON.stringify(filledForm)}.`,
      missing.length > 0
        ? `Các trường còn thiếu theo thứ tự ưu tiên: ${missing.join(', ')}.`
        : 'Biểu mẫu đã đủ các trường chính.'
    ]

    if (ctx.fareQuote && typeof ctx.fareQuote === 'object') {
      parts.push(`Báo giá hiện tại: ${JSON.stringify(ctx.fareQuote)}.`)
    }

    if (ctx.summary?.trim()) {
      parts.push(`Tóm tắt ngữ cảnh: ${ctx.summary.trim()}.`)
    } else {
      const recentUser = userTranscript.value.trim().slice(-250)
      const recentAssistant = assistantTranscript.value.trim().slice(-250)
      if (recentUser || recentAssistant) {
        parts.push(`Đoạn trao đổi gần nhất — Khách: "${recentUser || '…'}"; Trip: "${recentAssistant || '…'}".`)
      }
    }

    parts.push('Hãy nói một câu ngắn gọn xác nhận tiếp tục hỗ trợ và hỏi tiếp đúng thông tin còn thiếu tiếp theo (hoặc mời khách xác nhận nếu đã đủ).')
    return parts.join(' ')
  }

  const resumeAudioPlayback = async () => {
    if (!remoteAudioElement) return
    try {
      await remoteAudioElement.play()
      audioPlaybackBlocked.value = false
    } catch (err) {
      console.warn('[useTripVoice] Không thể bật phát âm thanh WebRTC:', err)
    }
  }

  const cleanupPeerAndAudio = () => {
    onSessionReadyCallback = null
    if (dc) {
      dc.onopen = null
      dc.onmessage = null
      dc.onerror = null
      dc.onclose = null
      try { dc.close() } catch { /* noop */ }
      dc = null
    }
    if (pc) {
      pc.ontrack = null
      pc.onconnectionstatechange = null
      pc.oniceconnectionstatechange = null
      try { pc.close() } catch { /* noop */ }
      pc = null
    }
    if (remoteAudioElement) {
      remoteAudioElement.pause()
      remoteAudioElement.srcObject = null
      if (remoteAudioElement.parentNode) {
        remoteAudioElement.parentNode.removeChild(remoteAudioElement)
      }
      remoteAudioElement = null
    }
    remoteStream = null
    remoteAnalyser = null
    remoteSource = null
    audioPlaybackBlocked.value = false
  }

  /**
   * Mở phiên kết nối AI Voice Live qua WebRTC (dùng chung cho startSession và resumeSession).
   * Lỗi server hoặc mất kết nối OpenAI -> báo voiceError rõ ràng và dừng phiên, không fallback Demo.
   */
  const openLiveSession = async (sessionOptions: {
    preserveTranscript: boolean
    resumeContext?: ResumeSessionContext | null
  }) => {
    if (isConnected.value || isConnecting.value) return

    const mySeq = ++currentSessionSeq
    const { preserveTranscript, resumeContext = null } = sessionOptions

    if (sessionTimer) {
      clearTimeout(sessionTimer)
      sessionTimer = null
    }
    stopSessionCountdown()
    cleanupPeerAndAudio()
    resetTurnTracking()

    clearVoiceError()
    handledCallIds.clear()
    canResumeSession.value = false
    sessionEndedReason.value = null
    mode.value = 'checking'
    isConnecting.value = true
    isStopping.value = false
    statusMessage.value = 'Đang kiểm tra quyền Microphone...'

    if (!preserveTranscript) {
      cskhHandoffEvent.value = null
      clearTranscript()
      clearDiagnosticEvents()
    } else {
      if (activeUserTurn) finalizeTurn('user')
      if (activeAssistantTurn) finalizeTurn('assistant')
    }
    beginSessionLogRecord(Boolean(preserveTranscript))
    recordDiagnostic('info', preserveTranscript ? 'session.resuming' : 'session.starting', preserveTranscript ? 'Khôi phục phiên Live' : 'Bắt đầu phiên Live mới')
    remainingSeconds.value = sessionDurationSeconds

    const hasLiveMicTrack = Boolean(
      localStream && localStream.getAudioTracks().some(t => t.readyState === 'live')
    )
    if (permissionStatus.value !== 'granted' || !hasLiveMicTrack) {
      const granted = await requestPermissions()
      if (mySeq !== currentSessionSeq) return
      if (!granted) {
        isConnecting.value = false
        mode.value = 'error'
        statusMessage.value = 'Yêu cầu cấp quyền Micro để bắt đầu hội thoại.'
        if (preserveTranscript) {
          canResumeSession.value = true
          sessionEndedReason.value = 'disconnected'
        }
        return
      }
    }

    if (audioContext && audioContext.state === 'suspended') {
      try {
        await audioContext.resume()
      } catch {
        // bỏ qua nếu trình duyệt chưa cho resume AudioContext
      }
    }

    statusMessage.value = 'Đang kiểm tra trạng thái máy chủ...'

    let serverStatus: Awaited<ReturnType<typeof aiVoiceService.getStatus>> | null = null
    try {
      serverStatus = await aiVoiceService.getStatus()
    } catch (statusErr) {
      console.warn('[useTripVoice] Không lấy được trạng thái AI Voice:', statusErr)
      serverStatus = null
    }
    if (mySeq !== currentSessionSeq) return

    if (!serverStatus) {
      isConnected.value = false
      mode.value = 'error'
      setVoiceError('connection', 'Không kiểm tra được trạng thái trợ lý AI. Vui lòng kiểm tra kết nối mạng rồi thử lại.')
      if (preserveTranscript) {
        canResumeSession.value = true
        sessionEndedReason.value = 'disconnected'
      }
      return
    }

    const hasLiveKey = Boolean(serverStatus.hasOpenAIKey && serverStatus.mode === 'live')
    if (!hasLiveKey) {
      isConnected.value = false
      mode.value = 'error'
      setVoiceError(
        'not_configured',
        'Trợ lý giọng nói AI chưa được cấu hình OpenAI trên hệ thống. Vui lòng thử lại sau hoặc liên hệ bộ phận hỗ trợ.'
      )
      return
    }

    try {
      statusMessage.value = preserveTranscript ? 'Đang nối lại kết nối WebRTC Live...' : 'Đang thiết lập kết nối WebRTC Live...'
      const peer = new RTCPeerConnection({
        iceServers: [{ urls: 'stun:stun.l.google.com:19302' }]
      })
      pc = peer

      if (localStream) {
        localStream.getTracks().forEach((track) => {
          track.enabled = !isMuted.value
          peer.addTrack(track, localStream!)
        })
      }

      peer.ontrack = (e) => {
        if (mySeq !== currentSessionSeq) return
        remoteStream = e.streams[0] || new MediaStream([e.track])
        console.info('[useTripVoice] Remote audio track received:', e.track.kind, 'stream tracks:', remoteStream.getTracks().length)
        recordDiagnostic('info', 'webrtc.ontrack', `Nhận remote audio (${e.track.kind})`)

        if (!remoteAudioElement) {
          remoteAudioElement = document.createElement('audio')
          remoteAudioElement.autoplay = true
          remoteAudioElement.setAttribute('playsinline', '')
          remoteAudioElement.style.display = 'none'
          if (typeof document !== 'undefined' && document.body) {
            document.body.appendChild(remoteAudioElement)
          }
        }
        remoteAudioElement.volume = 1.0
        remoteAudioElement.srcObject = remoteStream
        remoteAudioElement.play()
          .then(() => {
            audioPlaybackBlocked.value = false
          })
          .catch((err) => {
            console.warn('[useTripVoice] Trình duyệt chặn autoplay âm thanh WebRTC:', err)
            audioPlaybackBlocked.value = true
            recordDiagnostic('warn', 'audio.autoplay_blocked', 'Trình duyệt chặn autoplay âm thanh WebRTC')
          })

        if (audioContext && remoteStream) {
          try {
            remoteAnalyser = audioContext.createAnalyser()
            remoteAnalyser.fftSize = 64
            remoteAnalyser.smoothingTimeConstant = 0.85
            remoteSource = audioContext.createMediaStreamSource(remoteStream)
            remoteSource.connect(remoteAnalyser)
          } catch (analyserErr) {
            console.warn('[useTripVoice] Không thể tạo remote analyser:', analyserErr)
          }
        }
      }

      peer.onconnectionstatechange = () => {
        if (mySeq !== currentSessionSeq) return
        const state = peer.connectionState
        console.info('[useTripVoice] WebRTC connectionState:', state)
        recordDiagnostic(state === 'failed' || state === 'disconnected' ? 'warn' : 'info', 'webrtc.connection_state', state)
        if ((state === 'failed' || state === 'disconnected' || state === 'closed') && !isStopping.value && (isConnected.value || isConnecting.value)) {
          mode.value = 'error'
          setVoiceError('connection', 'Mất kết nối WebRTC tới trợ lý AI. Vui lòng bấm "Tiếp tục phiên" để kết nối lại.')
          endSession('disconnected')
        }
      }

      peer.oniceconnectionstatechange = () => {
        if (mySeq !== currentSessionSeq) return
        console.info('[useTripVoice] WebRTC iceConnectionState:', peer.iceConnectionState)
      }

      const dataChannel = peer.createDataChannel('oai-events')
      dc = dataChannel

      let initialPromptSent = false
      const sendInitialSessionPrompt = () => {
        if (initialPromptSent || dataChannel.readyState !== 'open') return
        initialPromptSent = true

        const text = resumeContext
          ? buildResumeContextMessage(resumeContext)
          : '[Hệ thống - Khách vừa kết nối cuộc gọi, chưa nói gì]: Hãy nói thẳng lời chào bằng tiếng Việt ngay lập tức. TUYỆT ĐỐI KHÔNG gọi delegation hay bất kỳ tool nào (không gọi list_locations), KHÔNG nói tiếng Anh hay câu đệm. Chỉ nói đúng một câu: "Dạ em chào anh chị! Anh/chị đi từ đâu đến đâu để em báo giá ạ?"'

        console.info(`[useTripVoice] Sending ${resumeContext ? 'resume context' : 'opening greeting'} via response.item.create + response.create`)
        recordDiagnostic('info', resumeContext ? 'prompt.resume' : 'prompt.greeting', resumeContext ? 'Gửi ngữ cảnh khôi phục phiên' : 'Gửi lệnh kích hoạt lời chào')

        sendDataChannelEvent({
          type: 'response.item.create',
          event_id: `${resumeContext ? 'resume_ctx' : 'greet_ctx'}_${Date.now()}`,
          item: {
            type: 'message',
            role: 'user',
            content: [
              {
                type: 'input_text',
                text
              }
            ]
          }
        })
        sendDataChannelEvent({
          type: 'response.create',
          event_id: `${resumeContext ? 'resp_resume' : 'resp_greet'}_${Date.now()}`
        })
      }

      onSessionReadyCallback = sendInitialSessionPrompt

      dataChannel.onopen = () => {
        if (mySeq !== currentSessionSeq) return
        console.info('[useTripVoice] DataChannel oai-events opened')
        recordDiagnostic('info', 'datachannel.open', 'Kênh dữ liệu oai-events đã mở')
      }
      dataChannel.onmessage = (ev) => {
        if (mySeq !== currentSessionSeq) return
        try {
          const parsed = JSON.parse(ev.data)
          if (parsed && typeof parsed === 'object') {
            handleLiveEvent(parsed as Record<string, unknown>)
          }
        } catch {
          // bỏ qua frame không phải JSON
        }
      }
      dataChannel.onerror = (ev) => {
        if (mySeq !== currentSessionSeq) return
        console.error('[useTripVoice] DataChannel error:', ev)
        recordDiagnostic('error', 'datachannel.error', 'Lỗi DataChannel oai-events')
        if (!isStopping.value && (isConnected.value || isConnecting.value)) {
          mode.value = 'error'
          setVoiceError('connection', 'Lỗi kênh dữ liệu OpenAI Live. Vui lòng bấm "Tiếp tục phiên".')
          endSession('disconnected')
        }
      }
      dataChannel.onclose = () => {
        if (mySeq !== currentSessionSeq) return
        console.warn('[useTripVoice] DataChannel closed')
        if (!isStopping.value && (isConnected.value || isConnecting.value)) {
          mode.value = 'error'
          setVoiceError('connection', 'Kết nối với trợ lý AI đã bị ngắt. Vui lòng bấm "Tiếp tục phiên".')
          endSession('disconnected')
        }
      }

      const offer = await peer.createOffer()
      await peer.setLocalDescription(offer)

      await new Promise<void>((resolve) => {
        if (peer.iceGatheringState === 'complete') {
          resolve()
          return
        }
        let settled = false
        const finish = () => {
          if (settled) return
          settled = true
          clearTimeout(timeout)
          peer.removeEventListener('icegatheringstatechange', onChange)
          peer.removeEventListener('icecandidate', onCandidate)
          resolve()
        }
        const timeout = setTimeout(finish, 2500)
        function onChange() {
          if (peer.iceGatheringState === 'complete') finish()
        }
        function onCandidate(ev: RTCPeerConnectionIceEvent) {
          if (!ev.candidate) finish()
        }
        peer.addEventListener('icegatheringstatechange', onChange)
        peer.addEventListener('icecandidate', onCandidate)
      })
      if (mySeq !== currentSessionSeq) return

      statusMessage.value = 'Đang bắt tay với OpenAI Live...'
      const sdpBody = peer.localDescription?.sdp || ''
      const sessionResult = await aiVoiceService.createSession(sdpBody)
      if (mySeq !== currentSessionSeq) return

      if (sessionResult.demo || !sessionResult.sdp) {
        throw Object.assign(
          new Error(sessionResult.message || 'Không tạo được phiên trò chuyện với OpenAI.'),
          { statusCode: 502, statusMessage: sessionResult.message }
        )
      }

      if (sessionResult.sessionId) {
        const activeRec = getActiveSessionRecord()
        if (activeRec) activeRec.openai_session_id = sessionResult.sessionId
      }
      recordDiagnostic('info', 'sdp.handshake_ok', 'Tạo phiên OpenAI Live thành công', { sessionId: sessionResult.sessionId })

      await peer.setRemoteDescription({ type: 'answer', sdp: sessionResult.sdp })
      if (mySeq !== currentSessionSeq) return

      mode.value = 'live'
      isConnected.value = true
      isConnecting.value = false
      statusMessage.value = 'Trip đang lắng nghe 🎙️ (OpenAI Live)'
      startSessionCountdown()

      sessionTimer = setTimeout(() => {
        if (mySeq !== currentSessionSeq) return
        remainingSeconds.value = 0
        stopSessionCountdown()
        statusMessage.value = 'Phiên Live kết thúc sau 3 phút. Nhấn "Tiếp tục phiên" để trò chuyện tiếp.'
        endSession('timeout')
      }, MAX_SESSION_MS)
    } catch (err: unknown) {
      if (mySeq !== currentSessionSeq) return
      const detail = (err || {}) as { message?: string }
      console.error('[useTripVoice] Lỗi kết nối OpenAI Live:', detail.message || err)
      cleanupPeerAndAudio()
      isConnected.value = false
      isConnecting.value = false
      mode.value = 'error'

      const described = describeSessionError(err)
      setVoiceError(described.kind, described.message)
      finalizeSessionLogRecord('error')
      if (preserveTranscript) {
        canResumeSession.value = true
        sessionEndedReason.value = 'disconnected'
      }
    }
  }

  /**
   * Bắt đầu phiên AI Voice Live mới
   */
  const startSession = async () => {
    await openLiveSession({ preserveTranscript: false, resumeContext: null })
  }

  /**
   * Tiếp tục phiên AI Voice khi hết 3 phút hoặc bị ngắt giữa chừng, giữ nguyên biểu mẫu & ngữ cảnh
   */
  const resumeSession = async (contextOverride?: ResumeSessionContext) => {
    const context = contextOverride ?? resumeContextProvider?.() ?? {}
    await openLiveSession({ preserveTranscript: true, resumeContext: context })
  }

  /**
   * Kết thúc cuộc gọi và giải phóng tài nguyên WebRTC
   */
  const endSession = (reason: SessionEndedReason = null) => {
    if (isStopping.value) return
    isStopping.value = true
    currentSessionSeq++

    if (sessionTimer) {
      clearTimeout(sessionTimer)
      sessionTimer = null
    }
    stopSessionCountdown()
    if (reason === 'timeout') {
      remainingSeconds.value = 0
    }
    if (activeUserTurn) finalizeTurn('user')
    if (activeAssistantTurn) finalizeTurn('assistant')

    handledCallIds.clear()

    try {
      if (dc?.readyState === 'open') {
        dc.send(JSON.stringify({ type: 'session.close', event_id: 'close_' + Date.now() }))
      }
    } catch {
      // bỏ qua khi DataChannel đã đóng
    }

    cleanupPeerAndAudio()
    stopAssistantPlayback()

    isConnected.value = false
    isConnecting.value = false
    isStopping.value = false
    speakerMode.value = 'idle'
    sessionEndedReason.value = reason
    canResumeSession.value = reason === 'timeout' || reason === 'disconnected'
    finalizeSessionLogRecord(reason)
    recordDiagnostic(reason === 'disconnected' ? 'warn' : 'info', 'session.ended', `Kết thúc phiên (${reason || 'manual'})`)

    if (!voiceError.value && reason !== 'timeout') {
      statusMessage.value = 'Đã kết thúc cuộc gọi. Thông tin chuyến đi được lưu giữ.'
    }
  }

  /**
   * Dừng cuộc gọi theo thao tác chủ động của người dùng (không bật nút Tiếp tục phiên)
   */
  const stopSession = () => {
    endSession(null)
  }

  /**
   * Dừng hoàn toàn Microphone & AudioContext khi đóng Modal
   */
  const releaseMicrophone = () => {
    stopSession()
    stopVisualizerLoop()

    if (localStream) {
      localStream.getTracks().forEach((t) => {
        try { t.stop() } catch { /* noop */ }
      })
      localStream = null
    }

    if (audioContext && audioContext.state !== 'closed') {
      try { audioContext.close() } catch { /* noop */ }
      audioContext = null
    }

    localAnalyser = null
    localSource = null
    remoteAnalyser = null
    remoteSource = null
    ttsAnalyser = null
    ttsMediaSource = null
  }

  /**
   * Bật / Tắt Mic (Mute)
   */
  const toggleMute = () => {
    if (!localStream) return
    isMuted.value = !isMuted.value
    localStream.getAudioTracks().forEach((track) => {
      track.enabled = !isMuted.value
    })
    statusMessage.value = isMuted.value ? 'Đã tắt tiếng micro 🔇' : 'Đã bật lại micro 🎙️'
  }

  /**
   * Gửi thông tin người dùng vừa tự sửa tay + danh sách missingFields mới sang OpenAI Live
   * theo chuẩn response.item.create
   */
  const sendManualUpdate = (changes: Record<string, string>, missingFields?: string[]) => {
    if (!isConnected.value || !dc || dc.readyState !== 'open') return

    const parts = [
      `[Cập nhật biểu mẫu từ khách]: Khách vừa tự sửa trên màn hình: ${JSON.stringify(changes)}.`,
      'Hãy dùng giá trị mới nhất này và không hỏi lại các trường khách đã nhập.'
    ]

    if (missingFields !== undefined) {
      parts.push(
        missingFields.length > 0
          ? `Các trường còn thiếu theo thứ tự ưu tiên hiện tại: ${missingFields.join(', ')}.`
          : 'Biểu mẫu hiện đã đủ các trường chính.'
      )
    }

    sendDataChannelEvent({
      type: 'response.item.create',
      event_id: 'manual_' + Date.now(),
      item: {
        type: 'message',
        role: 'user',
        content: [
          {
            type: 'input_text',
            text: parts.join(' ')
          }
        ]
      }
    })
  }

  onMounted(() => {
    checkPermission()
  })

  onUnmounted(() => {
    releaseMicrophone()
  })

  return {
    // Quyền Micro
    permissionStatus,
    permissionError,
    isPermissionRequested,
    checkPermission,
    requestPermissions,
    releaseMicrophone,

    // Trạng thái kết nối
    mode,
    isConnected,
    isConnecting,
    isStopping,
    isMuted,
    audioPlaybackBlocked,
    statusMessage,
    voiceError,
    voiceErrorKind,
    canResumeSession,
    sessionEndedReason,
    clearVoiceError,
    resumeAudioPlayback,

    // Dữ liệu lời nói, Visualizer & Handoff
    transcriptMessages,
    userTranscript,
    assistantTranscript,
    remainingSeconds,
    sessionDurationSeconds,
    audioLevel,
    waveformData,
    speakerMode,
    isTtsPlaying,
    cskhHandoffEvent,
    activeToolName,
    diagnosticEvents,
    draftId,
    activeSessionId,
    callSessions,

    // Hành động
    startSession,
    resumeSession,
    stopSession,
    clearTranscript,
    clearDiagnosticEvents,
    resetDraftLog,
    toggleMute,
    sendManualUpdate,
    speakTrip,
    onSpeechDelta,
    setToolHandler,
    setResumeContextProvider
  }
}
