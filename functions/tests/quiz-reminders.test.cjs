const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { missingSubjects, reminderDate, uniqueDevices, reminderMessage } = require('../lib/quiz-reminders.js');
const time = '2026-12-09T11:00:00Z';
const now = new Date('2026-12-09T11:00:01Z');
const submitted = { score: 0, answers: ['a', 'b', 'c'], submittedAt: time };
const devices = ['me', 'wife', 'son'].map(memberId => ({ memberId, token: memberId, platform: 'android' }));

test('KST 20:00 including weekend and retries; reject early, stale or wrong-hour runs', () => {
  assert.equal(reminderDate(time, now), '2026-12-09');
  assert.equal(reminderDate('2026-12-12T11:00:00Z', new Date('2026-12-12T11:00:10Z')), '2026-12-12');
  assert.equal(reminderDate(time, new Date('2026-12-09T11:05:00Z')), '2026-12-09');
  for (const value of ['2026-12-09T10:59:59Z', '2026-12-09T13:00:00Z', '2026-12-10T11:00:00Z']) assert.equal(reminderDate(time, new Date(value)), null);
  assert.equal(reminderDate('bad', now), null);
  assert.equal(reminderDate('2026-12-09T10:00:00Z', now), null);
});
test('recipient and missing-subject matrix, including zero scores and absent day documents', () => {
  assert.deepEqual(missingSubjects(undefined, 'son'), ['spelling', 'english']);
  for (const member of ['me', 'wife', 'son']) {
    assert.deepEqual(missingSubjects({ spellingQuiz: { submissions: { [member]: submitted } } }, member), ['english']);
    assert.deepEqual(missingSubjects({ englishQuiz: { submissions: { [member]: submitted } } }, member), ['spelling']);
    assert.deepEqual(missingSubjects({ spellingQuiz: { submissions: { [member]: submitted } }, englishQuiz: { submissions: { [member]: submitted } } }, member), []);
  }
  const message = reminderMessage(devices[2], '2026-12-09', ['english']);
  assert.equal(message.data.memberId, 'son'); assert.equal(message.data.subject, 'english');
  assert.match(message.data.title, /영어/); assert.doesNotMatch(message.data.title, /맞춤법/);
  assert.equal(message.notification, undefined); assert.equal(message.android.priority, 'high');
  assert.match(message.data.link, /openQuiz=1&member=son$/);
});
test('same physical token belongs only to its latest registered member', () => {
  assert.deepEqual(uniqueDevices([{token:'a',memberId:'son',updatedAt:'2026-12-09'}, {token:'a',memberId:'me',updatedAt:'2026-12-08'}, {token:'',memberId:'wife'}]), [{token:'a',memberId:'son',updatedAt:'2026-12-09'}]);
});

function harness(day, tokenList = devices, failOnce = null) {
  const records = new Map([
    ['scheduleDays/2026-12-09', day],
    ['familyData/family-main', { pushTokens: Object.fromEntries(tokenList.map((d, i) => [i, d])) }],
  ]);
  const sent = [], attempts = []; let options, tail = Promise.resolve(), fail = failOnce;
  const ref = path => ({ path, get: async () => ({ data: () => structuredClone(records.get(path)) }),
    update: async value => records.set(path, { ...records.get(path), ...value }) });
  const db = { collection: name => ({ doc: id => ref(name + '/' + id) }), runTransaction: callback => {
    const run = tail.then(() => callback({ get: r => r.get(), set: (r, value) => records.set(r.path, value) }));
    tail = run.catch(() => {}); return run;
  } };
  const output = {};
  const mocks = {
    'firebase-admin/firestore': { getFirestore: () => db },
    'firebase-admin/messaging': { getMessaging: () => ({ send: async m => {
      attempts.push(m.token);
      if (m.token === fail) { fail = null; throw Object.assign(new Error('retry'), { code: 'messaging/server-unavailable' }); }
      sent.push(m); return 'message';
    } }) },
    'firebase-functions/v2/scheduler': { onSchedule: (config, handler) => { options = config; return handler; } },
    'firebase-functions': { logger: { info() {} } },
    './quiz-reminders.js': require('../lib/quiz-reminders.js'),
  };
  class FixedDate extends Date { constructor(...args) { super(...(args.length ? args : [now.getTime()])); } static now() { return now.getTime(); } }
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/daily-quiz-reminder.js'), 'utf8'), {
    exports: output, require: name => mocks[name] ?? require(name), Date: FixedDate, Promise, Error,
  });
  return { run: () => output.sendDailyQuizReminders({ scheduleTime: time }), sent, attempts, records, options };
}
test('actual scheduled handler targets only unfinished members and sends once across duplicate invocations', async () => {
  const h = harness({ spellingQuiz: { submissions: { me: submitted, son: submitted } }, englishQuiz: { submissions: { me: submitted } } });
  assert.equal(h.options.schedule, '0 20 * * *'); assert.equal(h.options.timeZone, 'Asia/Seoul');
  await Promise.all([h.run(), h.run()]);
  assert.deepEqual(h.sent.map(x => x.token).sort(), ['son', 'wife']);
  assert.equal(h.sent.find(x => x.token === 'son').data.subject, 'english');
  await h.run(); assert.equal(h.sent.length, 2);
});
test('failed device retries independently and rechecks completion before retry', async () => {
  const h = harness(undefined, devices, 'son');
  await assert.rejects(h.run());
  assert.equal(h.sent.length, 2);
  h.records.set('scheduleDays/2026-12-09', { spellingQuiz: { submissions: { son: submitted } } });
  await h.run();
  assert.equal(h.sent.length, 3); assert.equal(h.sent[2].data.subject, 'english');
  assert.deepEqual(h.attempts, ['me', 'wife', 'son', 'son']);
});
test('no push after both subjects are complete before retry', async () => {
  const h = harness(undefined, [devices[2]], 'son');
  await assert.rejects(h.run());
  h.records.set('scheduleDays/2026-12-09', { spellingQuiz: { submissions: { son: submitted } }, englishQuiz: { submissions: { son: submitted } } });
  await h.run(); assert.equal(h.sent.length, 0);
});
