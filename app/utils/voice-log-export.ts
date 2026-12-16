import {
  sanitizeVoiceLogValue,
  type VoiceDiagnosticEvent,
  type VoiceSessionRecord,
  type VoiceTimelineTurn,
  type VoiceTranscriptDeltaLog
} from '~/composables/useTripVoice'

export interface VoiceLogExportInput {
  draftId: string
  sessions: VoiceSessionRecord[]
  bookingForm?: Record<string, unknown>
  fareQuote?: Record<string, unknown> | null
  orderResult?: Record<string, unknown> | null
  diagnosticEvents?: VoiceDiagnosticEvent[]
}

function compareDeltasByTimeline(a: VoiceTranscriptDeltaLog, b: VoiceTranscriptDeltaLog): number {
  const aStart = a.start_ms ?? Number.MAX_SAFE_INTEGER
  const bStart = b.start_ms ?? Number.MAX_SAFE_INTEGER
  if (aStart !== bStart) return aStart - bStart

  const aEnd = a.end_ms ?? Number.MAX_SAFE_INTEGER
  const bEnd = b.end_ms ?? Number.MAX_SAFE_INTEGER
  if (aEnd !== bEnd) return aEnd - bEnd

  return a.seq - b.seq
}

function groupSortedDeltasIntoTimeline(sortedDeltas: VoiceTranscriptDeltaLog[]): VoiceTimelineTurn[] {
  const turns: VoiceTimelineTurn[] = []

  for (const d of sortedDeltas) {
    const prev = turns[turns.length - 1]
    const sameRoleAndItem = prev
      && prev.role === d.role
      && prev.session_id === d.session_id
      && (
        (d.item_id && prev.item_id === d.item_id)
        || (
          !d.item_id
          && !prev.item_id
          && (
            d.start_ms === null
            || prev.end_ms === null
            || Math.abs(d.start_ms - prev.end_ms) <= 1800
          )
        )
      )

    if (sameRoleAndItem && prev) {
      prev.text += d.delta
      if (d.end_ms !== null) {
        prev.end_ms = prev.end_ms === null ? d.end_ms : Math.max(prev.end_ms, d.end_ms)
      }
      if (d.start_ms !== null && prev.start_ms === null) {
        prev.start_ms = d.start_ms
      }
      continue
    }

    turns.push({
      seq: d.seq,
      draft_id: d.draft_id,
      session_id: d.session_id,
      role: d.role,
      text: d.delta,
      start_ms: d.start_ms,
      end_ms: d.end_ms,
      item_id: d.item_id,
      timestamp: d.timestamp
    })
  }

  return turns
}

export function buildVoiceLogExportPayload(input: VoiceLogExportInput) {
  const exportedAt = new Date().toISOString()

  const normalizedSessions = input.sessions.map((session, index) => {
    const sortedDeltas = [...session.transcript_deltas].sort(compareDeltasByTimeline)
    const conversationTimeline = groupSortedDeltasIntoTimeline(sortedDeltas)

    return {
      session_index: index + 1,
      session_id: session.session_id,
      openai_session_id: session.openai_session_id,
      draft_id: session.draft_id || input.draftId,
      is_resume: session.is_resume,
      started_at: session.started_at,
      ended_at: session.ended_at,
      duration_seconds: session.duration_seconds,
      ended_reason: session.ended_reason,
      prompts: sanitizeVoiceLogValue(session.prompts),
      responses: sanitizeVoiceLogValue(session.responses),
      errors: sanitizeVoiceLogValue(session.errors),
      transcript_deltas_sorted: sortedDeltas,
      conversation_timeline_sorted: conversationTimeline,
      tool_calls: sanitizeVoiceLogValue(session.tool_calls)
    }
  })

  const sortedConversationAcrossDraft = normalizedSessions.flatMap(s => s.conversation_timeline_sorted)

  return {
    exported_at: exportedAt,
    draft_id: input.draftId,
    session_count: normalizedSessions.length,
    sorted_conversation_across_draft: sortedConversationAcrossDraft,
    sessions: normalizedSessions,
    booking_form_snapshot: sanitizeVoiceLogValue(input.bookingForm || {}),
    fare_quote_snapshot: sanitizeVoiceLogValue(input.fareQuote || null),
    order_result_snapshot: sanitizeVoiceLogValue(input.orderResult || null),
    diagnostic_events: sanitizeVoiceLogValue(input.diagnosticEvents || [])
  }
}

export function formatVoiceLogExportText(input: VoiceLogExportInput): string {
  const payload = buildVoiceLogExportPayload(input)
  const lines: string[] = []

  lines.push('====================================================================')
  lines.push('HAPPY TRIP AI VOICE — LOG HỘI THOẠI & TOOL CALLS (TEST)')
  lines.push('====================================================================')
  lines.push(`Draft ID   : ${payload.draft_id}`)
  lines.push(`Exported At: ${payload.exported_at}`)
  lines.push(`Số phiên   : ${payload.session_count}`)
  lines.push('')

  for (const session of payload.sessions) {
    lines.push('--------------------------------------------------------------------')
    lines.push(`PHIÊN #${session.session_index}`)
    lines.push(`Session ID       : ${session.session_id}`)
    lines.push(`OpenAI Session ID: ${session.openai_session_id || '—'}`)
    lines.push(`Draft ID         : ${session.draft_id}`)
    lines.push(`Loại phiên       : ${session.is_resume ? 'Tiếp tục (Resume)' : 'Mới (New)'}`)
    lines.push(`Bắt đầu          : ${session.started_at}`)
    lines.push(`Kết thúc         : ${session.ended_at || 'Đang chạy / chưa kết thúc'} (${session.ended_reason || 'active/manual'})`)
    lines.push('')

    lines.push('[1. HỘI THOẠI SẮP XẾP THEO start_ms -> end_ms]')
    if (!session.conversation_timeline_sorted.length) {
      lines.push('  (Chưa ghi nhận transcript)')
    } else {
      for (const turn of session.conversation_timeline_sorted) {
        const speaker = turn.role === 'user' ? 'Khách' : 'Trip '
        const range = (turn.start_ms !== null || turn.end_ms !== null)
          ? `[${turn.start_ms ?? '?'}ms -> ${turn.end_ms ?? '?'}ms]`
          : '[--ms]'
        lines.push(`  ${range} ${speaker}: ${turn.text.trim()}`)
      }
    }
    lines.push('')

    const prompts = Array.isArray(session.prompts) ? session.prompts : []
    lines.push(`[2. PROMPT ĐẦU VÀO GỬI LÊN LIVE (${prompts.length})]`)
    if (!prompts.length) {
      lines.push('  (Không có)')
    } else {
      for (const p of prompts as Array<{ timestamp?: string, event_type?: string, payload?: unknown }>) {
        lines.push(`  - [${p.timestamp}] ${p.event_type}: ${JSON.stringify(p.payload)}`)
      }
    }
    lines.push('')

    const tools = Array.isArray(session.tool_calls) ? session.tool_calls : []
    lines.push(`[3. 6 TOOL NGHIỆP VỤ (${tools.length})]`)
    if (!tools.length) {
      lines.push('  (Chưa gọi tool nào)')
    } else {
      for (const t of tools as Array<{
        call_id?: string
        tool_name?: string
        duration_ms?: number | null
        args?: unknown
        output?: unknown
        error?: string | null
      }>) {
        lines.push(`  - Tool: ${t.tool_name} | call_id=${t.call_id} | duration=${t.duration_ms ?? '?'}ms`)
        lines.push(`    Args  : ${JSON.stringify(t.args)}`)
        lines.push(`    Output: ${JSON.stringify(t.output)}`)
        if (t.error) {
          lines.push(`    Error : ${t.error}`)
        }
      }
    }
    lines.push('')

    const responses = Array.isArray(session.responses) ? session.responses : []
    const errors = Array.isArray(session.errors) ? session.errors : []
    lines.push(`[4. PHẢN HỒI LIVE (${responses.length}) & LỖI (${errors.length})]`)
    for (const r of responses as Array<{ timestamp?: string, event_type?: string, payload?: unknown }>) {
      lines.push(`  - [${r.timestamp}] ${r.event_type}: ${JSON.stringify(r.payload)}`)
    }
    for (const er of errors as Array<{ timestamp?: string, event_type?: string, payload?: unknown }>) {
      lines.push(`  ! [ERROR][${er.timestamp}] ${er.event_type}: ${JSON.stringify(er.payload)}`)
    }
    lines.push('')
  }

  lines.push('--------------------------------------------------------------------')
  lines.push('[SNAPSHOT BIỂU MẪU ĐẶT XE HIỆN TẠI]')
  lines.push(JSON.stringify(payload.booking_form_snapshot, null, 2))
  if (payload.fare_quote_snapshot) {
    lines.push('')
    lines.push('[SNAPSHOT BÁO GIÁ]')
    lines.push(JSON.stringify(payload.fare_quote_snapshot, null, 2))
  }
  lines.push('')

  return lines.join('\n')
}

export function downloadVoiceLogFile(format: 'json' | 'txt', input: VoiceLogExportInput): boolean {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false

  const content = format === 'json'
    ? JSON.stringify(buildVoiceLogExportPayload(input), null, 2)
    : formatVoiceLogExportText(input)

  const mime = format === 'json' ? 'application/json;charset=utf-8' : 'text/plain;charset=utf-8'
  const safeDraft = (input.draftId || 'voice_draft').replace(/[^a-zA-Z0-9_-]/g, '_')
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-')
  const filename = `happytrip-voice-log-${safeDraft}-${timestamp}.${format}`

  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  setTimeout(() => URL.revokeObjectURL(url), 1000)
  return true
}
