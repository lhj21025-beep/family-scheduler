import { randomUUID } from 'node:crypto'
import { getFirestore } from 'firebase-admin/firestore'
import { getMessaging } from 'firebase-admin/messaging'
import { onCall, HttpsError } from 'firebase-functions/v2/https'
import { APP_URL, MEMBER_IDS, uniqueDevices, type MemberId, type Subject, type PushDevice, type QuizDay } from './quiz-reminders.js'

const senders: Record<string, string> = {
  'dad@family-scheduler.app': '아빠', 'mom@family-scheduler.app': '엄마', 'son@family-scheduler.app': '강천',
}
export function validQuizDate(date: unknown, subject: unknown, today: string): date is string {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !['spelling', 'english'].includes(String(subject))) return false
  const parsed = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date &&
    date >= (subject === 'english' ? '2026-11-17' : '2026-10-22') && date <= today
}
export function nudgeMessage(device: PushDevice, quizDate: string, subject: Subject, sender: string, sentDate: string, id: string) {
  const name = subject === 'spelling' ? '맞춤법' : '영어'
  const tag = `quiz-nudge-${id}`
  return {
    token: device.token,
    data: {
      type: 'quiz_completion_nudge', memberId: device.memberId, quizDate, subject, sentDate,
      title: `📝 ${sender}님이 퀴즈 완료를 응원해요`,
      body: `${quizDate} ${name} 3문제가 남아 있어요. 눌러서 바로 풀어보세요.`,
      tag, link: `${APP_URL}?openQuiz=1&member=${device.memberId}&quizDate=${quizDate}&subject=${subject}`,
    },
    android: { priority: 'high' as const, ttl: 2 * 3600000, collapseKey: tag },
    webpush: { headers: { TTL: '7200', Urgency: 'high' } },
  }
}

export const sendQuizCompletionNudge = onCall({ region: 'asia-northeast3', maxInstances: 2, timeoutSeconds: 60, memory: '256MiB' }, async request => {
  if (!request.auth) throw new HttpsError('unauthenticated', '로그인이 필요합니다.')
  const sender = senders[String(request.auth.token.email ?? '').toLowerCase()]
  if (!sender) throw new HttpsError('permission-denied', '가족 계정만 알림을 보낼 수 있습니다.')
  const { memberId, quizDate, subject } = request.data ?? {}
  const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)
  if (!MEMBER_IDS.includes(memberId) || !validQuizDate(quizDate, subject, today))
    throw new HttpsError('invalid-argument', '대상과 퀴즈 날짜·과목을 확인해주세요.')
  const db = getFirestore()
  const dayRef = db.collection('scheduleDays').doc(quizDate)
  const familyRef = db.collection('familyData').doc('family-main')
  // Server-only: all senders, dates and subjects share one recipient cooldown.
  const stateRef = db.collection('quizNudgeState').doc(memberId)
  const id = randomUUID()
  const claim = await db.runTransaction(async tx => {
    const [day, family, state] = await Promise.all([tx.get(dayRef), tx.get(familyRef), tx.get(stateRef)])
    if ((day.data() as QuizDay | undefined)?.[`${subject as Subject}Quiz`]?.submissions?.[memberId as MemberId])
      return { status: 'already_completed', devices: [] as PushDevice[] }
    const remaining = Number(state.data()?.nextAllowedAt ?? 0) - Date.now()
    if (remaining > 0) throw new HttpsError('resource-exhausted', `이 가족에게는 ${Math.ceil(remaining / 60000)}분 후 다시 보낼 수 있어요.`)
    const devices = uniqueDevices(Object.values(family.data()?.pushTokens ?? {}) as PushDevice[]).filter(d => d.memberId === memberId)
    if (!devices.length) return { status: 'no_device', devices }
    tx.set(stateRef, { id, nextAllowedAt: Date.now() + 5 * 60000, quizDate, subject, senderUid: request.auth!.uid })
    return { status: 'claimed', devices }
  })
  if (claim.status !== 'claimed') return { status: claim.status }
  const outcomes = await Promise.allSettled(claim.devices.map(async device => {
    // A completed quiz or switched device account must not receive a stale nudge.
    const [day, family] = await Promise.all([dayRef.get(), familyRef.get()])
    if ((day.data() as QuizDay | undefined)?.[`${subject as Subject}Quiz`]?.submissions?.[memberId as MemberId]) return 'completed'
    const owner = uniqueDevices(Object.values(family.data()?.pushTokens ?? {}) as PushDevice[]).find(d => d.token === device.token)
    if (owner?.memberId !== memberId) return 'changed'
    await getMessaging().send(nudgeMessage(device, quizDate, subject, sender, today, id))
    return 'sent'
  }))
  if (outcomes.some(r => r.status === 'fulfilled' && r.value === 'sent')) return { status: 'sent' }
  // Keep cooldown on uncertain delivery failure; retrying immediately may duplicate a push.
  if (outcomes.every(r => r.status === 'fulfilled' && r.value === 'completed')) return { status: 'already_completed' }
  throw new HttpsError('unavailable', '알림 전송을 확인하지 못했어요. 상대방의 알림 설정을 확인하고 5분 후 다시 시도해주세요.')
})
