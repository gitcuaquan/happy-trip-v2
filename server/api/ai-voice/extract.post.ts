import OpenAI from 'openai'
import {
  BOOKING_KEYS,
  BOOKING_SCHEMA,
  getExtractSystemPrompt,
  type BookingKey
} from '../../utils/trip-prompt'
import {
  sanitizeBookingFields,
  type BookingFormFields
} from '../../utils/address-normalizer'
// Tạm bỏ rate-limit theo IP để thuận tiện test
// import { createIpRateLimiter, resolveClientIp } from '../../utils/rate-limit'
//
// const checkExtractRateLimit = createIpRateLimiter({
//   windowMs: 60 * 60 * 1000, // 1 giờ
//   maxRequests: 120
// })

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = (config.openaiApiKey || process.env.NUXT_OPENAI_API_KEY || '').trim()

  // Không fallback Heuristic Demo khi thiếu key
  if (!apiKey || apiKey.length < 5) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Hệ thống AI Voice chưa được cấu hình OpenAI API Key'
    })
  }

  const body = (await readBody(event)) || {}
  const transcript = body.transcript

  if (typeof transcript !== 'string' || transcript.trim().length < 2) {
    throw createError({
      statusCode: 400,
      statusMessage: 'Nội dung transcript không hợp lệ.'
    })
  }

  // Tạm bỏ rate limiting theo IP để thuận tiện test
  // const clientIp = resolveClientIp(event)
  // const limitResult = checkExtractRateLimit(clientIp)
  // if (!limitResult.allowed) {
  //   if (limitResult.retryAfterSeconds) {
  //     setHeader(event, 'Retry-After', limitResult.retryAfterSeconds)
  //   }
  //   throw createError({
  //     statusCode: 429,
  //     statusMessage: 'Vượt quá giới hạn gọi trích xuất biểu mẫu từ địa chỉ IP của bạn trong giờ này.'
  //   })
  // }

  const draft: Partial<BookingFormFields> = {}
  if (body.draft && typeof body.draft === 'object') {
    for (const key of BOOKING_KEYS as readonly BookingKey[]) {
      if (typeof body.draft[key] === 'string') {
        draft[key] = body.draft[key].slice(0, 250)
      }
    }
  }

  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(new Date())

  try {
    const client = new OpenAI({ apiKey })
    const instructions = getExtractSystemPrompt(today)

    const response = await client.responses.create({
      model: 'gpt-4.1-mini',
      store: false,
      instructions,
      input: JSON.stringify({ transcript, draft }),
      text: {
        format: {
          type: 'json_schema',
          name: 'booking_form',
          strict: true,
          schema: BOOKING_SCHEMA
        }
      },
      max_output_tokens: 500
    })

    const parsed = JSON.parse(response.output_text || '{}') as Record<string, unknown>

    // Gộp: chỉ ghi đè draft bằng giá trị KHÁC RỖNG để model bỏ trống không xoá dữ liệu đã có
    const merged: Partial<BookingFormFields> = { ...draft }
    for (const key of BOOKING_KEYS as readonly BookingKey[]) {
      const value = parsed?.[key]
      if (typeof value === 'string' && value.trim() !== '') {
        merged[key] = value
      }
    }

    const fields = sanitizeBookingFields(merged)

    return {
      fields,
      verified: false
    }
  } catch (err: unknown) {
    const errObj = err as { statusCode?: number, status?: number, statusMessage?: string, message?: string }
    const message = errObj?.statusMessage || errObj?.message || 'Không thể trích xuất thông tin chuyến đi từ OpenAI.'
    console.error('[ExtractAPI] OpenAI error:', message)
    const rawStatus = errObj?.statusCode || errObj?.status
    const statusCode = rawStatus && rawStatus >= 400 && rawStatus < 500 ? rawStatus : 502
    throw createError({
      statusCode,
      statusMessage: message
    })
  }
})
