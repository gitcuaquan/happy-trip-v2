import OpenAI from 'openai'
import {
  getLiveBackendPrompt,
  getLiveBookingTools,
  getLiveSystemPrompt
} from '../../utils/trip-prompt'
import { getSupportedCityNames } from '../../utils/location-matcher'
// Tạm bỏ rate-limit theo IP để thuận tiện test
// import { createIpRateLimiter, resolveClientIp } from '../../utils/rate-limit'
//
// const checkSessionRateLimit = createIpRateLimiter({
//   windowMs: 60 * 60 * 1000, // 1 giờ
//   maxRequests: 20,
//   cooldownMs: 10 * 1000 // 10 giây
// })

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig(event)
  const apiKey = (config.openaiApiKey || process.env.NUXT_OPENAI_API_KEY || '').trim()

  // 1. Không chạy chế độ Demo: thiếu OpenAI API Key -> trả lỗi 503 rõ ràng
  if (!apiKey || apiKey.length < 5) {
    throw createError({
      statusCode: 503,
      statusMessage: 'Hệ thống AI Voice chưa được cấu hình OpenAI API Key'
    })
  }

  // 2. Đọc SDP offer từ client (hỗ trợ text/plain, application/sdp và application/json)
  let sdpOffer: string
  const contentType = getHeader(event, 'content-type') || ''

  if (contentType.includes('application/json')) {
    const body = await readBody(event)
    sdpOffer = typeof body === 'object' && body !== null ? String((body as Record<string, unknown>).sdp || '') : String(body || '')
  } else {
    sdpOffer = (await readRawBody(event, 'utf-8')) || ''
  }

  if (typeof sdpOffer !== 'string' || !sdpOffer.includes('v=0')) {
    throw createError({
      statusCode: 400,
      statusMessage: 'SDP offer không hợp lệ.'
    })
  }

  // 3. Tạm bỏ rate limiting và Cooldown theo IP để thuận tiện test
  // const clientIp = resolveClientIp(event)
  // const limitResult = checkSessionRateLimit(clientIp)
  // if (!limitResult.allowed) {
  //   if (limitResult.retryAfterSeconds) {
  //     setHeader(event, 'Retry-After', limitResult.retryAfterSeconds)
  //   }
  //   throw createError({
  //     statusCode: 429,
  //     statusMessage: 'Hệ thống đang giới hạn số lần kết nối Realtime từ địa chỉ IP của bạn. Vui lòng thử lại sau giây lát.'
  //   })
  // }

  // 4. Nạp danh sách Tỉnh/Thành phố thật từ cache catalog (lỗi tạm thời vẫn mở phiên bình thường)
  let supportedCities: string[] = []
  try {
    supportedCities = await getSupportedCityNames()
  } catch (catalogErr: unknown) {
    const msg = catalogErr instanceof Error ? catalogErr.message : String(catalogErr)
    console.warn('[SessionLiveAPI] Không nạp được danh sách tỉnh/thành khi mở phiên:', msg)
  }

  // 5. Khởi tạo WebRTC session với OpenAI Live API + Responses Delegation & 6 Tools
  try {
    const client = new OpenAI({ apiKey })

    const result = await client.live.create({
      session: {
        model: 'gpt-live-1',
        store: false,
        audio: {
          output: {
            voice: 'marin'
          }
        },
        client: {
          data_channel: {
            allowed_client_events: 'all',
            allowed_server_events: 'all'
          }
        },
        instructions: getLiveSystemPrompt({ supportedCities }),
        delegation: {
          type: 'responses',
          responses: {
            model: 'gpt-4.1-mini',
            instructions: getLiveBackendPrompt({ supportedCities }),
            tools: getLiveBookingTools()
          }
        }
      },
      transport: {
        type: 'webrtc',
        sdp: sdpOffer
      }
    })

    const answerSdp = result?.transport?.sdp
    if (!answerSdp) {
      throw createError({
        statusCode: 502,
        statusMessage: 'OpenAI Live API không trả về SDP answer.'
      })
    }

    console.info(`[SessionLiveAPI] Created session ${result.session?.id || 'unknown'} (model=gpt-live-1, voice=marin, cities=${supportedCities.length})`)

    const acceptHeader = getHeader(event, 'accept') || ''
    if (acceptHeader.includes('application/json')) {
      return {
        demo: false,
        sessionId: result.session?.id,
        sdp: answerSdp
      }
    }

    setHeader(event, 'Content-Type', 'application/sdp')
    return answerSdp
  } catch (err: unknown) {
    const errObj = err as {
      statusCode?: number
      status?: number
      statusMessage?: string
      message?: string
      code?: string
      error?: { message?: string, code?: string, type?: string, param?: string }
    }
    const detailMsg = errObj?.error?.message || errObj?.statusMessage || errObj?.message || 'Không thể tạo phiên kết nối AI Voice Live với OpenAI.'
    console.error('[SessionLiveAPI] Error connecting to OpenAI Live:', {
      status: errObj?.statusCode || errObj?.status,
      code: errObj?.error?.code || errObj?.code,
      param: errObj?.error?.param,
      message: detailMsg
    })
    const rawStatus = errObj?.statusCode || errObj?.status
    const statusCode = rawStatus && rawStatus >= 400 && rawStatus < 600 ? rawStatus : 502
    throw createError({
      statusCode,
      statusMessage: detailMsg
    })
  }
})
