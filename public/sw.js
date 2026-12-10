const CACHE = 'family-scheduler-v5'
const SESSION_CACHE = 'family-push-session-v1'
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(c => c.addAll(['./', './manifest.webmanifest'])))
  self.skipWaiting()
})
self.addEventListener('activate', event => event.waitUntil(
  caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith('family-scheduler-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()),
))
self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return
  event.respondWith(fetch(event.request).then(r => {
    const copy = r.clone(); caches.open(CACHE).then(c => c.put(event.request, copy)); return r
  }).catch(() => caches.match(event.request)))
})
self.addEventListener('push', event => {
  let raw = {}
  try { raw = event.data?.json() ?? {} } catch { return }
  event.waitUntil((async () => {
    const data = raw.data ?? {}
    if (data.type === 'daily_quiz_reminder' || data.type === 'quiz_completion_nudge') {
      const cache = await caches.open(SESSION_CACHE)
      const saved = await cache.match(new URL('./__push_member__', self.registration.scope).href)
      const session = saved ? await saved.json() : null
      const today = new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10)
      if (!session?.member || session.member !== data.memberId) return
      if (data.type === 'daily_quiz_reminder' && data.date !== today) return
      if (data.type === 'quiz_completion_nudge') {
        const parsed = new Date(data.quizDate + 'T00:00:00Z')
        if (data.sentDate !== today || !['spelling', 'english'].includes(data.subject) || !/^\d{4}-\d{2}-\d{2}$/.test(data.quizDate) ||
            !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== data.quizDate || data.quizDate > today ||
            data.quizDate < (data.subject === 'english' ? '2026-11-17' : '2026-10-22')) return
      }
    }
    const notification = raw.notification ?? raw
    const title = notification.title ?? data.title ?? '우리 가족 스케줄러'
    const body = notification.body ?? data.body ?? '새로운 가족 알림이 있습니다.'
    const icon = notification.icon ?? './favicon.svg'
    const link = data.link ?? notification.click_action ?? './'
    await self.registration.showNotification(title, { body, icon, badge: icon, tag: data.tag, data: { link } })
  })())
})
self.addEventListener('notificationclick', event => {
  event.notification.close()
  const target = new URL(event.notification.data?.link ?? './', self.registration.scope)
  const scope = new URL(self.registration.scope)
  if (target.origin !== scope.origin || !target.pathname.startsWith(scope.pathname)) return
  event.waitUntil((async () => {
    const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true })
    for (const client of windows) {
      const url = new URL(client.url)
      if (url.origin === scope.origin && url.pathname.startsWith(scope.pathname) && 'focus' in client) {
        if (target.searchParams.get('openQuiz') === '1') await client.navigate(target.href)
        return client.focus()
      }
    }
    return clients.openWindow(target.href)
  })())
})
