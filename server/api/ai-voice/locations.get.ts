import { listLocationsFromCatalog } from '../../utils/location-matcher'

/**
 * GET /api/ai-voice/locations?city=...&query=...
 * - Không truyền city: trả danh sách Tỉnh/Thành phố ({ cities, total }).
 * - Có truyền city: đối chiếu Tỉnh/Thành chuẩn và trả danh sách Phường/Xã ({ matched, city?, wards, total }).
 */
export default defineEventHandler(async (event) => {
  const q = getQuery(event)
  const city = typeof q.city === 'string' ? q.city.trim() : ''
  const query = typeof q.query === 'string' ? q.query.trim() : ''

  try {
    return await listLocationsFromCatalog({
      city: city || undefined,
      query: query || undefined
    })
  } catch (err: unknown) {
    const errObj = err as { statusCode?: number, statusMessage?: string, message?: string }
    const message = errObj?.statusMessage || errObj?.message || 'Không thể tải danh sách địa điểm từ hệ thống đối tác.'
    console.error('[LocationsAPI] Error:', message)
    throw createError({
      statusCode: errObj?.statusCode || 502,
      statusMessage: message
    })
  }
})
