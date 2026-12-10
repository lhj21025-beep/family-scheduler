import test from 'node:test';
import assert from 'node:assert/strict';
import { completionStatus, monthDates, submittedTime } from '../src/quizCompletionModel.ts';
import { canDisplayQuizPush, quizLinkTarget, validQuizTarget } from '../src/quizReminder.ts';
test('completion is per date, member and subject; zero scores count as submitted', () => {
  const data = { spellingQuiz: { submissions: { son: { score: 0, submittedAt: '2026-12-10T01:00:00Z' } } } };
  assert.equal(completionStatus('2026-12-09', data, 'son', 'spelling').done, true);
  assert.equal(completionStatus('2026-12-09', data, 'son', 'spelling').score, 0);
  assert.equal(completionStatus('2026-12-09', data, 'wife', 'spelling').done, false);
  assert.equal(completionStatus('2026-12-09', data, 'son', 'english').state, 'not_ready');
  assert.equal(completionStatus('2026-11-16', data, 'son', 'english').eligible, false);
  assert.equal(completionStatus('2026-11-17', undefined, 'son', 'english').label, '미완료');
  assert.equal(completionStatus('2026-12-10', undefined, 'son', 'spelling').done, false);
});
test('monthly history covers launch through today, including leap years and more than one year ago', () => {
  assert.equal(monthDates('2026-10', '2028-12-10').at(-1), '2026-10-22');
  assert.equal(monthDates('2026-12', '2026-12-10').length, 10);
  assert.equal(monthDates('2028-02', '2028-12-10').length, 29);
  assert.deepEqual(monthDates('2026-09', '2026-12-10'), []);
  assert.deepEqual(monthDates('2026-12', '2026-11-10'), []);
  assert.equal(submittedTime('2026-12-09T17:20:00Z'), '2026-12-10 02:20 제출');
  assert.equal(submittedTime('2026-12-10T02:20:00'), '2026-12-10 02:20 제출');
  assert.equal(submittedTime('bad'), '제출 시간 기록 없음');
});
test('historical nudge links preserve date/subject and reject invalid dates, future dates and pre-launch subjects', () => {
  assert.deepEqual(quizLinkTarget('?openQuiz=1&member=son&quizDate=2026-11-20&subject=english', '2026-12-10'), { quizDate: '2026-11-20', subject: 'english' });
  assert.equal(quizLinkTarget('?openQuiz=1&member=son', '2026-12-10'), null);
  for (const [date, subject] of [['2026-11-31', 'spelling'], ['2026-12-11', 'english'], ['2026-11-16', 'english'], ['2026-12-10', 'bad']]) assert.equal(validQuizTarget(date, subject, '2026-12-10'), false);
  const data = { type: 'quiz_completion_nudge', memberId: 'son', quizDate: '2026-11-20', subject: 'english', sentDate: '2026-12-10' };
  assert.equal(canDisplayQuizPush(data, 'son', '2026-12-10'), true);
  assert.equal(canDisplayQuizPush(data, 'me', '2026-12-10'), false);
  assert.equal(canDisplayQuizPush(data, null, '2026-12-10'), false);
  assert.equal(canDisplayQuizPush(data, 'son', '2026-12-11'), false);
});
