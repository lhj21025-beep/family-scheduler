import { createHash } from 'node:crypto'
import { getFirestore } from 'firebase-admin/firestore'
import { getMessaging } from 'firebase-admin/messaging'
import { onSchedule } from 'firebase-functions/v2/scheduler'
import { logger } from 'firebase-functions'
import { missingSubjects, uniqueDevices, reminderDate, reminderMessage, type PushDevice, type QuizDay } from './quiz-reminders.js'

export const sendDailyQuizReminders = onSchedule({
  schedule: '0 20 * * *', timeZone: 'Asia/Seoul', region: 'asia-northeast3',
  maxInstances: 1, concurrency: 1, memory: '256MiB', timeoutSeconds: 120,
  retryCount: 3, minBackoffSeconds: 120, maxBackoffSeconds: 300, maxRetrySeconds: 1800,
}, async event => {
  const now = new Date()
  const date = reminderDate(event.scheduleTime, now)
  if (!date) return
  const db = getFirestore()
  const familyRef = db.collection('familyData').doc('family-main')
  const dayRef = db.collection('scheduleDays').doc(date)
  const family = await familyRef.get()
  const devices = uniqueDevices(Object.values(family.data()?.pushTokens ?? {}) as PushDevice[])
  // Per-device delivery records are server-only (no client rule grants access).
  // Re-read answers and device ownership inside each claim to avoid stale recipients.
  const outcomes = await Promise.allSettled(devices.map(async device => {
    const hash = createHash('sha256').update(device.token).digest('hex')
    const deliveryRef = db.collection('quizReminderDeliveries').doc(`${date}_${device.memberId}_${hash}`)
    const missing = await db.runTransaction(async tx => {
      const [delivery, day, liveFamily] = await Promise.all([tx.get(deliveryRef), tx.get(dayRef), tx.get(familyRef)])
      const state = delivery.data()
      if (state?.status === 'sent' || state?.status === 'invalid' || (state?.leaseUntil ?? 0) > Date.now()) return []
      const owner = uniqueDevices(Object.values(liveFamily.data()?.pushTokens ?? {}) as PushDevice[])
        .find(d => d.token === device.token)
      if (owner?.memberId !== device.memberId) return []
      const subjects = missingSubjects(day.data() as QuizDay | undefined, device.memberId)
      if (!subjects.length) return []
      tx.set(deliveryRef, { date, memberId: device.memberId, status: 'sending', leaseUntil: Date.now() + 120000 })
      return subjects
    })
    if (!missing.length) return 'skipped'
    try {
      await getMessaging().send(reminderMessage(device, date, missing))
      await deliveryRef.update({ status: 'sent', sentAt: new Date().toISOString(), leaseUntil: 0 })
      return 'sent'
    } catch (error) {
      const code = (error as { code?: string }).code ?? 'unknown'
      const invalid = ['messaging/registration-token-not-registered', 'messaging/invalid-registration-token'].includes(code)
      await deliveryRef.update({ status: invalid ? 'invalid' : 'failed', errorCode: code, leaseUntil: 0 })
      if (!invalid) throw error
      return 'invalid'
    }
  }))
  const failed = outcomes.filter(r => r.status === 'rejected').length
  logger.info('Daily quiz reminders processed', { date, devices: devices.length, failed,
    sent: outcomes.filter(r => r.status === 'fulfilled' && r.value === 'sent').length })
  if (failed) throw new Error(`${failed} quiz reminder deliveries failed; retry pending devices only`)
})
