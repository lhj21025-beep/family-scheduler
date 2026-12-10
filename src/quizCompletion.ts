import type { QuizMember, QuizSubject } from './quizReminder';
export const QUIZ_START = '2026-10-22';
export const subjects = [{ id: 'spelling', label: '맞춤법' }, { id: 'english', label: '영어' }] as const;
export const family = [{ id: 'me', label: '아빠' }, { id: 'wife', label: '엄마' }, { id: 'son', label: '강천' }] as const;
export type CompletionDay = Partial<Record<`${QuizSubject}Quiz`, { submissions?: Partial<Record<QuizMember, { score?: number; submittedAt?: string }>> }>>;
export function completionStatus(day: string, data: CompletionDay | undefined, member: QuizMember, subject: QuizSubject) {
  const eligible = day >= (subject === 'english' ? '2026-11-17' : QUIZ_START);
  const quiz = data?.[`${subject}Quiz`];
  const submission = quiz?.submissions?.[member];
  const done = eligible && !!submission && typeof submission === 'object';
  const score = done && Number.isInteger(submission.score) && submission.score! >= 0 && submission.score! <= 3 ? submission.score : undefined;
  return { eligible, done, score, submittedAt: done ? submission.submittedAt : undefined,
    state: !eligible ? 'unavailable' : done ? 'done' : quiz ? 'pending' : 'not_ready',
    label: !eligible ? '도입 전' : done ? '완료' : '미완료' };
}
export function monthDates(month: string, today: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) return [];
  const date = new Date(`${month}-01T12:00:00Z`), days: string[] = [];
  for (let i = 0; i < 31 && Number.isFinite(date.getTime()); i++, date.setUTCDate(date.getUTCDate() + 1)) {
    const day = date.toISOString().slice(0, 10);
    if (!day.startsWith(month)) break;
    if (day >= QUIZ_START && day <= today) days.push(day);
  }
  return days.reverse();
}
export function submittedTime(value?: string) {
  if (!value) return '제출 시간 기록 없음';
  const date = new Date(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) ? value : `${value}+09:00`);
  if (!Number.isFinite(date.getTime())) return '제출 시간 기록 없음';
  return new Date(date.getTime() + 9 * 3600000).toISOString().slice(0, 16).replace('T', ' ') + ' 제출';
}
