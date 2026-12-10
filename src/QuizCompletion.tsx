import { useEffect, useRef, useState } from 'react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { getFunctions, httpsCallable } from 'firebase/functions';
import { db, firebaseApp } from './firebase';
import { kstDay, shiftedDay } from './spellingQuiz';
import type { QuizMember, QuizSubject } from './quizReminder';
import { completionStatus, family, monthDates, QUIZ_START, subjects, submittedTime, type CompletionDay } from './quizCompletionModel';
import './quizCompletion.css';

type Target = { memberId: QuizMember; quizDate: string; subject: QuizSubject; name: string; label: string };
export default function QuizCompletion({ member }: { member: QuizMember }) {
  const today = kstDay();
  const [date, setDate] = useState(today);
  const month = date.slice(0, 7);
  const [snapshot, setSnapshot] = useState<{ month: string; days: Record<string, CompletionDay> } | null>(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [target, setTarget] = useState<Target | null>(null);
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const top = useRef<HTMLElement>(null);
  const busy = useRef(false);
  const cancel = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const nextMonth = (value: string, offset: number) => {
    const d = new Date(`${value}-01T12:00:00Z`); d.setUTCMonth(d.getUTCMonth() + offset); return d.toISOString().slice(0, 7);
  };
  useEffect(() => {
    let active = true; setSnapshot(null); setError('');
    const stop = onSnapshot(query(collection(db, 'scheduleDays'), where('date', '>=', month + '-01'), where('date', '<', nextMonth(month, 1) + '-01')),
      { includeMetadataChanges: true }, snap => {
        if (!active) return;
        // Don't label cached/absent documents as unfinished before server verification.
        if (snap.metadata.fromCache) { setSnapshot(null); return; }
        setError(''); setSnapshot({ month, days: Object.fromEntries(snap.docs.map(d => [d.id, d.data() as CompletionDay])) });
      }, () => { if (active) { setSnapshot(null); setError('완료 현황을 불러오지 못했어요. 인터넷 연결을 확인해주세요.'); } });
    return () => { active = false; stop(); };
  }, [month, retry]);
  useEffect(() => { if (target) cancel.current?.focus(); else opener.current?.focus(); }, [target]);
  const ready = snapshot?.month === month;
  const states = (day: string, id: QuizMember) => subjects.map(s => completionStatus(day, snapshot?.days[day], id, s.id));
  const all = family.flatMap(p => states(date, p.id));
  const donePeople = family.filter(p => { const s = states(date, p.id).filter(s => s.eligible); return s.length && s.every(s => s.done); }).length;
  function select(value: string, scroll = false) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < QUIZ_START || value > today) return;
    setDate(value); setNotice(''); if (scroll) top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }
  async function send() {
    if (!target || busy.current) return;
    busy.current = true; setSending(true); setNotice('');
    try {
      const result = await httpsCallable<Pick<Target, 'memberId' | 'quizDate' | 'subject'>, { status: string }>(getFunctions(firebaseApp, 'asia-northeast3'), 'sendQuizCompletionNudge')({
        memberId: target.memberId, quizDate: target.quizDate, subject: target.subject,
      });
      setNotice(result.data.status === 'sent' ? `${target.name}님에게 독려 알림을 보냈어요.` : result.data.status === 'already_completed'
        ? '이미 완료한 퀴즈예요. 알림을 보내지 않았어요.' : result.data.status === 'no_device'
        ? '알림을 받을 기기가 없어요. 상대방이 앱에서 로그인하고 알림을 켜야 해요.' : '전송 결과를 확인하지 못했어요.');
    } catch (e) { setNotice(e instanceof Error ? e.message : '알림을 보내지 못했어요. 인터넷 연결을 확인해주세요.'); }
    finally { busy.current = false; setSending(false); setTarget(null); }
  }
  return <section className="quiz-completion" ref={top} aria-label="가족 완료 현황">
    <div className="learning-section-head"><h3>가족 완료 현황</h3><small>맞춤법 · 영어</small></div>
    <p className="spelling-hint">가족의 오늘과 지난 학습을 함께 확인해요. 미완료 과목을 누르면 독려 알림을 보낼 수 있어요.</p>
    <div className="completion-date-controls">
      <button aria-label="이전 날짜" disabled={date <= QUIZ_START} onClick={() => select(shiftedDay(date, -1))}>‹</button>
      <input aria-label="완료 현황 날짜" type="date" min={QUIZ_START} max={today} value={date} onChange={e => select(e.target.value)} />
      <button aria-label="다음 날짜" disabled={date >= today} onClick={() => select(shiftedDay(date, 1))}>›</button>
      <button disabled={date === today} onClick={() => select(today)}>오늘</button>
    </div>
    {notice && <p className="completion-notice" role="status">{notice}</p>}
    {error ? <div className="spelling-error" role="alert">{error} <button onClick={() => setRetry(n => n + 1)}>다시 시도</button></div> : !ready ?
      <p className="learning-empty" role="status">서버에서 최신 완료 기록을 확인하고 있어요.<br />인터넷 연결이 필요합니다.</p> : <>
      <div className="learning-review-metrics"><div><small>모두 완료</small><b>{donePeople}/3명</b></div><div><small>제출 완료</small><b>{all.filter(s => s.done).length}/{all.filter(s => s.eligible).length}과목</b></div><div><small>남은 학습</small><b>{all.filter(s => s.eligible && !s.done).length}과목</b></div></div>
      <div className="completion-family-grid">{family.map(p => {
        const s = states(date, p.id);
        return <article className="dashboard-card completion-person" key={p.id}>
          <header><span className="learning-avatar">{p.label.slice(0, 1)}</span><h4>{p.label}{p.id === member && <small>나</small>}</h4><b>{s.filter(v => v.done).length}/{s.filter(v => v.eligible).length}</b></header>
          {subjects.map((subject, i) => <div key={subject.id} className={`completion-subject ${s[i].done ? 'done' : s[i].eligible ? 'pending' : 'unavailable'}`}>
            {s[i].eligible && !s[i].done ? <button disabled={sending} onClick={e => { opener.current = e.currentTarget; setTarget({ memberId: p.id, name: p.label, quizDate: date, subject: subject.id, label: subject.label }); }} aria-label={`${p.label} ${date} ${subject.label} 미완료, 독려 알림 보내기`}><b>{subject.label}</b><span>미완료 · 🔔 독려하기</span></button> :
              <div><b>{subject.label}</b><span>{s[i].done ? '✓ 완료' : s[i].label}{s[i].score !== undefined && ` · ${s[i].score}/3점`}</span></div>}
            <small>{s[i].done ? submittedTime(s[i].submittedAt) : !s[i].eligible ? '이 날짜에는 아직 시작되지 않은 과목이에요.' : s[i].state === 'not_ready' ? '아직 문제가 준비되지 않았어요.' : '아직 답안을 제출하지 않았어요.'}</small>
          </div>)}
        </article>;
      })}</div>
      <div className="completion-month-controls"><button disabled={month <= QUIZ_START.slice(0, 7)} onClick={() => select(monthDates(nextMonth(month, -1), today).at(-1) ?? QUIZ_START)}>‹ 이전 달</button><h4>{month.replace('-', '년 ')}월 기록</h4><button disabled={month >= today.slice(0, 7)} onClick={() => select(nextMonth(month, 1) + '-01')}>다음 달 ›</button></div>
      <p className="spelling-hint">날짜를 누르면 위에서 상세 현황을 볼 수 있어요. <span className="completion-legend">✓ 초록: 모두 완료 · 주황: 일부/미완료</span></p>
      <div className="completion-table-wrap"><table className="completion-table"><thead><tr><th scope="col">날짜</th>{family.map(p => <th scope="col" key={p.id}>{p.label}</th>)}</tr></thead><tbody>{monthDates(month, today).map(day => <tr key={day} className={day === date ? 'selected' : ''}>
        <th scope="row"><button onClick={() => select(day, true)} aria-label={`${day} 상세 현황`}>{day.slice(5).replace('-', '/')}<small>{['일', '월', '화', '수', '목', '금', '토'][new Date(day + 'T12:00:00Z').getUTCDay()]}</small></button></th>
        {family.map(p => { const s = states(day, p.id), done = s.filter(v => v.done).length, total = s.filter(v => v.eligible).length; return <td key={p.id}><button className={done === total && total > 0 ? 'done' : 'pending'} onClick={() => select(day, true)} aria-label={`${day} ${p.label} ${total}과목 중 ${done}과목 완료, 상세 보기`}>{done === total && total > 0 ? '✓ ' : ''}{done}/{total}<small>{done === total ? '완료' : done ? '일부 완료' : '미완료'}</small></button></td>; })}
      </tr>)}</tbody></table></div>
      <p className="spelling-hint">완료는 점수가 아닌 답안 제출 기준입니다. 제출 시각은 한국 시간이며, 밀린 퀴즈는 실제 제출한 날짜가 표시됩니다.</p>
    </>}
    {target && <div className="completion-confirm-backdrop" onKeyDown={e => {
      if (e.key === 'Escape' && !sending) setTarget(null);
      if (e.key === 'Tab') { const buttons = e.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'); if (!buttons.length) { e.preventDefault(); return; } const first = buttons[0], last = buttons[buttons.length - 1]; if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); } else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); } }
    }}><div className="completion-confirm" role="alertdialog" aria-modal="true" aria-labelledby="nudge-title" aria-describedby="nudge-message"><h3 id="nudge-title">퀴즈 완료 독려</h3><p id="nudge-message"><b>{target.name}</b>님에게 <b>{target.quizDate} {target.label}</b> 퀴즈 완료 독려 알림을 보낼까요?</p><small>같은 사람에게는 5분 간격으로 보낼 수 있어요.</small><div><button ref={cancel} disabled={sending} onClick={() => setTarget(null)}>취소</button><button disabled={sending} onClick={() => void send()}>{sending ? '전송 중…' : '알림 보내기'}</button></div></div></div>}
  </section>;
}
