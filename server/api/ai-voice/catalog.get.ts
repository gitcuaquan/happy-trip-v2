import {
  getPartnerServices,
  getPartnerCities,
  getPartnerDistricts,
  type PartnerServiceItem,
  type PartnerCity,
  type PartnerDistrict
} from '../../utils/partner-api'

interface CatalogCache {
  data: {
    services: PartnerServiceItem[]
    cities: PartnerCity[]
    locations: Array<{
      id: string
      name: string
      districts: Array<{ name: string, status?: boolean }>
    }>
  }
  timestamp: number
}

let catalogCache: CatalogCache | null = null
const CACHE_TTL_MS = 10 * 60 * 1000 // 10 phút

export default defineEventHandler(async () => {
  const now = Date.now()
  if (catalogCache && (now - catalogCache.timestamp < CACHE_TTL_MS)) {
    return catalogCache.data
  }

  try {
    const [services, cities] = await Promise.all([
      getPartnerServices(),
      getPartnerCities()
    ])

    // Lấy districts cho các tỉnh/thành phố thật từ Partner API
    const locations = await Promise.all(
      cities.map(async (city: PartnerCity) => {
        try {
          const districts = await getPartnerDistricts(city.id)
          return {
            id: city.id,
            name: city.name,
            districts: districts.map((d: PartnerDistrict) => ({ name: d.name, status: d.status }))
          }
        } catch {
          return {
            id: city.id,
            name: city.name,
            districts: []
          }
        }
      })
    )

    const result = {
      services,
      cities,
      locations
    }

    catalogCache = {
      data: result,
      timestamp: now
    }

    return result
  } catch (error: unknown) {
    const errObj = error as { message?: string }
    const message = errObj?.message || 'Không tải được danh mục dịch vụ và địa điểm từ hệ thống đối tác.'
    console.error('[CatalogAPI] Error fetching catalog:', message)
    throw createError({
      statusCode: 502,
      statusMessage: message
    })
  }
})
