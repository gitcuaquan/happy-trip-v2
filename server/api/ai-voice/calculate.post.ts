import { calculatePartnerOrder } from '../../utils/partner-api'
import { normalizeCityName, normalizeWardName, sanitizeBookingFields } from '../../utils/address-normalizer'
import { resolveLocation } from '../../utils/location-matcher'

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) || {}

  // Chuẩn hóa và làm sạch dữ liệu đầu vào (không tự điền địa chỉ mặc định)
  const sanitized = sanitizeBookingFields({
    pickupArea: body.pickupArea || body.departure_city,
    pickupWard: body.pickupWard || body.departure_district || body.departure_dictrict,
    pickupDetail: body.pickupDetail || body.departure_address_1,
    dropoffArea: body.dropoffArea || body.destination_city,
    dropoffWard: body.dropoffWard || body.destination_district || body.destination_dictrict,
    dropoffDetail: body.dropoffDetail || body.destination_address_1,
    date: body.date,
    time: body.time,
    car: body.car
  })

  let depCity = normalizeCityName(sanitized.pickupArea)
  let depDistrict = normalizeWardName(sanitized.pickupWard)
  const depAddress = sanitized.pickupDetail || 'LH'

  let destCity = normalizeCityName(sanitized.dropoffArea)
  let destDistrict = normalizeWardName(sanitized.dropoffWard)
  const destAddress = sanitized.dropoffDetail || 'LH'

  // Luôn ưu tiên đối chiếu với catalog thật để map chuẩn tên tỉnh/phường (kể cả phường cũ sau sáp nhập)
  if (sanitized.pickupArea || sanitized.pickupWard) {
    try {
      const resolvedPickup = await resolveLocation({
        role: 'pickup',
        cityQuery: sanitized.pickupArea,
        wardQuery: sanitized.pickupWard,
        detail: depAddress
      })
      if (resolvedPickup.matched && resolvedPickup.resolvedCity && resolvedPickup.resolvedWard) {
        depCity = resolvedPickup.resolvedCity
        depDistrict = resolvedPickup.resolvedWard
      }
    } catch {
      // Giữ giá trị đã chuẩn hóa nếu tạm không tải được catalog
    }
  }

  if (sanitized.dropoffArea || sanitized.dropoffWard) {
    try {
      const resolvedDropoff = await resolveLocation({
        role: 'dropoff',
        cityQuery: sanitized.dropoffArea,
        wardQuery: sanitized.dropoffWard,
        detail: destAddress
      })
      if (resolvedDropoff.matched && resolvedDropoff.resolvedCity && resolvedDropoff.resolvedWard) {
        destCity = resolvedDropoff.resolvedCity
        destDistrict = resolvedDropoff.resolvedWard
      }
    } catch {
      // Giữ giá trị đã chuẩn hóa nếu tạm không tải được catalog
    }
  }

  if (!depCity || !depDistrict || !destCity || !destDistrict) {
    const errorMsg = 'Thiếu thông tin tỉnh/thành phố hoặc phường/xã của điểm đón và điểm đến để tính giá.'
    throw createError({
      statusCode: 400,
      statusMessage: errorMsg,
      data: {
        supported: false,
        error: errorMsg
      }
    })
  }

  if (depCity === destCity && depDistrict === destDistrict) {
    const errorMsg = 'Phường/xã điểm đón và điểm đến đang trùng nhau. Vui lòng chọn khác phường/xã để tính giá.'
    throw createError({
      statusCode: 400,
      statusMessage: errorMsg,
      data: {
        supported: false,
        error: errorMsg
      }
    })
  }

  // Xác định id_service theo loại xe
  const is7Seats = (sanitized.car && sanitized.car.includes('7')) || body.service_id === '66947cea17482239472b88e8' || body.id_service === '66947cea17482239472b88e8'
  const serviceId = is7Seats ? '66947cea17482239472b88e8' : (body.service_id || body.id_service || '66947d0917482239472b9807')

  // Xác định thời gian đón
  let dateOfDestination = new Date()
  if (sanitized.date) {
    const timeParts = sanitized.time ? sanitized.time.split(':') : ['07', '00']
    const [year, month, day] = sanitized.date.split('-').map(Number)
    const h = Number(timeParts[0] || 7) - 7
    const m = Number(timeParts[1] || 0)
    dateOfDestination = new Date(Date.UTC(year || 2026, (month || 1) - 1, day || 1, h, m))
  } else {
    dateOfDestination.setDate(dateOfDestination.getDate() + 1)
  }

  try {
    const result = await calculatePartnerOrder({
      departure_city: depCity,
      departure_district: depDistrict,
      departure_address_1: depAddress,
      destination_city: destCity,
      destination_district: destDistrict,
      destination_address_1: destAddress,
      date_of_destination: dateOfDestination.toISOString(),
      id_service: serviceId,
      car: sanitized.car
    })

    return {
      supported: true,
      distance: result.distance,
      duration: result.duration,
      price: result.price_guest_after || result.price,
      original_price: result.price_guest || result.original_price,
      discount_price: result.price_guest_after || result.price,
      service_id: result.service_id,
      service_name: result.service_name,
      car_type: result.car_type,
      previews: result.previews || []
    }
  } catch (error: unknown) {
    const errObj = error as { statusCode?: number, status?: number, statusMessage?: string, message?: string }
    const message = errObj?.statusMessage || errObj?.message || 'Hệ thống đối tác Happy Trip không tính được giá cho lộ trình này.'
    console.warn('[CalculateAPI] Partner API calculation failed:', message)
    const rawStatus = errObj?.statusCode || errObj?.status
    const statusCode = rawStatus && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 502
    throw createError({
      statusCode,
      statusMessage: message,
      data: {
        supported: false,
        error: message
      }
    })
  }
})
