const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const now = Date.parse('2026-12-10T03:00:00Z');
const devices = ['me', 'wife', 'son'].map(memberId => ({ token: memberId, memberId }));
const base = { memberId: 'son', quizDate: '2026-11-20', subject: 'english' };
function harness(day, tokenList = devices, fail = false, afterClaim) {
  const records = new Map([
    ['scheduleDays/2026-11-20', day],
    ['familyData/family-main', { pushTokens: Object.fromEntries(tokenList.map((d, i) => [i, d])) }],
  ]);
  const sent = []; let tail = Promise.resolve(), time = now;
  const ref = path => ({ path, get: async () => ({ data: () => structuredClone(records.get(path)) }) });
  const db = { collection: name => ({ doc: id => ref(name + '/' + id) }), runTransaction: callback => {
    const run = tail.then(async () => { const result = await callback({ get: r => r.get(), set: (r, value) => records.set(r.path, value) }); afterClaim?.(records); return result; });
    tail = run.catch(() => {}); return run;
  } };
  class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [time])); } static now() { return time; } }
  const output = {}, mocks = {
    'firebase-admin/firestore': { getFirestore: () => db },
    'firebase-admin/messaging': { getMessaging: () => ({ send: async m => { if (fail) throw Error('delivery uncertain'); sent.push(m); return 'message'; } }) },
    'firebase-functions/v2/https': { HttpsError, onCall: (_config, handler) => handler },
    './quiz-reminders.js': require('../lib/quiz-reminders.js'),
  };
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/quiz-nudge.js'), 'utf8'), { exports: output, require: n => mocks[n] ?? require(n), Date: FixedDate, Promise, Error });
  return { ...output, sent, records, advance: ms => { time += ms; },
    run: (data = base, email = 'dad@family-scheduler.app') => output.sendQuizCompletionNudge({ data, auth: email ? { uid: email, token: { email } } : undefined }) };
}
test('callable rejects unauthenticated, non-family and invalid requests before sending', async () => {
  const h = harness();
  await assert.rejects(h.run(base, null), { code: 'unauthenticated' });
  await assert.rejects(h.run(base, 'other@example.com'), { code: 'permission-denied' });
  for (const change of [{ memberId: 'all' }, { subject: 'bad' }, { quizDate: '2026-11-31' }, { quizDate: '2026-12-11' }, { quizDate: '2026-11-16' }, { quizDate: '../family-main' }])
    await assert.rejects(h.run({ ...base, ...change }), { code: 'invalid-argument' });
  assert.equal(h.sent.length, 0);
});
test('only recipient devices get data-only notification with exact historic quiz link', async () => {
  const h = harness(undefined, [...devices, { token: 'old', memberId: 'son', updatedAt: '2026-12-01' }, { token: 'old', memberId: 'wife', updatedAt: '2026-12-10' }, { token: 'son2', memberId: 'son' }]);
  assert.equal((await h.run()).status, 'sent');
  assert.deepEqual(h.sent.map(m => m.token).sort(), ['son', 'son2']);
  for (const m of h.sent) {
    assert.equal(m.notification, undefined); assert.equal(m.data.quizDate, '2026-11-20');
    assert.equal(m.data.sentDate, '2026-12-10'); assert.equal(m.data.subject, 'english');
    assert.match(m.data.link, /openQuiz=1&member=son&quizDate=2026-11-20&subject=english$/);
    assert.equal(m.android.ttl, 7200000); assert.match(m.data.title, /아빠/);
  }
});
test('submitted zero scores suppress nudges; another member or subject never suppresses target', async () => {
  const done = { score: 0, submittedAt: '2026-12-10T01:00:00Z' };
  const h = harness({ englishQuiz: { submissions: { son: done } } });
  assert.equal((await h.run()).status, 'already_completed'); assert.equal(h.sent.length, 0);
  assert.equal((await harness({ spellingQuiz: { submissions: { son: done } }, englishQuiz: { submissions: { me: done } } }).run()).status, 'sent');
});
test('server transaction prevents concurrent duplicates and shares recipient cooldown across senders, subjects and dates', async () => {
  const h = harness();
  const outcomes = await Promise.allSettled([h.run(), h.run()]);
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1); assert.equal(h.sent.length, 1);
  await assert.rejects(h.run({ ...base, subject: 'spelling', quizDate: '2026-12-10' }, 'mom@family-scheduler.app'), { code: 'resource-exhausted' });
  h.advance(300000); assert.equal((await h.run()).status, 'sent'); assert.equal(h.sent.length, 2);
});
test('no device is explicit; failure keeps cooldown to avoid uncertain duplicate delivery', async () => {
  const none = harness(undefined, devices.filter(d => d.memberId !== 'son'));
  assert.equal((await none.run()).status, 'no_device'); assert.equal(none.records.has('quizNudgeState/son'), false);
  const failed = harness(undefined, devices, true);
  await assert.rejects(failed.run(), { code: 'unavailable' });
  await assert.rejects(failed.run(), { code: 'resource-exhausted' });
});
test('completion and device ownership are rechecked after claiming', async () => {
  const h = harness(undefined, devices, false, records => records.set('scheduleDays/2026-11-20', { englishQuiz: { submissions: { son: { score: 0 } } } }));
  assert.equal((await h.run()).status, 'already_completed'); assert.equal(h.sent.length, 0);
  const switched = harness(undefined, devices, false, records => records.set('familyData/family-main', { pushTokens: { x: { token: 'son', memberId: 'wife' } } }));
  await assert.rejects(switched.run(), { code: 'unavailable' }); assert.equal(switched.sent.length, 0);
});
