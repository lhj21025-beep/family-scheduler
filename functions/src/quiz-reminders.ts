export type MemberId = 'me' | 'wife' | 'son'
export type Subject = 'spelling' | 'english'
export type QuizDay = Partial<Record<`${Subject}Quiz`, { submissions?: Partial<Record<MemberId, unknown>> }>>
export type PushDevice = { token: string; memberId: MemberId; platform?: string; updatedAt?: string }
export const APP_URL = 'https://lhj21025-beep.github.io/family-scheduler/'
export const MEMBER_IDS: MemberId[] = ['me', 'wife', 'son']

export function missingSubjects(day: QuizDay | undefined, member: MemberId): Subject[] {
  // A submitted zero-point quiz is completed too; scores never decide reminders.
  return (['spelling', 'english'] as Subject[]).filter(s => !day?.[`${s}Quiz`]?.submissions?.[member])
}

export function uniqueDevices(devices: PushDevice[]): PushDevice[] {
  const unique = new Map<string, PushDevice>()
  for (const d of [...devices].filter(d => d?.token && MEMBER_IDS.includes(d.memberId))
    .sort((a, b) => (a.updatedAt ?? '').localeCompare(b.updatedAt ?? ''))) unique.set(d.token, d)
  return [...unique.values()]
}

export function reminderDate(scheduleTime: string, now: Date): string | null {
  const scheduled = new Date(scheduleTime)
  const kst = new Date(scheduled.getTime() + 9 * 3600000)
  if (!Number.isFinite(kst.getTime()) || kst.getUTCHours() !== 20 || kst.getUTCMinutes() !== 0) return null
  const elapsed = now.getTime() - scheduled.getTime()
  // Don't send a stale reminder after a long outage or a next-day retry.
  return elapsed >= 0 && elapsed < 2 * 3600000 ? kst.toISOString().slice(0, 10) : null
}

export function reminderMessage(device: PushDevice, date: string, missing: Subject[]) {
  const names = missing.map(s => s === 'spelling' ? '맞춤법' : '영어').join('·')
  const title = `📝 오늘 ${names} 퀴즈가 남아 있어요`
  const body = `${names} ${missing.length === 2 ? '각 ' : ''}3문제를 아직 제출하지 않았어요. 눌러서 바로 풀어보세요.`
  const tag = `daily-quiz-${date}-${device.memberId}`
  const link = `${APP_URL}?openQuiz=1&member=${device.memberId}`
  return {
    token: device.token,
    // Data-only: native/web clients check the signed-in recipient before display.
    data: { type: 'daily_quiz_reminder', title, body, date, memberId: device.memberId, subject: missing[0], link, tag },
    android: { priority: 'high' as const, ttl: 2 * 3600000, collapseKey: tag },
    webpush: { headers: { TTL: '7200', Urgency: 'high' } },
  }
}
