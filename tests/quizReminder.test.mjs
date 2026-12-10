import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { quizLinkMember, firstMissingSubject } from '../src/quizReminder.ts';

test('deep links only route known recipients, and select unsubmitted subjects even with zero scores', () => {
  assert.equal(quizLinkMember('?openQuiz=1&member=son'), 'son');
  assert.equal(quizLinkMember('?openQuiz=1&member=unknown'), null);
  assert.equal(quizLinkMember('?member=son'), null);
  assert.equal(firstMissingSubject(undefined, 'son'), 'spelling');
  const day = { spellingQuiz: { submissions: { son: { score: 0 } } } };
  assert.equal(firstMissingSubject(day, 'son'), 'english');
  assert.equal(firstMissingSubject(day, 'wife'), 'spelling');
  day.englishQuiz = { submissions: { son: { score: 3 } } };
  assert.equal(firstMissingSubject(day, 'son'), 'spelling');
});

const scope = 'https://lhj21025-beep.github.io/family-scheduler/';
const link = scope + '?openQuiz=1&member=son';
const data = { type: 'daily_quiz_reminder', memberId: 'son', date: '2026-12-09', title: 'Quiz', body: '3 questions', link, tag: 'daily-quiz-2026-12-09-son' };
function worker(member = 'son', windows = []) {
  const handlers = {}, shown = [], opened = [];
  const context = {
    URL, Date: class extends Date { static now() { return Date.parse('2026-12-09T11:00:00Z'); } },
    self: { addEventListener: (type, handler) => { handlers[type] = handler; },
      registration: { scope, showNotification: async (...args) => shown.push(args) } },
    caches: { open: async () => ({ match: async () => ({ json: async () => ({ member }) }) }) },
    clients: { matchAll: async () => windows, openWindow: async url => opened.push(url) },
  };
  vm.runInNewContext(fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), context);
  return { shown, opened, fire: async (type, payload) => { let pending; handlers[type]({ ...payload, waitUntil: p => { pending = p; } }); await pending; } };
}
test('background push displays only today and only the currently signed-in recipient', async () => {
  const own = worker();
  await own.fire('push', { data: { json: () => ({ data }) } });
  assert.equal(own.shown.length, 1);
  assert.equal(own.shown[0][1].data.link, link);
  for (const member of ['me', null]) {
    const other = worker(member);
    await other.fire('push', { data: { json: () => ({ data }) } });
    assert.equal(other.shown.length, 0);
  }
  await own.fire('push', { data: { json: () => ({ data: { ...data, date: '2026-12-08' } }) } });
  assert.equal(own.shown.length, 1);
});
test('notification click navigates an existing scheduler tab to the quiz, never an unrelated tab', async () => {
  const navigated = [], focused = [];
  const w = worker('son', [
    { url: 'https://other.example/', focus: () => assert.fail('unrelated tab') },
    { url: scope, navigate: async url => navigated.push(url), focus: async () => focused.push(true) },
  ]);
  await w.fire('notificationclick', { notification: { close() {}, data: { link } } });
  assert.deepEqual(navigated, [link]); assert.equal(focused.length, 1); assert.equal(w.opened.length, 0);
});
test('cold-start notification opens quiz URL; unrelated links are rejected', async () => {
  const w = worker();
  await w.fire('notificationclick', { notification: { close() {}, data: { link } } });
  assert.deepEqual(w.opened, [link]);
  await w.fire('notificationclick', { notification: { close() {}, data: { link: 'https://other.example/' } } });
  assert.equal(w.opened.length, 1);
});
test('historical nudge uses delivery date for freshness and preserves the exact quiz link', async () => {
  const nudge = { type: 'quiz_completion_nudge', memberId: 'son', quizDate: '2026-11-20', subject: 'english', sentDate: '2026-12-09', link: link + '&quizDate=2026-11-20&subject=english' };
  const w = worker();
  await w.fire('push', { data: { json: () => ({ data: nudge }) } });
  assert.equal(w.shown.length, 1); assert.equal(w.shown[0][1].data.link, nudge.link);
  for (const changed of [{ sentDate: '2026-12-08' }, { memberId: 'me' }, { quizDate: '2026-11-31' }, { quizDate: '2026-11-16' }, { subject: 'bad' }]) {
    await w.fire('push', { data: { json: () => ({ data: { ...nudge, ...changed } }) } });
  }
  assert.equal(w.shown.length, 1);
  await w.fire('notificationclick', { notification: { close() {}, data: { link: nudge.link } } });
  assert.deepEqual(w.opened, [nudge.link]);
});
