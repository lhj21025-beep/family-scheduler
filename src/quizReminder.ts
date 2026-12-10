export type QuizMember = 'me' | 'wife' | 'son';
export type QuizSubject = 'spelling' | 'english';
export type QuizTarget = { quizDate: string; subject: QuizSubject };
export function validQuizTarget(date: string | null | undefined, subject: string | null | undefined, today: string): date is string {
  if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || (subject !== 'spelling' && subject !== 'english')) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date && date <= today && date >= (subject === 'english' ? '2026-11-17' : '2026-10-22');
}
export function quizLinkTarget(search: string, today: string): QuizTarget | null {
  const p = new URLSearchParams(search), date = p.get('quizDate'), subject = p.get('subject');
  return quizLinkMember(search) && validQuizTarget(date, subject, today) ? { quizDate: date, subject: subject as QuizSubject } : null;
}
export function canDisplayQuizPush(data: Record<string, string>, member: string | null, today: string) {
  if (data.type !== 'daily_quiz_reminder' && data.type !== 'quiz_completion_nudge') return true;
  return !!member && data.memberId === member && (data.type === 'daily_quiz_reminder' ? data.date === today :
    data.sentDate === today && validQuizTarget(data.quizDate, data.subject, today));
}
type Day = Partial<Record<`${QuizSubject}Quiz`, { submissions?: Partial<Record<QuizMember, unknown>> }>>;
export function quizLinkMember(search: string): QuizMember | null {
  const params = new URLSearchParams(search);
  const member = params.get('member');
  return params.get('openQuiz') === '1' && (member === 'me' || member === 'wife' || member === 'son') ? member : null;
}
export function firstMissingSubject(day: Day | undefined, member: QuizMember): QuizSubject {
  return (['spelling', 'english'] as const).find(s => !day?.[`${s}Quiz`]?.submissions?.[member]) ?? 'spelling';
}
// A routing marker, not a credential; suppresses push after logout/account switching.
export async function syncPushMember(member: QuizMember | null) {
  if (!('caches' in window)) return;
  const cache = await caches.open('family-push-session-v1');
  const url = new URL(`${import.meta.env.BASE_URL}__push_member__`, window.location.origin);
  await cache.put(url, new Response(JSON.stringify({ member }), { headers: { 'Content-Type': 'application/json' } }));
}
