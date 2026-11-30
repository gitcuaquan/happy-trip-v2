export default defineEventHandler((event) => {
  const config = useRuntimeConfig(event)
  const apiKey = (config.openaiApiKey || process.env.NUXT_OPENAI_API_KEY || '').trim()
  const hasOpenAIKey = !!apiKey && apiKey.length > 5

  if (!hasOpenAIKey) {
    return {
      live: false,
      hasOpenAIKey: false,
      mode: 'error',
      message: 'Hệ thống AI Voice chưa được cấu hình OpenAI API Key.'
    }
  }

  return {
    live: true,
    hasOpenAIKey: true,
    mode: 'live',
    model: 'gpt-live-1 / gpt-4.1-mini',
    message: 'Đang chạy chế độ OpenAI Live WebRTC'
  }
})
