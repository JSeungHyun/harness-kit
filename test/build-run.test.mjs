// 36차 — 기획서 기반 구축 실행기(build-run): 검사 · 승인 · 거부 · 요건 순환(가짜 claude) · 지적 처분 · 다시 돌리기 · 비용 상한 · 정리본
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gitRepo, put, tmp } from './scene.mjs';

const TOOL = fileURLToPath(new URL('../tools/build-run.mjs', import.meta.url));
const NODE = process.execPath;
const REL = '.harness/build/demo';

// 가짜 claude — 인자를 calls.jsonl 에 적고 scn.json 의 시나리오대로 파일을 바꾸고 result 줄을 낸다. 비용은 세션마다 누적(이어받으면 누적으로 온다)
const FAKE = `
const fs = require('fs'), path = require('path'), cp = require('child_process');
const A = process.argv.slice(2);
const val = (k) => { const i = A.indexOf(k); return i < 0 ? null : A[i + 1]; };
const prompt = A[A.indexOf('-p') + 1];
const resume = val('--resume');
const sid = resume || val('--session-id');
const schema = val('--json-schema');
const D = process.env.FAKE_DIR;
const rd = (f, d) => (fs.existsSync(path.join(D, f)) ? JSON.parse(fs.readFileSync(path.join(D, f), 'utf8')) : d);
const scn = rd('scn.json', {});
const st = rd('fstate.json', { n: {}, cum: {}, ids: {} });
const kind = !schema ? 'review-a' : schema.includes('"findings"') ? 'judge' : schema.includes('"body"') ? 'analyze' : 'impl';
const m = /기준 id 는 (.+?) — /.exec(prompt);
if (m) st.ids[sid] = m[1].split(' · ');
const git = (...a) => cp.spawnSync('git', a, { encoding: 'utf8' }).stdout.trim();
fs.appendFileSync(path.join(D, 'calls.jsonl'), JSON.stringify({ kind, prompt, resume: !!resume, schema: !!schema, deny: A.includes('--disallowedTools'), log: git('log', '--format=%s').split('\\n'), dirty: git('status', '--porcelain') }) + '\\n');
const i = st.n[kind] || 0;
st.n[kind] = i + 1;
const e = (scn[kind] || [])[i] || {};
let out = null;
if (kind === 'impl') {
  for (const [f, body] of Object.entries(e.write || {})) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
  out = e.out || { status: 'done', summary: 's', files: Object.keys(e.write || {}), decisions: e.decisions || [] };
}
if (kind === 'analyze') out = { body: e.body ?? '## 흐름\\n- src/base.txt:1 에서 시작\\n', questions: e.questions || [] };
if (kind === 'judge') {
  const ids = st.ids[sid] || [];
  out = { criteria: ids.filter((x) => !(e.drop || []).includes(x)).map((x) => ({ id: x, verdict: (e.unmet || []).includes(x) ? 'unmet' : (e.unknown || []).includes(x) ? 'unknown' : 'met', evidence: 'ev' })), findings: e.findings || [], extra: e.extra || [], overall: e.overall || 'pass' };
}
st.cum[sid] = (st.cum[sid] || 0) + (scn.cost ?? 0.5);
fs.writeFileSync(path.join(D, 'fstate.json'), JSON.stringify(st));
if (e.hang) { setTimeout(() => {}, 60000); } else {
if (scn.limit != null) console.log(JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { five_hour: { utilization: scn.limit } } } }));
console.log(JSON.stringify({ type: 'result', subtype: e.fail ? 'error_during_execution' : 'success', is_error: !!e.fail, session_id: sid, total_cost_usd: st.cum[sid], num_turns: 1, structured_output: e.fail ? null : out, result: e.text ?? null }));
if (e.fail) process.exit(1);
}
`;

const SCREENS = ['id\tslides\tsection\tkind\tscope\tnote', 'A-01-L\t3\t회원\t목록\t만든다\t', 'A-01-D\t4\t회원\t상세\t만든다\t', 'B-01-L\t5\t주문\t목록\t만든다\t', 'C-01-L\t6\t기타\t목록\t나중\t', ''].join('\n');
const TABLE_HEAD = '| 테이블 | 목적 | 근거 화면 | 종류 | 따로 둔 이유 | 없애면 |\n|---|---|---|---|---|---|\n';
const row = (name, screens = 'A-01-L', kind = '생애', why = '자기 생애가 있다', remove = 'A-01-L') => `| ${name} | 목적 | ${screens} | ${kind} | ${why} | ${remove} |\n`;
const TABLES = `# 테이블\n\n${TABLE_HEAD}${row('member', 'A-01-L, A-01-D', '생애', '가입에서 탈퇴까지 흐름', 'A-01-L, A-01-D')}${row('orders', 'B-01-L', '반복', '화면에 여러 줄이 반복된다', 'B-01-L')}`;
const REQS = [
  { id: 'r1', title: '회원 목록', part: 1, screens: ['A-01-L', 'A-01-D'], after: [] },
  { id: 'r2', title: '주문 목록', part: 1, screens: ['B-01-L'], after: [] },
  { id: 'r4', title: '회원 통계', part: 2, screens: [], after: ['r2'] },
];
const ONLY_A = { screens: SCREENS.split('\n').filter((l) => !l.startsWith('B-01-L')).join('\n'), tables: `${TABLE_HEAD}${row('member', 'A-01-L, A-01-D', '생애', '가입에서 탈퇴까지 흐름', 'A-01-L, A-01-D')}` };
const doc = (id) => `# ${id}\n\n## 요구\n본문 ${id}\n\n## 수용 기준\n- C1: 첫째 기준\n- C2: 둘째 기준\n\n## 본보기\n없음\n`;

// 임시 git 저장소 + 작업 폴더 + 가짜 claude
function scene({ reqs = REQS, tables = TABLES, screens = SCREENS, rules, scn = {}, build = {}, exclude = true, branch = 'build/demo', approve = true, gaps = true } = {}) {
  const r = gitRepo({ 'src/base.txt': 'base\n' });
  r.git('branch', '-m', 'master');
  if (branch) r.git('checkout', '-q', '-b', branch);
  if (exclude) writeFileSync(join(r.dir, '.git', 'info', 'exclude'), '.harness/\n');
  const fakeDir = tmp('fake-');
  put(fakeDir, 'fake.cjs', FAKE);
  put(fakeDir, 'scn.json', JSON.stringify(scn));
  const env = { ...r.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', FAKE_DIR: fakeDir,
    HARNESS_BUILD_CLAUDE: JSON.stringify([NODE, join(fakeDir, 'fake.cjs')]), HARNESS_BUILD_VERIFY: JSON.stringify([NODE, '-e', 'process.exit(0)']) };
  const run = (...args) => spawnSync(NODE, [TOOL, ...args], { cwd: r.dir, env, encoding: 'utf8' });
  const s = { ...r, env, fakeDir, run, B: REL };
  const init = run('init', REL);
  assert.equal(init.status, 0, init.stdout + init.stderr);
  writeFileSync(join(r.dir, REL, 'build.json'), `${JSON.stringify({ ...JSON.parse(readFileSync(join(r.dir, REL, 'build.json'), 'utf8')), ...build }, null, 2)}\n`);
  put(r.dir, `${REL}/screens.tsv`, screens);
  if (tables != null) put(r.dir, `${REL}/tables.md`, gaps ? `${tables}\n## 자리 없는 것\n없음\n` : tables);
  put(r.dir, `${REL}/reqs.json`, JSON.stringify({ reqs, skip: [] }));
  for (const q of reqs) put(r.dir, `${REL}/reqs/${q.id}.md`, doc(q.id));
  if (rules != null) put(r.dir, `${REL}/rules.md`, rules);
  if (approve) {
    const a = run('approve', REL);
    assert.equal(a.status, 0, a.stdout + a.stderr);
  }
  s.calls = () => (existsSync(join(fakeDir, 'calls.jsonl')) ? readFileSync(join(fakeDir, 'calls.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
  s.state = () => JSON.parse(readFileSync(join(r.dir, REL, 'state.json'), 'utf8'));
  s.subjects = () => r.git('log', '--format=%s').trim().split('\n');
  s.part = (n = 1, ...more) => run('run', REL, '--part', String(n), ...more);
  return s;
}

const W = (f, body = 'x\n') => ({ [f]: body });

test('⭐ check — 요건에 안 들어간 만든다 화면 ⛔ · 테이블 근거/종류/이유/없애면 각각 ⛔ · 다 맞으면 exit 0 + 테이블 N개 · 40개여도 통과', () => {
  const miss = scene({ reqs: [{ ...REQS[0], screens: ['A-01-L'] }, REQS[1], REQS[2]], approve: false });
  const m = miss.run('check', REL);
  assert.equal(m.status, 1);
  assert.match(m.stdout, /A-01-D/);

  const bad = (rows, re) => {
    const s = scene({ tables: `${TABLE_HEAD}${rows}`, approve: false });
    const r = s.run('check', REL);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, re);
  };
  bad(row('t', '', '생애', '이유', 'A-01-L'), /tables\.md:\d+ — t: 근거 화면이 비었다/);
  bad(row('t', 'Z-99', '생애', '이유', 'A-01-L'), /Z-99/);
  bad(row('t', 'C-01-L', '생애', '이유', 'A-01-L'), /범위가 만든다가 아니다/);
  bad(row('t', 'A-01-L', '기타', '이유', 'A-01-L'), /종류는/);
  bad(row('t', 'A-01-L', '생애', '추후 확장 대비', 'A-01-L'), /이유가 못 된다/);
  bad(row('t', 'A-01-L', '생애', '', 'A-01-L'), /이유가 비었다/);
  bad(row('t', 'A-01-L', '생애', '이유', ''), /없애면 칸이 비었다/);
  bad(row('t', 'A-01-L', '생애', '이유', 'Z-99'), /없애면 칸의 Z-99/);
  bad(row('t') + row('t'), /같은 테이블이 두 번/);
  // 구역별로 나눈 표 — 둘째 표도 읽는다
  bad(`${row('a')}\n## 둘째 구역\n\n${TABLE_HEAD}${row('b', 'Z-99')}`, /b: 근거 화면 Z-99/);
  const noGaps = scene({ approve: false, gaps: false }).run('check', REL);
  assert.equal(noGaps.status, 1);
  assert.match(noGaps.stdout, /자리 없는 것 절이 없다/);
  // 확장자 · 전년 대비 · 나중에 바뀌어도 — 금지 낱말로 읽지 않는다
  const plain = scene({ tables: TABLE_HEAD + ['파일 확장자마다 검사 상태가 다르다', '전년 대비 증감을 줄마다 남긴다', '나중에 승인자가 바뀌어도 당시 값을 남긴다'].map((w, i) => row(`p${i}`, 'A-01-L', '생애', w)).join(''), approve: false }).run('check', REL);
  assert.equal(plain.status, 0, plain.stdout);

  const ok = scene({ approve: false });
  const o = ok.run('check', REL);
  assert.equal(o.status, 0, o.stdout);
  assert.match(o.stdout, /테이블 2개/);
  assert.match(o.stdout, /✅ 검사 통과 — 화면 4\(만든다 3\) · 테이블 2개 · 요건 3개\(묶음 2\)/);

  const many = scene({ tables: TABLE_HEAD + Array.from({ length: 40 }, (_, i) => row(`t${i}`)).join(''), approve: false });
  const mm = many.run('check', REL);
  assert.equal(mm.status, 0, mm.stdout);
  assert.match(mm.stdout, /테이블 40개/);
});

test('check — 기획서를 풀어 둔 색인(sb/index.tsv)이 있으면 어느 줄에도 없는 장 ⛔ · 화면 아닌 장을 한 줄로 적으면 통과 · 없는 장 번호 ⛔', () => {
  const s = scene({ approve: false });
  put(s.dir, `${REL}/sb/index.tsv`, ['slide\tchars\tshapes\ttables\tpics\tnotes_chars\thead', ...Array.from({ length: 9 }, (_, i) => `${i + 1}\t0\t0\t0\t0\t0\t`), ''].join('\n'));
  // 화면 줄은 3 · 4 · 5 · 6 장만 가리킨다
  const lost = s.run('check', REL);
  assert.equal(lost.status, 1);
  assert.match(lost.stdout, /screens\.tsv:1 — 장 1-2, 7-9 이 어느 줄에도 없다/);
  put(s.dir, `${REL}/screens.tsv`, `${SCREENS}표지\t1-2, 7~9\t\t기타\t안 만든다\t\n`);
  const ok = s.run('check', REL);
  assert.equal(ok.status, 0, ok.stdout);
  put(s.dir, `${REL}/screens.tsv`, `${SCREENS}표지\t1-2,7-12\t\t기타\t안 만든다\t\n`);
  assert.match(s.run('check', REL).stdout, /표지: slides '7-12' 는 1~9 의 장 번호여야 한다/);
});

test('check — 요건 · 기준 · 묶음 · 규칙의 잘못을 파일:줄 로 낸다', () => {
  const s = scene({ approve: false, rules: '- 목록은 20줄 (근거: A-01-L)\n- 근거 없는 규칙\n' });
  put(s.dir, `${REL}/reqs/r1.md`, '# r1\n\n## 요구\nx\n\n## 수용 기준\n- C1: a\n- C1: b\n');
  const r = s.run('check', REL);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /reqs\/r1\.md:\d+ — 기준 id 중복: C1/);
  assert.match(r.stdout, /rules\.md:2 — /);
  put(s.dir, `${REL}/reqs.json`, JSON.stringify({ reqs: [{ ...REQS[0], part: 2 }], skip: [] }));
  assert.match(s.run('check', REL).stdout, /묶음 번호에 빈 자리/);
});

test('approve 뒤 요건 문서를 고치면 run 이 「승인 뒤 바뀜」 exit 1 이고 세션을 하나도 안 띄운다', () => {
  const s = scene();
  put(s.dir, `${REL}/reqs/r1.md`, `${doc('r1')}\n- 바뀜\n`);
  const r = s.part();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /승인 뒤 바뀜/);
  assert.equal(s.calls().length, 0);
});

test('run 거부 — 기본 브랜치 · 다른 브랜치 · 더러운 작업 트리 · 1번 묶음 전의 2번 묶음 · rules.md 없는 2번 묶음(세션 0)', () => {
  const refuse = (s, re, n = 1) => {
    const r = s.part(n);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, re);
    assert.equal(s.calls().length, 0);
  };
  refuse(scene({ branch: null }), /기본 브랜치/);
  const other = scene();
  other.git('checkout', '-q', '-b', 'other');
  refuse(other, /branch\(build\/demo\)와 다르다/);
  const dirty = scene();
  put(dirty.dir, 'src/dirty.txt', 'd\n');
  refuse(dirty, /깨끗하지 않다/);
  refuse(scene(), /1번 묶음이 끝나지 않았다/, 2);
  const noRules = scene();
  put(noRules.dir, `${REL}/state.json`, JSON.stringify({ cum: {}, reqs: { r1: { status: '완료' }, r2: { status: '완료' } } }));
  refuse(noRules, /rules\.md 에 규칙 줄이 없다/, 2);
});

test('⭐ 정상 — 요건 2개가 차례로 돌아 커밋 2개(글에 id) · 둘째 시작 때 첫째가 커밋돼 있다 · 도구가 쓴 파일은 커밋에 안 들어간다 · 정리본에 두 id', () => {
  const s = scene({ exclude: false, scn: { impl: [{ write: W('src/r1.txt') }, { write: W('src/r2.txt') }] } });
  const r = s.part();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const subj = s.subjects();
  assert.equal(subj.length, 3);
  assert.match(subj[1], /^feat: 회원 목록 \(build demo · r1\)$/);
  assert.match(subj[0], /^feat: 주문 목록 \(build demo · r2\)$/);
  const impls = s.calls().filter((c) => c.kind === 'impl');
  assert.ok(impls[1].log[0].includes('r1'), '둘째 요건이 시작할 때 첫째가 커밋돼 있다');
  assert.deepEqual(impls[1].dirty.split('\n').filter((l) => l && !l.includes('.harness/')), []);
  const st = s.state();
  assert.equal(st.reqs.r1.status, '완료');
  assert.equal(st.reqs.r2.status, '완료');
  assert.match(st.reqs.r1.commit, /^[0-9a-f]{40}$/);
  const files = s.git('show', '--name-only', '--format=', 'HEAD~1');
  assert.match(files, /src\/r1\.txt/);
  assert.doesNotMatch(files, /runs\/|state\.json|approved\.json|report\//);
  for (const c of ['HEAD', 'HEAD~1']) assert.doesNotMatch(s.git('show', '--name-only', '--format=', c), /\.harness\/build/, '작업 폴더 파일은 커밋에 없다');
  const rep = readFileSync(join(s.dir, REL, 'report/part-1.md'), 'utf8');
  assert.match(rep, /r1 회원 목록/);
  assert.match(rep, /r2 주문 목록/);
  assert.ok(existsSync(join(s.dir, REL, 'runs/part-1.log')));
  assert.ok(existsSync(join(s.dir, REL, 'runs/results.jsonl')));
  assert.ok(s.calls().filter((c) => c.kind !== 'impl').every((c) => c.deny || c.kind === 'judge'), '리뷰 세션은 쓰기 도구를 막는다');
  assert.match(s.calls().find((c) => c.kind === 'review-a').prompt, /^\/code-review medium --include-nits src\/r1\.txt$/);
});

test('⭐ 지적 처분 — fix 지적은 완료로 안 받고 수정 세션 · keep 은 완료 + 정리본에 이유 · 기준 id 가 빠진 판정은 한 번 다시 시키고 또 빠지면 검토 필요(판정 누락)', () => {
  const one = [REQS[0]];
  const fix = scene({ ...ONLY_A, reqs: one, scn: {
    impl: [{ write: W('src/r1.txt') }, { write: W('src/r1.txt', 'v2\n') }],
    judge: [{ findings: [{ summary: '권한 확인 없음', file: 'src/r1.txt', disposition: 'fix', reason: '인증에 닿는다' }] },
      { findings: [{ summary: '권한 확인 없음', file: 'src/r1.txt', disposition: 'fixed', reason: '세션 확인을 넣었다' }] }] } });
  assert.equal(fix.part().status, 0);
  assert.equal(fix.state().reqs.r1.status, '완료');
  assert.equal(fix.state().reqs.r1.rounds, 1);
  assert.equal(fix.calls().filter((c) => c.kind === 'impl').length, 2);
  assert.match(fix.calls().filter((c) => c.kind === 'impl')[1].prompt, /disposition 이 fix 인 지적/);
  assert.equal(fix.subjects().length, 2);
  // 고쳐진 지적(fixed)은 완료를 막지 않고 「남긴 지적」에도 안 올린다 — 수만 적는다
  assert.match(fix.calls().find((c) => c.prompt.includes('다시 확인')).prompt, /해소된 것은 fixed/);
  const fixedReport = readFileSync(join(fix.dir, REL, 'report/part-1.md'), 'utf8');
  assert.doesNotMatch(fixedReport, /남긴 리뷰 지적: 권한 확인 없음/);
  assert.match(fixedReport, /판정에 옮긴 것 1 · 고쳐짐 1/);

  const keep = scene({ ...ONLY_A, reqs: one, scn: { impl: [{ write: W('src/r1.txt') }], judge: [{ findings: [{ summary: '이름이 길다', file: 'src/r1.txt', disposition: 'keep', reason: '기존 이름 규칙을 따른다' }] }] } });
  assert.equal(keep.part().status, 0);
  assert.equal(keep.state().reqs.r1.status, '완료');
  assert.match(readFileSync(join(keep.dir, REL, 'report/part-1.md'), 'utf8'), /남긴 리뷰 지적: 이름이 길다.*기존 이름 규칙을 따른다/);

  const once = scene({ ...ONLY_A, reqs: one, scn: { impl: [{ write: W('src/r1.txt') }], judge: [{ drop: ['C2'] }, {}] } });
  assert.equal(once.part().status, 0);
  assert.match(once.calls().find((c) => c.prompt.includes('빠졌다')).prompt, /C2/);
  assert.equal(once.state().reqs.r1.status, '완료');

  const twice = scene({ ...ONLY_A, reqs: one, scn: { impl: [{ write: W('src/r1.txt') }], judge: [{ drop: ['C2'] }, { drop: ['C2'] }] } });
  const t = twice.part();
  assert.equal(t.status, 1);
  assert.equal(twice.state().reqs.r1.status, '검토 필요(판정 누락)');
  assert.equal(twice.subjects().length, 1, '커밋 없음');
});

test('⭐ 지적 누락 — 리뷰가 낸 지적 수보다 적게 옮긴 판정은 한 번 다시 시키고, 또 모자라면 검토 필요(지적 누락) · 커밋 없음', () => {
  const one = [REQS[0]];
  const F = (n) => Array.from({ length: n }, (_, i) => ({ summary: `지적 ${i + 1}`, file: 'src/r1.txt', disposition: 'keep', reason: '이유' }));
  const impl = [{ write: W('src/r1.txt') }];
  const again = scene({ ...ONLY_A, reqs: one, scn: { impl, 'review-a': [{ text: '3 findings (1 security):' }], judge: [{ findings: F(2) }, { findings: F(3) }] } });
  assert.equal(again.part().status, 0);
  assert.match(again.calls().find((c) => c.prompt.includes('빠졌다')).prompt, /지적 3건 중 2건만/);
  assert.equal(again.state().reqs.r1.status, '완료');
  assert.match(readFileSync(join(again.dir, REL, 'report/part-1.md'), 'utf8'), /리뷰 지적 3 → 판정에 옮긴 것 3/);

  const dropped = scene({ ...ONLY_A, reqs: one, scn: { impl, 'review-a': [{ text: '3 findings:' }], judge: [{ findings: F(2) }, { findings: F(2) }] } });
  assert.equal(dropped.part().status, 1);
  assert.equal(dropped.state().reqs.r1.status, '검토 필요(지적 누락)');
  assert.equal(dropped.subjects().length, 1, '커밋 없음');

  // 지적 0건 · 수를 못 읽는 답은 견주지 않는다
  for (const text of ['No findings.', '리뷰 결과입니다']) {
    const s = scene({ ...ONLY_A, reqs: one, scn: { impl, 'review-a': [{ text }] } });
    assert.equal(s.part().status, 0);
    assert.equal(s.state().reqs.r1.status, '완료');
  }
});

test('수정 2번을 넘으면 검토 필요(지적 남음) · 커밋 없음 · 묶음이 멈춘다(다음 요건의 세션이 안 뜬다)', () => {
  const bad = { unmet: ['C1'] };
  const s = scene({ scn: { impl: [{ write: W('src/r1.txt') }, { write: W('src/r1.txt', '2\n') }, { write: W('src/r1.txt', '3\n') }], judge: [bad, bad, bad] } });
  const r = s.part();
  assert.equal(r.status, 1);
  const st = s.state();
  assert.equal(st.reqs.r1.status, '검토 필요(지적 남음)');
  assert.equal(st.reqs.r1.rounds, 2);
  assert.equal(s.subjects().length, 1);
  assert.equal(s.calls().some((c) => c.prompt.includes('reqs/r2.md')), false);
  assert.equal(st.reqs.r2, undefined);
  assert.match(readFileSync(join(s.dir, REL, 'report/part-1.md'), 'utf8'), /먼저 볼 것[\s\S]*r1 회원 목록: 검토 필요\(지적 남음\)/);
});

test('다시 돌리기 — 안 바뀐 완료 요건은 세션이 안 뜬다 · 문서를 고치고 다시 승인하면 그 요건만 수정 지시문으로 돌고 fix: 커밋', () => {
  const s = scene({ scn: { impl: [{ write: W('src/r1.txt') }, { write: W('src/r2.txt') }, { write: W('src/r1.txt', 'v2\n') }] } });
  assert.equal(s.part().status, 0);
  const n = s.calls().length;
  assert.equal(s.part().status, 0);
  assert.equal(s.calls().length, n);

  put(s.dir, `${REL}/reqs/r1.md`, doc('r1').replace('본문 r1', '본문 r1 — 바뀐 요구'));
  assert.equal(s.run('approve', REL).status, 0);
  const r = s.part();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const added = s.calls().slice(n);
  const impls = added.filter((c) => c.kind === 'impl');
  assert.equal(impls.length, 1);
  assert.match(impls[0].prompt, /요건 문서가 바뀌었다/);
  assert.match(impls[0].prompt, /reqs\/r1\.md/);
  assert.match(s.subjects()[0], /^fix: 회원 목록 수정 반영 \(build demo · r1\)$/);
  assert.equal(s.subjects().length, 4);
});

test('이미 커밋된 요건을 --retry 로 다시 돌리면 처음 구현이 아니라 수정 지시문으로 돌고 fix: 커밋', () => {
  const s = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl: [{ write: W('src/r1.txt') }, { out: { status: 'question', summary: 's', files: [], questions: ['어느 쪽?'] } }, { write: W('src/r1.txt', 'v2\n') }] } });
  assert.equal(s.part().status, 0);
  put(s.dir, `${REL}/reqs/r1.md`, doc('r1').replace('본문 r1', '본문 r1 — 바뀐 요구'));
  assert.equal(s.run('approve', REL).status, 0);
  s.part();
  assert.equal(s.state().reqs.r1.status, '질문');
  const r = s.part(1, '--retry', 'r1');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(s.calls().filter((c) => c.kind === 'impl')[2].prompt, /요건 문서가 바뀌었다/);
  assert.match(s.subjects()[0], /^fix: 회원 목록 수정 반영 \(build demo · r1\)$/);
});

test('구현이 question — 작업 트리가 깨끗하면 다음 독립 요건은 돌고, after 로 걸린 요건은 대기(선행)', () => {
  const reqs = [REQS[0], REQS[1], { id: 'r3', title: '회원 상세', part: 1, screens: [], after: ['r1'] }];
  const s = scene({ reqs, scn: { impl: [{ out: { status: 'question', summary: 's', files: [], questions: ['어느 쪽 화면인가?'] } }, { write: W('src/r2.txt') }] } });
  const r = s.part();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const st = s.state();
  assert.equal(st.reqs.r1.status, '질문');
  assert.equal(st.reqs.r2.status, '완료');
  assert.equal(st.reqs.r3.status, '대기(선행)');
  assert.equal(s.calls().some((c) => c.prompt.includes('reqs/r3.md')), false);
  assert.match(readFileSync(join(s.dir, REL, 'report/part-1.md'), 'utf8'), /r1 회원 목록: 질문 — 어느 쪽 화면인가\?/);
});

test('비용 상한 — 한 번 실행이 cap 을 넘으면 다음 요건을 안 돌리고 멈춤 · 다시 돌리면 멈췄던 요건부터 돈다', () => {
  const s = scene({ build: { cap: 0.7 }, scn: { impl: [{ write: W('src/r1.txt') }, { write: W('src/r2.txt') }] } });
  const r = s.part();
  assert.equal(r.status, 1);
  const st = s.state();
  assert.equal(st.reqs.r1.status, '완료');
  assert.match(st.reqs.r2.status, /^멈춤/);
  assert.equal(s.calls().some((c) => c.prompt.includes('reqs/r2.md')), false);
  assert.equal(s.calls().length, 3);
  assert.equal(s.part().status, 0);
  assert.equal(s.state().reqs.r2.status, '완료');
});

test('report — 같은 state 로 두 번 만들면 글이 같다 · 세션을 안 띄운다', () => {
  const s = scene({ scn: { impl: [{ write: W('src/r1.txt'), decisions: ['날짜는 ISO 로 정했다'] }, { write: W('src/r2.txt') }], judge: [{ unknown: ['C2'] }] } });
  assert.equal(s.part().status, 0);
  const n = s.calls().length;
  const path = join(s.dir, REL, 'report/part-1.md');
  const first = readFileSync(path, 'utf8');
  assert.equal(s.run('report', REL, '--part', '1').status, 0);
  const second = readFileSync(path, 'utf8');
  assert.equal(second, first);
  assert.equal(s.calls().length, n);
  assert.match(first, /r1 C2 판정 못 함 — 화면에서 직접 확인: 둘째 기준/);
  assert.match(first, /기획서가 비어 정한 것: 날짜는 ISO 로 정했다/);
  const status = s.run('status', REL);
  assert.match(status.stdout, /r1 · 묶음 1 · 완료 · [0-9a-f]{7}/);
});

test('init — 기본값을 쓰고 다시 돌려도 고치지 않는다', () => {
  const s = scene({ approve: false });
  const p = join(s.dir, REL, 'build.json');
  const cfg = JSON.parse(readFileSync(p, 'utf8'));
  assert.equal(cfg.branch, 'build/demo');
  assert.equal(cfg.reviewLevel, 'medium');
  assert.deepEqual(cfg.budgets, { impl: 10, reviewA: 6, reviewB: 3, fix: 4, analyze: 8 });
  const again = s.run('init', REL);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /이미 있다/);
  assert.equal(JSON.parse(readFileSync(p, 'utf8')).branch, 'build/demo');
});

// ── 36차 구현 3 — 멈춘 뒤 다시 돌기 · 커밋 범위 · 완료 조건 · 검사 ──
const QUESTION = { out: { status: 'question', summary: 's', files: [], questions: ['어느 쪽?'] } };
const same = (s, n) => assert.equal(s.calls().length, n, '세션이 안 떴다');

test('⭐ 멈춘 뒤 — r1 질문(깨끗) · r2 끊김(변경 남음): --retry r1 은 거부(세션 0) · run 은 r2 를 같은 세션으로 먼저 이어받아 완료 · 커밋 1개', () => {
  const s = scene({ scn: { impl: [QUESTION, { write: W('src/r2.txt'), fail: true }] } });
  assert.equal(s.part().status, 1);
  const st = s.state();
  assert.equal(st.reqs.r1.status, '질문');
  assert.match(st.reqs.r2.status, /^끊김\(구현/);
  assert.equal(st.dirtyBy, 'r2');
  const sid = st.reqs.r2.sessions.impl;
  assert.ok(sid, '구현 세션 id 를 띄우기 전에 적는다');
  const n = s.calls().length;

  const bad = s.part(1, '--retry', 'r1');
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /r2 의 변경이 남아 있다/);
  same(s, n);

  const again = s.part();
  assert.equal(again.status, 0, again.stdout + again.stderr);
  const first = s.calls()[n];
  assert.equal(first.kind, 'impl');
  assert.equal(first.resume, true);
  assert.match(first.prompt, /끊겼다/);
  assert.equal(s.state().reqs.r2.status, '완료');
  assert.equal(s.state().reqs.r2.sessions.impl, sid);
  assert.equal(s.state().dirtyBy, null);
  assert.equal(s.subjects().length, 2);
  assert.match(s.git('show', '--name-only', '--format=', 'HEAD'), /src\/r2\.txt/);
  assert.equal(s.state().reqs.r1.status, '질문', 'r1 은 사람이 풀 때까지 그대로');
});

test('⭐ 사람 몫 + 변경 남음 — run 은 거부(세션 0) · --retry 는 남은 변경에서 이어받고 수정 횟수를 0 에서 다시 센다', () => {
  const bad = { unmet: ['C1'] };
  const s = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl: [{ write: W('src/r1.txt') }, { write: W('src/r1.txt', '2\n') }, { write: W('src/r1.txt', '3\n') }, {}, { write: W('src/r1.txt', '4\n') }], judge: [bad, bad, bad, bad, {}] } });
  assert.equal(s.part().status, 1);
  assert.equal(s.state().reqs.r1.status, '검토 필요(지적 남음)');
  assert.equal(s.state().reqs.r1.rounds, 2);
  const n = s.calls().length;
  const no = s.part();
  assert.equal(no.status, 1);
  assert.match(no.stderr, /검토 필요\(지적 남음\) — 사용자가 푼 뒤 --retry r1/);
  same(s, n);
  const r = s.part(1, '--retry', 'r1');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.calls()[n].resume, true);
  assert.equal(s.state().reqs.r1.status, '완료');
  assert.equal(s.state().reqs.r1.rounds, 1, '이어받은 뒤 새로 센다');
  assert.equal(s.subjects().length, 2);
});

test('작업 폴더가 저장소 루트거나 밖이면 exit 1', () => {
  const s = scene({ approve: false });
  for (const b of ['.', '..']) {
    const r = s.run('check', b);
    assert.equal(r.status, 1, b);
    assert.match(r.stderr, /하위 폴더/);
  }
});

test('판정 overall 이 fail 이면 unmet · fix 가 없어도 완료가 아니다 — 수정 회차로 간다', () => {
  const s = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl: [{ write: W('src/r1.txt') }, { write: W('src/r1.txt', '2\n') }], judge: [{ overall: 'fail' }, {}] } });
  assert.equal(s.part().status, 0);
  assert.equal(s.state().reqs.r1.rounds, 1);
  assert.match(s.calls().filter((c) => c.kind === 'impl')[1].prompt, /overall/);
  assert.ok(s.calls().filter((c) => c.kind === 'impl').every((c) => c.deny), '구현 세션은 스킬을 막는다');
});

test('실행 중 요건 문서가 바뀌면 다음 요건을 시작하지 않고 exit 1', () => {
  const s = scene({ scn: { impl: [{ write: { 'src/r1.txt': 'x\n', [`${REL}/reqs/r2.md`]: `${doc('r2')}\n- 바뀜\n` } }] } });
  const r = s.part();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /승인 뒤 바뀜/);
  assert.equal(s.state().reqs.r1.status, '완료');
  assert.equal(s.state().reqs.r2, undefined);
  assert.equal(s.calls().filter((c) => c.kind === 'impl').length, 1);
});

test('시간 초과 — 가짜가 60초 멈춰도 실행기는 기다리지 않고 끊고 끊김(구현…)', () => {
  const s = scene({ ...ONLY_A, reqs: [REQS[0]], build: { minutes: { impl: 0.05 } }, scn: { impl: [{ hang: true }] } });
  const t0 = Date.now();
  const r = s.part();
  // 3초 뒤 끊는다 — 전체 테스트가 같이 돌면 프로세스 기동이 느려 넉넉히 잡는다(멈춤 60초보다만 짧으면 끊은 것)
  assert.ok(Date.now() - t0 < 45000, `${Date.now() - t0}ms`);
  assert.equal(r.status, 1);
  assert.match(s.state().reqs.r1.status, /^끊김\(구현/);
  assert.equal(s.state().child, undefined);
});

test('이미 돌고 있음 — runner · child pid 가 살아 있으면 exit 1 · 세션 0', () => {
  for (const [k, re] of [['runner', /이미 돌고 있다/], ['child', /앞 실행이 띄운 세션이 아직 돈다/]]) {
    const s = scene();
    put(s.dir, `${REL}/state.json`, JSON.stringify({ cum: {}, reqs: {}, [k]: process.pid }));
    const r = s.part();
    assert.equal(r.status, 1, k);
    assert.match(r.stderr, re);
    same(s, 0);
  }
});

test('지적 수 — 첫 줄이 N findings 가 아니어도 번호 줄을 센다 · 못 읽으면 정리본 「먼저 볼 것」에 한 줄', () => {
  const F = (n) => Array.from({ length: n }, (_, i) => ({ summary: `지적 ${i + 1}`, file: 'src/r1.txt', disposition: 'keep', reason: '이유' }));
  const impl = [{ write: W('src/r1.txt') }];
  const three = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl, 'review-a': [{ text: '리뷰 결과\n1. 가\n2. 나\n3. 다' }], judge: [{ findings: F(2) }, { findings: F(2) }] } });
  three.part();
  assert.equal(three.state().reqs.r1.reviewCount, 3);
  assert.equal(three.state().reqs.r1.status, '검토 필요(지적 누락)');
  const none = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl, 'review-a': [{ text: '리뷰 결과입니다' }] } });
  assert.equal(none.part().status, 0);
  assert.match(readFileSync(join(none.dir, REL, 'report/part-1.md'), 'utf8'), /- r1 리뷰 지적 수를 못 읽었다 — 판정에 옮긴 0건을 runs\/r1-review-a\.jsonl/);
});

test('이어받아도 증거 파일을 덮지 않는다 — verify 번호가 이어진다', () => {
  const s = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl: [{ write: W('src/r1.txt'), fail: true }, {}] } });
  assert.equal(s.part().status, 1);
  s.part();
  const runs = readdirSync(join(s.dir, REL, 'runs')).filter((f) => f.startsWith('r1-verify-'));
  assert.ok(runs.length >= 2 && new Set(runs).size === runs.length, runs.join());
});

test('check — 수용 기준 꼴 · title · id · after 순서 · 배열 아님 · skip 모양을 막고, 근거 화면의 · 구분과 BOM 은 받는다', () => {
  const bad = (mut, re) => {
    const s = scene({ approve: false });
    mut(s);
    const r = s.run('check', REL);
    assert.equal(r.status, 1, r.stdout);
    assert.match(r.stdout, re);
  };
  bad((s) => put(s.dir, `${REL}/reqs/r1.md`, '# r1\n\n## 요구\nx\n\n## 수용 기준\n- C1: a\n- 둘째 기준\n2. 셋째\n'), /reqs\/r1\.md:\d+ — 수용 기준 줄은 '- C1: …' 꼴/);
  const withReqs = (reqs, skip = []) => (s) => put(s.dir, `${REL}/reqs.json`, JSON.stringify({ reqs, skip }));
  bad(withReqs([{ id: 'r1', part: 1, screens: ['A-01-L', 'A-01-D'] }, REQS[1]]), /r1: title 이 없다/);
  bad(withReqs([{ ...REQS[0], id: 'a/b' }, REQS[1]]), /id 'a\/b'/);
  bad(withReqs([{ ...REQS[0], id: '..' }, REQS[1]]), /id '\.\.'/);
  bad(withReqs([{ ...REQS[0], after: ['r2'] }, REQS[1]]), /r1: after r2 은 reqs\.json 에서 자기보다 앞에/);
  bad(withReqs([{ ...REQS[0], after: ['r1'] }, REQS[1]]), /after r1 은 reqs\.json 에서 자기보다 앞에/);
  bad(withReqs([{ ...REQS[0], screens: 'A-01-L' }, REQS[1]]), /screens 는 배열/);
  bad(withReqs([REQS[0], { ...REQS[1], after: 'r1' }]), /after 는 배열/);
  bad(withReqs(REQS.slice(0, 2), {}), /skip 은 배열/);
  bad(withReqs(REQS.slice(0, 2), ['x']), /skip 항목은/);

  const dot = scene({ tables: `${TABLE_HEAD}${row('member', 'A-01-L · A-01-D', '생애', '가입에서 탈퇴까지 흐름', 'A-01-L / A-01-D')}${row('orders', 'B-01-L', '반복', '화면에 여러 줄이 반복된다', 'B-01-L')}`, approve: false });
  const d = dot.run('check', REL);
  assert.equal(d.status, 0, d.stdout);
  const bom = scene({ approve: false });
  put(bom.dir, `${REL}/screens.tsv`, `\uFEFF${SCREENS}`);
  put(bom.dir, `${REL}/reqs.json`, `\uFEFF${JSON.stringify({ reqs: REQS, skip: [] })}`);
  const b = bom.run('check', REL);
  assert.equal(b.status, 0, b.stdout);
});

test('앞 묶음 전부 — 2번 묶음이 덜 끝난 3번 묶음은 거부(세션 0)', () => {
  const reqs = [REQS[0], REQS[1], { id: 'r5', title: '둘째 묶음', part: 2, screens: [], after: [] }, { id: 'r6', title: '셋째 묶음', part: 3, screens: [], after: [] }];
  const s = scene({ reqs, rules: '- 규칙 (근거: A-01-L)\n' });
  put(s.dir, `${REL}/state.json`, JSON.stringify({ cum: {}, reqs: { r1: { status: '완료' }, r2: { status: '완료' } } }));
  const r = s.part(3);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /2번 묶음이 끝나지 않았다: r5\(대기\)/);
  same(s, 0);
});

// ── 37차 — 고도화 갈래: 요건마다 현행 분석(analyze) → 질문 풀이 → 승인 → 구현 ──
const GOOD = '## 흐름\n- src/base.txt:1 에서 시작\n';
const ONE = { screens: ONLY_A.screens, reqs: [REQS[0]] };
// 고도화 장면 — tables.md 없음 · 기본은 승인 전(분석이 승인 해시에 들어간다)
const enh = (o = {}) => {
  const s = scene({ tables: null, approve: false, ...o, build: { enhance: true, ...o.build } });
  s.analyze = (n = 1, ...more) => s.run('analyze', REL, '--part', String(n), ...more);
  s.analysisOf = (id) => readFileSync(join(s.dir, REL, `analysis/${id}.md`), 'utf8');
  s.of = (k) => s.calls().filter((c) => c.kind === k);
  return s;
};

test('⭐ init --enhance 는 enhance: true · 고도화는 tables.md 없이 check 통과(신규는 지금처럼 exit 1)', () => {
  const s = enh();
  const i = s.run('init', '.harness/build/other', '--enhance');
  assert.equal(i.status, 0, i.stderr);
  assert.equal(JSON.parse(readFileSync(join(s.dir, '.harness/build/other/build.json'), 'utf8')).enhance, true);
  assert.equal(JSON.parse(readFileSync(join(s.dir, REL, 'build.json'), 'utf8')).enhance, true);
  const c = s.run('check', REL);
  assert.equal(c.status, 0, c.stdout);
  const fresh = scene({ tables: null, approve: false }).run('check', REL);
  assert.equal(fresh.status, 1);
  assert.match(fresh.stdout, /tables\.md — 없다/);
  // 고도화여도 tables.md 가 있으면 지금과 똑같이 검사한다
  const bad = enh({ tables: `${TABLE_HEAD}${row('t', 'Z-99')}` });
  assert.match(bad.run('check', REL).stdout, /Z-99/);
});

test('⭐ analyze — 고도화가 아니면 exit 1 · 요건마다 analysis/<id>.md(## 질문 절) · 읽기 전용 세션 · 다시 돌리면 세션 0 · --retry 는 그 요건만 덮는다 · 2번 묶음은 1번이 끝나기 전엔 거부', () => {
  const no = scene({ approve: false });
  const n = no.run('analyze', REL, '--part', '1');
  assert.equal(n.status, 1);
  assert.match(n.stderr, /고도화 갈래에서만/);
  same(no, 0);

  const s = enh({ scn: { analyze: [{}, {}, { body: '## 흐름\n- src/base.txt:1 새로 읽음\n' }] } });
  const r = s.analyze();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const id of ['r1', 'r2']) {
    const t = s.analysisOf(id);
    assert.match(t, new RegExp(`^# 현행 분석 — ${id} `));
    assert.match(t, /기준 커밋 [0-9a-f]{7}\n/);
    assert.match(t, /\n## 질문\n없음\n$/);
  }
  const a = s.of('analyze');
  assert.equal(a.length, 2);
  assert.ok(a.every((c) => c.deny && c.schema), '읽기 전용 · 정해진 꼴');
  assert.match(a[0].prompt, /\.harness\/build\/demo\/reqs\/r1\.md/);
  assert.equal(s.state().analysis.r1.status, '완료');
  assert.equal(s.state().analysis.r1.cites, 1);

  const again = s.analyze();
  assert.equal(again.status, 0);
  assert.match(again.stdout, /r1 분석 있음/);
  same(s, 2);

  const r2Before = s.analysisOf('r2');
  const re = s.analyze(1, '--retry', 'r1');
  assert.equal(re.status, 0, re.stdout + re.stderr);
  assert.equal(s.calls().length, 3);
  assert.match(s.analysisOf('r1'), /새로 읽음/);
  assert.equal(s.analysisOf('r2'), r2Before);
  assert.match(s.analyze(1, '--retry', 'r4').stderr, /묶음에 없는 요건/);

  const p2 = enh();
  const blocked = p2.analyze(2);
  assert.equal(blocked.status, 1);
  assert.match(blocked.stderr, /1번 묶음이 끝나지 않았다/);
  same(p2, 0);
});

test('⭐ 없는 근거 — 걸리면 같은 세션을 한 번 이어 다시 받는다 · 멀쩡하면 통과 · 그대로면 파일에 적고 analyze · check · run 이 막는다', () => {
  const bad = '## 흐름\n- src/none.txt:3 · src/base.txt:99\n';
  const fixed = enh({ ...ONE, scn: { analyze: [{ body: bad }, {}] } });
  assert.equal(fixed.analyze().status, 0);
  const calls = fixed.of('analyze');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].resume, true);
  assert.match(calls[1].prompt, /src\/none\.txt:3\(파일 없음\)/);
  assert.match(calls[1].prompt, /src\/base\.txt:99\(줄 수 1\)/);
  assert.doesNotMatch(fixed.analysisOf('r1'), /## 없는 근거/);

  const stuck = enh({ ...ONE, scn: { analyze: [{ body: bad }, { body: bad }] } });
  assert.equal(stuck.analyze().status, 1);
  assert.equal(stuck.of('analyze').length, 2, '다시 받기는 한 번만');
  const t = stuck.analysisOf('r1');
  assert.match(t, /## 없는 근거\n- src\/none\.txt:3 — 파일 없음\n- src\/base\.txt:99 — 줄 수 1\n$/);
  assert.equal(stuck.state().analysis.r1.status, '검토 필요(없는 근거)');
  const c = stuck.run('check', REL);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /analysis\/r1\.md:\d+ — 없는 근거 2곳/);
  assert.match(stuck.run('status', REL).stdout, /분석 막힘 1건/);
  assert.equal(stuck.run('approve', REL).status, 1);
  const n = stuck.calls().length;
  assert.equal(stuck.part().status, 1);
  same(stuck, n);

  // 승인을 먼저 받아 둔 채 분석이 안 받아졌을 때 — run 은 세션 0
  const none = enh({ approve: true });
  const r = none.part();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /analysis\/r1\.md — 현행 분석이 없다/);
  same(none, 0);
});

test('근거 풀기 — 파일 이름만(base.txt:1) · 범위(1-1) 는 통과 · 근거가 하나도 없으면 걸린다', () => {
  const ok = enh({ ...ONE, scn: { analyze: [{ body: '- base.txt:1 과 src/base.txt:1-1\n' }] } });
  assert.equal(ok.analyze().status, 0);
  assert.equal(ok.of('analyze').length, 1);
  assert.equal(ok.state().analysis.r1.cites, 2);
  assert.doesNotMatch(ok.analysisOf('r1'), /## 없는 근거/);

  const zero = enh({ ...ONE, scn: { analyze: [{ body: '근거 없는 글\n' }, { body: '그래도 없다\n' }] } });
  assert.equal(zero.analyze().status, 1);
  assert.equal(zero.of('analyze').length, 2);
  assert.match(zero.of('analyze')[1].prompt, /파일:줄 근거가 하나도 없다/);
  assert.match(zero.analysisOf('r1'), /## 없는 근거\n- \(근거 없음\) — 파일:줄 근거가 하나도 없다\n$/);

  // 질문에 적힌 근거도 검사한다 — 사람이 그것을 보고 정한다
  const inQ = enh({ ...ONE, scn: { analyze: [{ questions: ['src/none.txt:3 을 지워도 되나?'] }, { questions: ['src/base.txt:1 을 지워도 되나?'] }] } });
  assert.equal(inQ.analyze().status, 0);
  assert.match(inQ.of('analyze')[1].prompt, /src\/none\.txt:3\(파일 없음\)/);
  assert.equal(inQ.state().analysis.r1.cites, 2);

  // 추적 중이지만 작업 트리에 없는 파일(스파스 체크아웃 꼴)을 가리켜도 죽지 않고 「파일 없음」
  const gone = enh({ ...ONE, scn: { analyze: [{ body: '- gone.txt:1\n' }, { body: '- gone.txt:1\n' }] } });
  put(gone.dir, 'src/gone.txt', 'g\n');
  gone.git('add', 'src/gone.txt');
  gone.git('commit', '-q', '-m', 'gone');
  gone.git('update-index', '--skip-worktree', 'src/gone.txt');
  rmSync(join(gone.dir, 'src/gone.txt'));
  const g = gone.analyze();
  assert.equal(g.status, 1, g.stdout + g.stderr);
  assert.match(gone.analysisOf('r1'), /## 없는 근거\n- gone\.txt:1 — 파일 없음\n$/);
});

test('analyze 거부 — 기본 브랜치 · 다른 브랜치 · 더러운 작업 트리(세션 0) · enhance 가 true 가 아니면 고도화가 아니다 · init --enhance 는 고도화 아닌 기존 build.json 에 exit 1', () => {
  const refuse = (s, re) => {
    const r = s.analyze();
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, re);
    same(s, 0);
  };
  refuse(enh({ branch: null }), /기본 브랜치/);
  const other = enh();
  other.git('checkout', '-q', '-b', 'other');
  refuse(other, /branch\(build\/demo\)와 다르다/);
  const dirty = enh();
  put(dirty.dir, 'src/base.txt', 'changed\n');
  refuse(dirty, /작업 트리가 깨끗하지 않다/);
  const str = enh({ build: { enhance: 'true' } });
  refuse(str, /고도화 갈래에서만/);
  assert.doesNotMatch(str.run('status', REL).stdout, /분석/);
  const plain = scene({ approve: false }).run('init', REL, '--enhance');
  assert.equal(plain.status, 1);
  assert.match(plain.stderr, /고도화가 아니다/);
});

test('⭐ 답한 뒤 분석을 다시 받으면 새 질문은 답한 번호 뒤부터 — 옛 답이 새 질문의 답으로 통과하지 않는다(check exit 1 · status 막힘)', () => {
  const s = enh({ ...ONE, scn: { analyze: [{ questions: ['권한을 어디서 거나?'] }, { questions: ['삭제 허용?'] }] } });
  assert.equal(s.analyze().status, 0);
  put(s.dir, `${REL}/reqs/r1.md`, `${doc('r1')}\n## 결정\n- Q1: 세션에서\n`);
  assert.equal(s.run('check', REL).status, 0);
  assert.match(s.run('status', REL).stdout, /r1 · 묶음 1 · 대기 · - · 분석 완료/);
  assert.equal(s.analyze(1, '--retry', 'r1').status, 0);
  assert.match(s.analysisOf('r1'), /## 질문\n- Q2: 삭제 허용\?\n$/);
  const c = s.run('check', REL);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /질문 Q2 에 답이 없다/);
  assert.match(s.run('status', REL).stdout, /r1 · 묶음 1 · 대기 · - · 분석 막힘 1건/);
});

test('citesOf · analysisText — 범위 · 나열은 큰 줄 · 경로 없는 :줄 과 주소 포트는 건너뜀 · 실행기 절과 겹치는 제목은 낮춘다', async () => {
  const { citesOf, analysisText } = await import('../lib/build.mjs');
  const c = citesOf('a/B.java:89-102 · x.ts:230,231-232 · :231 · http://host.com:8080/x · 127.0.0.1:8080 · 0.5:1 · (src/y.mjs:7).');
  assert.deepEqual(c.map((x) => [x.path, x.line]), [['a/B.java', 102], ['x.ts', 232], ['src/y.mjs', 7]]);
  const t = analysisText({ req: { id: 'r1', title: 't' }, commit: 'abcdef0123', body: '## 질문\n본문 속 제목\n## 없는 근거\n', questions: ['가\n나'], bad: [] });
  assert.match(t, /기준 커밋 abcdef0\n/);
  assert.match(t, /### 질문\n본문 속 제목\n### 없는 근거\n/);
  assert.match(t, /\n## 질문\n- Q1: 가 나\n$/);
  assert.match(analysisText({ req: { id: 'r1', title: 't' }, commit: 'a', body: 'b', questions: ['가'], bad: [], from: 2 }), /\n## 질문\n- Q3: 가\n$/);
  assert.equal(t, analysisText({ req: { id: 'r1', title: 't' }, commit: 'abcdef0123', body: '## 질문\n본문 속 제목\n## 없는 근거\n', questions: ['가\n나'], bad: [] }));
});

test('⭐ 질문 — 답이 없으면 check · approve 가 막고 ## 결정 에 답하면 approve 통과 → run 완료 · 지시문이 고도화 꼴 · 정리본에 분석 줄', () => {
  const s = enh({ ...ONE, scn: { analyze: [{ questions: ['권한을 어디서 거나?', '삭제 허용?'] }], impl: [{ write: W('src/r1.txt') }] } });
  assert.equal(s.analyze().status, 0);
  assert.match(s.analysisOf('r1'), /## 질문\n- Q1: 권한을 어디서 거나\?\n- Q2: 삭제 허용\?\n$/);
  assert.match(s.analyze().stdout, /r1 Q1: 권한을 어디서 거나/);
  const c = s.run('check', REL);
  assert.equal(c.status, 1);
  assert.match(c.stdout, /reqs\/r1\.md:1 — 질문 Q1 에 답이 없다/);
  assert.match(c.stdout, /질문 Q2 에 답이 없다/);
  assert.equal(s.run('approve', REL).status, 1);
  put(s.dir, `${REL}/reqs/r1.md`, `${doc('r1')}\n## 결정\n- Q1: 세션에서\n`);
  assert.match(s.run('approve', REL).stdout, /Q2 에 답이 없다/);
  put(s.dir, `${REL}/reqs/r1.md`, `${doc('r1')}\n## 결정\n- Q1: 세션에서\n- Q2: 허용 안 함\n`);
  assert.equal(s.run('approve', REL).status, 0);

  const r = s.part();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(s.state().reqs.r1.status, '완료');
  const impl = s.of('impl')[0].prompt;
  assert.match(impl, /현행 분석 \.harness\/build\/demo\/analysis\/r1\.md 를 끝까지 읽는다/);
  assert.match(impl, /건드리면 안 되는 동작/);
  assert.match(impl, /DB 는 지금 있는 테이블을 쓴다/);
  assert.doesNotMatch(impl, /tables\.md 의 테이블만/);
  assert.match(s.of('judge')[0].prompt, /analysis\/r1\.md 는 구현 전에 다른 세션이 쓴 현행 분석이다/);
  const rep = readFileSync(join(s.dir, REL, 'report/part-1.md'), 'utf8');
  assert.match(rep, /- 현행 분석: 근거 1곳 · 추정 0곳 · 질문 2개 · \$0\.50/);
  assert.match(rep, /- 현행 분석 비용 합 \$0\.50/);
  assert.match(s.run('status', REL).stdout, /r1 · 묶음 1 · 완료 · [0-9a-f]{7} · 분석 완료/);
});

test('승인 뒤 분석을 다시 받으면 run 이 승인 뒤 바뀜 exit 1(세션 0) · 2번 묶음은 rules.md 없이 분석 → 승인 → 구현', () => {
  const s = enh({ scn: { analyze: [{}, {}, { body: '## 흐름\n- src/base.txt:1 바뀐 글\n' }, {}], impl: [{ write: W('src/r4.txt') }] } });
  assert.equal(s.analyze().status, 0);
  assert.equal(s.run('approve', REL).status, 0);
  assert.equal(s.analyze(1, '--retry', 'r1').status, 0);
  const n = s.calls().length;
  const r = s.part();
  assert.equal(r.status, 1);
  assert.match(r.stderr, /승인 뒤 바뀜/);
  same(s, n);

  // 1번 묶음은 끝난 것으로(cum 없는 state.json 이어도 죽지 않는다) — 2번 묶음
  put(s.dir, `${REL}/state.json`, JSON.stringify({ reqs: { r1: { status: '완료' }, r2: { status: '완료' } } }));
  assert.equal(s.analyze(2).status, 0);
  assert.match(s.analysisOf('r4'), /^# 현행 분석 — r4 /);
  assert.equal(s.run('approve', REL).status, 0);
  const p = s.part(2);
  assert.equal(p.status, 0, p.stdout + p.stderr);
  assert.equal(s.state().reqs.r4.status, '완료');
  assert.match(s.of('impl')[0].prompt, /analysis\/r4\.md/);
});

test('분석 비용도 cap 에 걸린다 — 분석 한 번 값보다 작게 두면 둘째 요건을 안 돌리고 exit 1', () => {
  const s = enh({ build: { cap: 0.4 } });
  const r = s.analyze();
  assert.equal(r.status, 1);
  assert.equal(s.of('analyze').length, 1);
  assert.match(r.stdout, /비용 상한/);
  assert.equal(s.state().analysis.r1.status, '완료');
  assert.equal(s.state().analysis.r2, undefined);
});

test('분석이 끊기면(정해진 꼴 없음) 끊김(분석 …) 으로 적고 파일을 안 쓴다 · 묶음이 멈춘다', () => {
  const s = enh({ ...ONE, scn: { analyze: [{ fail: true }] } });
  assert.equal(s.analyze().status, 1);
  assert.match(s.state().analysis.r1.status, /^끊김\(분석/);
  assert.equal(existsSync(join(s.dir, REL, 'analysis/r1.md')), false);
});

test('⭐ 신규(고도화 아님) — 구현 · 판정 지시문은 분석 글이 없고 tables.md 규칙 그대로 · 정리본에 분석 줄이 없다 · cum 없는 state.json 으로도 돈다', () => {
  const s = scene({ ...ONLY_A, reqs: [REQS[0]], scn: { impl: [{ write: W('src/r1.txt') }] } });
  put(s.dir, `${REL}/state.json`, JSON.stringify({ reqs: {} }));
  const r = s.part();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const impl = s.calls().find((c) => c.kind === 'impl').prompt;
  assert.match(impl, /1\. 요건 문서를 끝까지 읽는다\. 「본보기」에 적힌 기존 코드를 읽고/);
  assert.match(impl, /3\. 구현한다\. 요건이 요구하지 않은 것은 고치지 않는다\.\n4\./);
  assert.match(impl, /DB 는 \.harness\/build\/demo\/tables\.md 의 테이블만 쓴다/);
  assert.doesNotMatch(s.calls().map((c) => c.prompt).join('\n'), /analysis\//);
  assert.doesNotMatch(readFileSync(join(s.dir, REL, 'report/part-1.md'), 'utf8'), /현행 분석/);
});
