import type { H3Event } from 'h3'

export interface RateLimitOptions {
  windowMs: number
  maxRequests: number
  cooldownMs?: number
}

export interface RateLimitCheckResult {
  allowed: boolean
  reason?: 'cooldown' | 'quota'
  retryAfterSeconds?: number
}

/**
 * Lấy địa chỉ IP thực của client từ H3 event (ưu tiên X-Forwarded-For nếu có proxy).
 */
export function resolveClientIp(event: H3Event): string {
  const ip = getRequestIP(event, { xForwardedFor: true })
  if (ip && ip.trim()) return ip.trim()

  const xff = getHeader(event, 'x-forwarded-for')
  if (xff) {
    const first = xff.split(',')[0]?.trim()
    if (first) return first
  }

  return 'unknown'
}

/**
 * Tạo bộ giới hạn tần suất theo từng IP (tránh 1 mảng global khóa nhầm mọi user).
 */
export function createIpRateLimiter(options: RateLimitOptions) {
  const hitsByIp = new Map<string, number[]>()

  const pruneWindow = (timestamps: number[], now: number): number[] => {
    const cutoff = now - options.windowMs
    let firstValid = 0
    while (firstValid < timestamps.length && (timestamps[firstValid] ?? 0) < cutoff) {
      firstValid++
    }
    return firstValid > 0 ? timestamps.slice(firstValid) : timestamps
  }

  const cleanupStaleIps = (now: number) => {
    if (hitsByIp.size < 500) return
    for (const [key, list] of hitsByIp.entries()) {
      const fresh = pruneWindow(list, now)
      if (fresh.length === 0) {
        hitsByIp.delete(key)
      } else {
        hitsByIp.set(key, fresh)
      }
    }
  }

  return function checkIpLimit(ip: string): RateLimitCheckResult {
    const now = Date.now()
    cleanupStaleIps(now)

    const cleanIp = ip || 'unknown'
    const current = pruneWindow(hitsByIp.get(cleanIp) || [], now)

    const lastHit = current[current.length - 1]
    if (options.cooldownMs && lastHit !== undefined) {
      const elapsed = now - lastHit
      if (elapsed < options.cooldownMs) {
        hitsByIp.set(cleanIp, current)
        return {
          allowed: false,
          reason: 'cooldown',
          retryAfterSeconds: Math.max(1, Math.ceil((options.cooldownMs - elapsed) / 1000))
        }
      }
    }

    if (current.length >= options.maxRequests) {
      const oldest = current[0] ?? now
      hitsByIp.set(cleanIp, current)
      return {
        allowed: false,
        reason: 'quota',
        retryAfterSeconds: Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000))
      }
    }

    current.push(now)
    hitsByIp.set(cleanIp, current)
    return { allowed: true }
  }
}
