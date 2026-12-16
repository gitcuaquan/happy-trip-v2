export interface AiVoiceStatusResponse {
  live: boolean
  hasOpenAIKey: boolean
  mode: 'live' | 'demo' | string
  model?: string
  message?: string
}

export interface AiVoiceCatalogService {
  id: string
  name: string
  type?: string
  seats?: number
  price?: number
  description?: string
  [key: string]: unknown
}

export interface AiVoiceCatalogLocation {
  code?: string
  name: string
  districts?: Array<{
    code?: string
    name: string
    wards?: Array<{
      code?: string
      name: string
    }>
  }>
  [key: string]: unknown
}

export interface AiVoiceCatalogResponse {
  services: AiVoiceCatalogService[]
  locations?: AiVoiceCatalogLocation[]
  cities?: unknown[]
  [key: string]: unknown
}

export interface AiVoiceListLocationsPayload {
  city?: string
  query?: string
  [key: string]: unknown
}

export interface AiVoiceListLocationsResponse {
  cities?: Array<string | { name?: string, code?: string, [key: string]: unknown }>
  wards?: Array<string | { name?: string, code?: string, [key: string]: unknown }>
  city?: string
  total?: number
  message?: string
  [key: string]: unknown
}

export interface AiVoiceResolveLocationPayload {
  query?: string
  text?: string
  area?: string
  ward?: string
  city?: string
  district?: string
  role?: 'pickup' | 'dropoff' | string
  [key: string]: unknown
}

export interface AiVoiceResolveLocationResponse {
  found?: boolean
  supported?: boolean
  area?: string
  city?: string
  ward?: string
  detail?: string
  candidates?: Array<{
    area?: string
    city?: string
    ward?: string
    label?: string
    [key: string]: unknown
  }>
  message?: string
  [key: string]: unknown
}

export interface AiVoiceCalculatePayload {
  pickupArea: string
  pickupWard?: string
  pickupDetail?: string
  dropoffArea: string
  dropoffWard?: string
  dropoffDetail?: string
  date?: string
  time?: string
  car?: string
  service_id?: string
  [key: string]: unknown
}

export interface AiVoiceCalculateResponse {
  supported?: boolean
  distance?: number
  duration?: number
  price?: number
  original_price?: number
  discount_price?: number
  service_id?: string
  service_name?: string
  car_type?: string
  routes?: unknown[]
  previews?: Array<{
    id_service: string
    name_service?: string
    price: number
    distance?: number
    [key: string]: unknown
  }>
  message?: string
  error?: string
  [key: string]: unknown
}

export interface BookingFormFields {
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
  customer_name?: string
  customer_phone?: string
  [key: string]: string | undefined
}

export interface AiVoiceExtractPayload {
  transcript: string
  draft?: Partial<BookingFormFields>
}

export interface AiVoiceExtractResponse {
  fields: BookingFormFields
  verified?: boolean
  demo?: boolean
  fallback?: boolean
  [key: string]: unknown
}

export interface AiVoiceCreateOrderPayload {
  customer_name: string
  customer_phone: string
  pickupArea: string
  pickupWard?: string
  pickupDetail?: string
  dropoffArea: string
  dropoffWard?: string
  dropoffDetail?: string
  date?: string
  time?: string
  car?: string
  passengers?: string
  notes?: string
  price?: number
  distance?: number
  service_id?: string
  partner_code?: string
  [key: string]: unknown
}

export interface AiVoiceCreateOrderResponse {
  success: boolean
  order_id?: string
  short_id?: string
  message?: string
  order?: unknown
  [key: string]: unknown
}

export interface AiVoiceSessionResponse {
  sdp?: string
  sessionId?: string
  demo?: boolean
  error?: string
  message?: string
}

export class AiVoiceService {
  private baseUrl = '/api/ai-voice'

  /**
   * Lấy trạng thái hoạt động của server AI Voice.
   * Ném lỗi khi không gọi được API để caller xử lý lỗi kết nối.
   */
  async getStatus(): Promise<AiVoiceStatusResponse> {
    return await $fetch<AiVoiceStatusResponse>(`${this.baseUrl}/status`, {
      method: 'GET'
    })
  }

  /**
   * Lấy danh mục dịch vụ xe và tỉnh/phường thật từ server (không trả dữ liệu giả khi lỗi).
   */
  async getCatalog(): Promise<AiVoiceCatalogResponse> {
    return await $fetch<AiVoiceCatalogResponse>(`${this.baseUrl}/catalog`, {
      method: 'GET'
    })
  }

  /**
   * Lấy danh sách tỉnh/thành phố hoặc phường/xã hợp lệ từ hệ thống Happy Trip
   */
  async listLocations(params?: AiVoiceListLocationsPayload): Promise<AiVoiceListLocationsResponse> {
    const query: Record<string, string> = {}
    if (typeof params?.city === 'string' && params.city.trim()) {
      query.city = params.city.trim()
    }
    if (typeof params?.query === 'string' && params.query.trim()) {
      query.query = params.query.trim()
    }

    return await $fetch<AiVoiceListLocationsResponse>(`${this.baseUrl}/locations`, {
      method: 'GET',
      query
    })
  }

  /**
   * Chuẩn hoá và kiểm tra địa điểm đón/trả trên hệ thống Happy Trip
   */
  async resolveLocation(payload: AiVoiceResolveLocationPayload): Promise<AiVoiceResolveLocationResponse> {
    return await $fetch<AiVoiceResolveLocationResponse>(`${this.baseUrl}/resolve-location`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    })
  }

  /**
   * Tính cước và khoảng cách lộ trình thật từ server
   */
  async calculate(payload: AiVoiceCalculatePayload): Promise<AiVoiceCalculateResponse> {
    return await $fetch<AiVoiceCalculateResponse>(`${this.baseUrl}/calculate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    })
  }

  /**
   * Tạo đơn đặt xe mới qua AI Voice
   */
  async createOrder(payload: AiVoiceCreateOrderPayload): Promise<AiVoiceCreateOrderResponse> {
    return await $fetch<AiVoiceCreateOrderResponse>(`${this.baseUrl}/create-order`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: {
        ...payload,
        partner_code: payload.partner_code || 'ai_cs'
      }
    })
  }

  /**
   * Trích xuất nội dung transcript thành cấu trúc dữ liệu booking form
   */
  async extract(payload: AiVoiceExtractPayload): Promise<AiVoiceExtractResponse> {
    return await $fetch<AiVoiceExtractResponse>(`${this.baseUrl}/extract`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload
    })
  }

  /**
   * Tổng hợp giọng nữ tiếng Việt thành MP3 từ server
   */
  async synthesize(text: string, voice?: string): Promise<Blob | null> {
    const clean = (text || '').trim()
    if (!clean) return null

    try {
      const blob = await $fetch<Blob>(`${this.baseUrl}/tts`, {
        method: 'POST',
        body: voice ? { text: clean, voice } : { text: clean },
        responseType: 'blob',
        timeout: 20000,
        retry: 0
      })

      return blob instanceof Blob && blob.size > 0 ? blob : null
    } catch (error) {
      console.warn('[AiVoiceService] synthesize error:', error)
      return null
    }
  }

  /**
   * Khởi tạo WebRTC session với OpenAI Live (gửi SDP offer, nhận SDP answer).
   * Ném lỗi kèm statusCode + statusMessage khi server/OpenAI từ chối để UI báo rõ.
   */
  async createSession(sdpOffer: string): Promise<AiVoiceSessionResponse> {
    const response = await fetch(`${this.baseUrl}/session`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/sdp',
        'Accept': 'application/sdp, application/json, text/plain'
      },
      body: sdpOffer
    })

    const contentType = response.headers.get('content-type') || ''
    const isJson = contentType.includes('application/json')

    if (!response.ok) {
      let statusMessage = ''
      if (isJson) {
        try {
          const data = await response.json()
          statusMessage = String(data?.statusMessage || data?.message || '')
        } catch {
          statusMessage = ''
        }
      } else {
        statusMessage = (await response.text().catch(() => '')).slice(0, 200)
      }

      throw Object.assign(
        new Error(statusMessage || `Không thể tạo phiên OpenAI Live (HTTP ${response.status}).`),
        { statusCode: response.status, statusMessage }
      )
    }

    if (isJson) {
      return await response.json() as AiVoiceSessionResponse
    }

    const answerSdp = await response.text()
    return { sdp: answerSdp, demo: false }
  }
}

export const aiVoiceService = new AiVoiceService()
