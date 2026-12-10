const vm = require('node:vm');
const assert = require('node:assert/strict');
const esbuild = require('esbuild');
const root = require('node:path').resolve(__dirname, '..');

// Render-tree/controller test with isolated hooks and Firebase mocks; never sends real pushes.

(async () => {
  const fixture = { slots: [], index: 0, effects: [], listeners: [], sent: [], result: 'sent', offline: false };
  fixture.state = initial => {
    const i = fixture.index++;
    if (!(i in fixture.slots)) fixture.slots[i] = initial;
    return [fixture.slots[i], value => { fixture.slots[i] = typeof value === 'function' ? value(fixture.slots[i]) : value; }];
  };
  fixture.ref = initial => { const [value] = fixture.state({ current: initial }); return value; };
  fixture.effect = (action, deps) => {
    const i = fixture.index++, old = fixture.slots[i];
    if (!old || deps.some((d, j) => d !== old.deps[j])) {
      old?.cleanup?.(); fixture.slots[i] = { deps };
      fixture.effects.push(() => { fixture.slots[i].cleanup = action(); });
    }
  };
  const sources = {
    react: 'export const useState=globalThis.fixture.state,useEffect=globalThis.fixture.effect,useRef=globalThis.fixture.ref;',
    'react/jsx-runtime': 'export const jsx=(type,props)=>({type,props}),jsxs=jsx,Fragment="fragment";',
    'firebase/firestore': `export const collection=(...x)=>x,query=(...x)=>x,where=(...x)=>x;
      export function onSnapshot(q,options,callback,error){const l={q,callback,error,stopped:false};globalThis.fixture.listeners.push(l);return()=>{l.stopped=true;};}`,
    'firebase/functions': `export const getFunctions=()=>({});export const httpsCallable=()=>async data=>{globalThis.fixture.sent.push(data);return {data:{status:globalThis.fixture.result}};};`,
    './firebase': 'export const db={},firebaseApp={};',
    './spellingQuiz': `export const kstDay=()=>'2026-12-10'; export const shiftedDay=(day,n)=>{const d=new Date(day+'T12:00:00Z');d.setUTCDate(d.getUTCDate()+n);return d.toISOString().slice(0,10);};`,
  };
  const result = await esbuild.build({ entryPoints: [root + '/src/QuizCompletion.tsx'], bundle: true, write: false, platform: 'node', format: 'cjs', jsx: 'automatic', loader: { '.css': 'empty' }, plugins: [{ name: 'isolated-ui', setup(build) {
    build.onResolve({ filter: /.*/ }, args => sources[args.path] ? { path: args.path, namespace: 'fixture' } : undefined);
    build.onLoad({ filter: /.*/, namespace: 'fixture' }, args => ({ contents: sources[args.path], loader: 'js' }));
  } }] });
  const module = { exports: {} };
  vm.runInNewContext(result.outputFiles[0].text, { module, exports: module.exports, fixture, console, Date, Error });
  const Component = module.exports.default;
  const render = () => { fixture.index = 0; const tree = Component({ member: 'me' }); const effects = fixture.effects.splice(0); effects.forEach(f => f()); return tree; };
  const nodes = tree => !tree || typeof tree !== 'object' ? [] : Array.isArray(tree) ? tree.flatMap(nodes) : [tree, ...nodes(tree.props?.children)];
  const text = tree => !tree ? '' : typeof tree !== 'object' ? String(tree) : Array.isArray(tree) ? tree.map(text).join('') : text(tree.props?.children);
  const byLabel = (tree, label) => nodes(tree).find(n => n.props?.['aria-label'] === label);
  const button = (tree, value) => nodes(tree).find(n => n.type === 'button' && text(n) === value);
  const snapshot = (listener, cache = false) => listener.callback({ metadata: { fromCache: cache }, docs: [{ id: '2026-12-10', data: () => ({ spellingQuiz: { submissions: { son: { score: 0, submittedAt: '2026-12-10T01:00:00Z' } } }, englishQuiz: { submissions: { me: { score: 3 } } } }) }] });
  let tree = render();
  assert.match(text(tree), /서버에서 최신/);
  snapshot(fixture.listeners[0], true); tree = render(); assert.match(text(tree), /서버에서 최신/);
  snapshot(fixture.listeners[0]); tree = render();
  assert.match(text(tree), /완료 · 0\/3점/);
  assert.equal(byLabel(tree, '강천 2026-12-10 맞춤법 미완료, 독려 알림 보내기'), undefined);
  const pending = byLabel(tree, '강천 2026-12-10 영어 미완료, 독려 알림 보내기'); assert.ok(pending);
  pending.props.onClick({ currentTarget: { focus() {} } }); tree = render();
  assert.ok(nodes(tree).find(n => n.props?.role === 'alertdialog'));
  assert.equal(fixture.sent.length, 0);
  button(tree, '알림 보내기').props.onClick(); button(tree, '알림 보내기').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.equal(fixture.sent.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(fixture.sent[0])), { memberId: 'son', quizDate: '2026-12-10', subject: 'english' });
  assert.match(text(tree), /강천님에게 독려 알림을 보냈어요/);
  byLabel(tree, '완료 현황 날짜').props.onChange({ target: { value: '2026-11-20' } }); render(); tree = render();
  assert.equal(fixture.listeners[0].stopped, true); assert.match(text(tree), /서버에서 최신/);
  snapshot(fixture.listeners[0]); tree = render(); assert.match(text(tree), /서버에서 최신/);
  snapshot(fixture.listeners[1]); tree = render();
  byLabel(tree, '엄마 2026-11-20 맞춤법 미완료, 독려 알림 보내기').props.onClick({ currentTarget: { focus() {} } }); tree = render();
  fixture.result = 'already_completed'; button(tree, '알림 보내기').props.onClick();
  await Promise.resolve(); await Promise.resolve(); tree = render();
  assert.match(text(tree), /이미 완료한 퀴즈/); assert.equal(fixture.sent[1].quizDate, '2026-11-20');
  assert.equal(fixture.sent[1].memberId, 'wife');
  console.log('PASS: cached records guarded, zero score completed, per-subject confirmation, duplicate-click lock, exact historical target, stale listener ignored, completed response shown. No live notifications sent.');
})().catch(e => { console.error(e); process.exitCode = 1; });
