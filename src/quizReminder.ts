export type QuizMember = 'me' | 'wife' | 'son';
export type QuizSubject = 'spelling' | 'english';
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
