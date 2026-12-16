export interface PartnerServiceItem {
  id: string
  name: string
  short_id?: string
  service_code?: string
  description?: string
  service_type?: number
  service_name?: string
  seats?: number
  price?: number
  includes_transport?: Array<{ type: number, type_name: string }>
  is_show?: boolean
  image_url?: string
}

export interface PartnerCity {
  id: string
  name: string
  status?: boolean
}

export interface PartnerDistrict {
  name: string
  status?: boolean
}

export interface PartnerCalculatePayload {
  departure_city: string
  departure_district?: string
  departure_dictrict?: string
  departure_address_1: string
  destination_city: string
  destination_district?: string
  destination_dictrict?: string
  destination_address_1: string
  date_of_destination?: string | Date | null
  id_service?: string
  service_id?: string
  car?: string
}

export interface PartnerCalculateResult {
  distance?: number
  duration?: number
  price: number
  price_guest: number
  price_guest_after: number
  original_price: number
  discount_price: number
  service_id: string
  service_name: string
  car_type: string
  previews: Array<Record<string, unknown>>
}

export interface PartnerCreateOrderPayload {
  departure_city: string
  departure_district?: string
  departure_dictrict?: string
  departure_address_1: string
  destination_city: string
  destination_district?: string
  destination_dictrict?: string
  destination_address_1: string
  date_of_destination: string | Date
  id_service: string
  full_name: string
  phone: string
  note?: string
  partner_code?: string
  price?: number
  price_guest?: number
  price_guest_after?: number
}

export interface PartnerCreateOrderResult {
  success: boolean
  order_id?: string
  short_id?: string
  message?: string
  data?: unknown
}

export function getPartnerConfig() {
  let baseUrl = 'https://sysdev.happytrip.vn'
  let apiKey = 'hip_lq3Ttty8BTcoFvoMov1JzjXe0OwBGGh0xvS0os'

  try {
    const config = useRuntimeConfig()
    if (config.partnerBaseUrl) baseUrl = config.partnerBaseUrl
    if (config.partnerApiKey) apiKey = config.partnerApiKey
  } catch {
    if (process.env.NUXT_PARTNER_BASE_URL) baseUrl = process.env.NUXT_PARTNER_BASE_URL
    if (process.env.NUXT_PARTNER_API_KEY) apiKey = process.env.NUXT_PARTNER_API_KEY
  }

  return {
    baseUrl: baseUrl.replace(/\/+$/, ''),
    apiKey: (apiKey || '').trim()
  }
}

/**
 * Helper gọi HTTP an toàn tương thích cả trong Nitro ($fetch) và ngoài môi trường test độc lập
 */
async function partnerFetch<T = unknown>(
  url: string,
  opts: { method?: string, headers?: Record<string, string>, body?: unknown } = {}
): Promise<T> {
  if (typeof $fetch !== 'undefined') {
    return await $fetch<T>(url, opts as Record<string, unknown>) as T
  }

  const res = await fetch(url, {
    method: opts.method || 'GET',
    headers: opts.headers,
    body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined
  })

  const text = await res.text()
  let data: unknown = text
  try {
    data = JSON.parse(text)
  } catch {
    // giữ raw text nếu không phải json
  }

  if (!res.ok) {
    const errObj = typeof data === 'object' && data !== null ? (data as { message?: string }) : null
    const error = Object.assign(
      new Error(errObj?.message || text || `Request failed with status ${res.status}`),
      { status: res.status, data }
    )
    throw error
  }

  return data as T
}

/**
 * 1. Lấy danh sách dịch vụ xe từ Integration Partner: GET /api/integration-partner/service
 */
export async function getPartnerServices(): Promise<PartnerServiceItem[]> {
  const { baseUrl, apiKey } = getPartnerConfig()

  const response = await partnerFetch<{ data?: PartnerServiceItem[], success?: boolean } | PartnerServiceItem[]>(
    `${baseUrl}/api/integration-partner/service`,
    {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json'
      }
    }
  )

  const list = Array.isArray(response) ? response : (response?.data || [])
  return list.map((item) => {
    let seats = item.seats || 5
    if (item.service_code?.includes('7') || item.name?.includes('7 chỗ')) {
      seats = 7
    }
    return {
      ...item,
      seats,
      description: item.description || (seats === 7 ? 'Tối đa 6 hành khách' : 'Tối đa 4 hành khách')
    }
  })
}

/**
 * 2. Lấy danh sách các tỉnh/thành phố thật từ Partner: GET /api/integration-partner/city
 */
export async function getPartnerCities(): Promise<PartnerCity[]> {
  const { baseUrl, apiKey } = getPartnerConfig()

  const response = await partnerFetch<{ data?: PartnerCity[], success?: boolean } | PartnerCity[]>(
    `${baseUrl}/api/integration-partner/city`,
    {
      method: 'GET',
      headers: {
        'x-api-key': apiKey,
        'Content-Type': 'application/json'
      }
    }
  )

  return Array.isArray(response) ? response : (response?.data || [])
}

/**
 * 3. Lấy danh sách các phường/xã của 1 tỉnh từ Partner: GET /api/integration-partner/city/:cityId/district
 */
export async function getPartnerDistricts(cityId: string): Promise<PartnerDistrict[]> {
  if (!cityId) return []
  const { baseUrl, apiKey } = getPartnerConfig()

  const response = await partnerFetch<{ data?: Array<PartnerDistrict | string>, districts?: Array<PartnerDistrict | string>, success?: boolean } | Array<PartnerDistrict | string>>(
    `${baseUrl}/api/integration-partner/city/${cityId}/district`,
    {
      method: 'GET',
      headers: {
        'x-api-key': apiKey
      }
    }
  )

  const list = Array.isArray(response) ? response : (response?.data || response?.districts || [])
  return list.map(item => ({
    name: typeof item === 'string' ? item : item.name,
    status: typeof item === 'object' && item !== null && 'status' in item ? item.status : true
  }))
}

/**
 * 4. Tính cước và khoảng cách thật từ Partner API (không fallback giá giả hay km giả).
 */
export async function calculatePartnerOrder(payload: PartnerCalculatePayload): Promise<PartnerCalculateResult> {
  const { baseUrl, apiKey } = getPartnerConfig()

  const depDistrict = (payload.departure_district || payload.departure_dictrict || '').trim()
  const destDistrict = (payload.destination_district || payload.destination_dictrict || '').trim()
  const serviceId = payload.id_service || payload.service_id || '66947d0917482239472b9807'

  let calculatedPrice: number | undefined
  let originalPrice: number | undefined
  let calculatedDistance: number | undefined
  let calculatedDuration: number | undefined
  let previewList: Array<Record<string, unknown>> = []
  let lastErrorMessage = ''

  // Gọi song song /api/integration-partner/calculate và /api/order/preview-v2 để giảm độ trễ cho Realtime Voice
  const [calcSettlement, previewSettlement] = await Promise.allSettled([
    partnerFetch<{
      data?: { price_guest?: number, price_guest_after?: number, distance?: number, duration?: number }
      message?: string
      success?: boolean
    }>(
      `${baseUrl}/api/integration-partner/calculate`,
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: {
          departure_city: payload.departure_city,
          departure_district: depDistrict,
          departure_address_1: payload.departure_address_1,
          destination_city: payload.destination_city,
          destination_district: destDistrict,
          destination_address_1: payload.destination_address_1,
          id_service: serviceId
        }
      }
    ),
    partnerFetch<Array<Record<string, unknown>>>(
      `${baseUrl}/api/order/preview-v2`,
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: {
          departure_city: payload.departure_city,
          departure_dictrict: depDistrict,
          departure_address_1: payload.departure_address_1,
          destination_city: payload.destination_city,
          destination_dictrict: destDistrict,
          destination_address_1: payload.destination_address_1,
          date_of_destination: payload.date_of_destination || new Date().toISOString()
        }
      }
    )
  ])

  if (calcSettlement.status === 'fulfilled') {
    const calcRes = calcSettlement.value
    const priceAfter = calcRes?.data?.price_guest_after
    const priceBefore = calcRes?.data?.price_guest
    if (typeof priceAfter === 'number' && priceAfter > 0) {
      calculatedPrice = priceAfter
      originalPrice = typeof priceBefore === 'number' && priceBefore > 0 ? priceBefore : priceAfter
    } else if (typeof priceBefore === 'number' && priceBefore > 0) {
      calculatedPrice = priceBefore
      originalPrice = priceBefore
    }

    if (typeof calcRes?.data?.distance === 'number' && calcRes.data.distance > 0) {
      calculatedDistance = calcRes.data.distance
    }
    if (typeof calcRes?.data?.duration === 'number' && calcRes.data.duration > 0) {
      calculatedDuration = calcRes.data.duration
    }
  } else {
    lastErrorMessage = calcSettlement.reason instanceof Error
      ? calcSettlement.reason.message
      : String(calcSettlement.reason)
    console.warn('[PartnerAPI] /api/integration-partner/calculate warning:', lastErrorMessage)
  }

  if (previewSettlement.status === 'fulfilled') {
    const previewRes = previewSettlement.value
    if (Array.isArray(previewRes)) {
      previewList = previewRes
      const match = previewRes.find(p => p.id_service === serviceId) || previewRes[0]
      if (match) {
        const mAfter = Number(match.price_guest_after || 0)
        const mBefore = Number(match.price_guest || 0)
        const mPrice = Number(match.price || 0)
        const chosen = mAfter || mBefore || mPrice
        if (!calculatedPrice && chosen > 0) {
          calculatedPrice = chosen
          originalPrice = mBefore || chosen
        }
        const dist = Number(match.distance || 0)
        if (!calculatedDistance && dist > 0) {
          calculatedDistance = dist
        }
        const dur = Number(match.duration || 0)
        if (!calculatedDuration && dur > 0) {
          calculatedDuration = dur
        }
      }
    }
  } else {
    const previewErr = previewSettlement.reason instanceof Error
      ? previewSettlement.reason.message
      : String(previewSettlement.reason)
    if (!lastErrorMessage) lastErrorMessage = previewErr
    console.warn('[PartnerAPI] preview-v2 warning:', previewErr)
  }

  if (!calculatedPrice || calculatedPrice <= 0) {
    throw Object.assign(
      new Error(
        lastErrorMessage
        || 'Hệ thống đối tác Happy Trip chưa có báo giá tự động cho tuyến đường hoặc địa điểm này.'
      ),
      { statusCode: 422 }
    )
  }

  const finalOriginal = originalPrice && originalPrice > 0 ? originalPrice : calculatedPrice
  const is7Seats = serviceId === '66947cea17482239472b88e8' || Boolean(payload.car?.includes('7'))

  return {
    price: calculatedPrice,
    original_price: finalOriginal,
    discount_price: calculatedPrice,
    price_guest: finalOriginal,
    price_guest_after: calculatedPrice,
    distance: calculatedDistance,
    duration: calculatedDuration ?? (calculatedDistance ? Math.round(calculatedDistance * 1.5) : undefined),
    service_id: serviceId,
    service_name: is7Seats ? 'Bao chuyến 7 chỗ (1 chiều)' : 'Bao chuyến 5 chỗ (1 chiều)',
    car_type: is7Seats ? '7 chỗ' : '5 chỗ',
    previews: previewList
  }
}

/**
 * 5. Tạo đơn đối tác: POST /api/integration-partner/request
 */
export async function createPartnerOrder(payload: PartnerCreateOrderPayload): Promise<PartnerCreateOrderResult> {
  const { baseUrl, apiKey } = getPartnerConfig()

  const depDistrict = payload.departure_district || payload.departure_dictrict || ''
  const destDistrict = payload.destination_district || payload.destination_dictrict || ''

  const bodyData = {
    departure_city: payload.departure_city,
    departure_district: depDistrict,
    departure_address_1: payload.departure_address_1,
    destination_city: payload.destination_city,
    destination_district: destDistrict,
    destination_address_1: payload.destination_address_1,
    date_of_destination: payload.date_of_destination,
    id_service: payload.id_service || '66947d0917482239472b9807',
    full_name: payload.full_name || 'Khách đặt qua AI Voice',
    phone: payload.phone,
    note: payload.note || 'Đơn hàng tạo từ trợ lý AI Voice Happy Trip',
    partner_code: payload.partner_code || 'ai_cs'
  }

  try {
    const response = await partnerFetch<{
      data?: { id?: string, short_id?: string, status?: string }
      message?: string
      success?: boolean
    }>(
      `${baseUrl}/api/integration-partner/request`,
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'Content-Type': 'application/json'
        },
        body: bodyData
      }
    )

    if (response?.success !== false) {
      return {
        success: true,
        order_id: response?.data?.id || 'AI_' + Date.now(),
        short_id: response?.data?.short_id || ('HT' + Math.floor(100000 + Math.random() * 900000)),
        message: response?.message || 'Tạo đơn hàng đối tác thành công',
        data: response?.data
      }
    }

    return {
      success: false,
      message: response?.message || 'Không thể tạo đơn hàng đối tác',
      data: response
    }
  } catch (error) {
    const errObj = error as { data?: unknown, message?: string }
    const dataObj = typeof errObj?.data === 'object' && errObj.data !== null ? (errObj.data as { message?: string }) : null
    console.error('[PartnerAPI] createPartnerOrder error:', errObj?.data || errObj?.message)
    return {
      success: false,
      message: dataObj?.message || (typeof errObj?.data === 'string' ? errObj.data : 'Không thể kết nối máy chủ tạo đơn đối tác.'),
      data: errObj?.data
    }
  }
}
