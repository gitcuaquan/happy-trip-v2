import { resolveLocation } from '../../utils/location-matcher'

export default defineEventHandler(async (event) => {
  const body = (await readBody(event)) || {}

  const role = body.role === 'dropoff' ? 'dropoff' : 'pickup'
  let cityQuery = String(body.cityQuery ?? body.city ?? body.area ?? '').trim()
  let wardQuery = String(body.wardQuery ?? body.ward ?? body.district ?? '').trim()
  const detail = String(body.detail ?? '').trim()

  // Hỗ trợ trường hợp caller gửi gộp qua query/text
  if (!cityQuery && !wardQuery) {
    const combined = String(body.query ?? body.text ?? '').trim()
    if (combined) {
      const parts = combined.split(',').map(p => p.trim()).filter(Boolean)
      if (parts.length >= 2) {
        wardQuery = parts[0] || ''
        cityQuery = parts.slice(1).join(', ')
      } else if (/^(?:phường|phuong|xã|xa|thị trấn|thi tran|p\.|x\.)/i.test(combined)) {
        wardQuery = combined
      } else {
        cityQuery = combined
      }
    }
  }

  try {
    const result = await resolveLocation({
      role,
      cityQuery,
      wardQuery,
      detail
    })

    return {
      ...result,
      found: result.matched,
      supported: result.matched || result.needsClarification,
      city: result.resolvedCity ?? undefined,
      area: result.resolvedCity ?? undefined,
      ward: result.resolvedWard ?? undefined,
      detail: result.resolvedDetail ?? undefined,
      candidates: result.suggestions.map(s => ({
        area: s.city,
        city: s.city,
        ward: s.ward,
        label: s.ward ? `${s.ward}, ${s.city}` : s.city
      }))
    }
  } catch (err: unknown) {
    const errObj = err as { statusCode?: number, statusMessage?: string, message?: string }
    const message = errObj?.statusMessage || errObj?.message || 'Không thể tra cứu danh mục địa điểm từ hệ thống đối tác.'
    console.error('[ResolveLocationAPI] Error:', message)
    throw createError({
      statusCode: errObj?.statusCode || 502,
      statusMessage: message
    })
  }
})
