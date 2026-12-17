// /exec-cycle 중에만 도는 종료 훅 — 가짜 세션 기록(JSONL)과 Stop 입력으로 훅을 직접 부른다(26차)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, writeFileSync, utimesSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmp, put } from './scene.mjs';

const HOOK = fileURLToPath(new URL('../tools/cycle-gate.mjs', import.meta.url));
const NET = '1. L3: delete: 안 쓰는 분기.\nnet: -4 lines possible.';

// 기록 줄 짓기 — 실제 모양: 사용자 슬래시 명령은 문자열 content, 도구 호출은 assistant tool_use, 결과는 user tool_result
let n = 0;
const msg = (type, content) => JSON.stringify({ type, isSidechain: false, message: { role: type, content } });
const say = (text) => msg('assistant', [{ type: 'text', text }]);
const call = (name, input) => {
  const id = `toolu_${++n}`;
  return { id, line: msg('assistant', [{ type: 'tool_use', id, name, input }]) };
};
const result = (id, text, isError = false) => msg('user', [{ type: 'tool_result', tool_use_id: id, content: text, ...(isError ? { is_error: true } : {}) }]);
// 정확성 리뷰 호출 한 쌍(호출 · 결과) — 32차. 기본 장면 도우미 cycle · review 는 이것을 포함하고, 정확성 리뷰 시험만 cycleBare · reviewBare 를 쓴다
const crLines = (skill = 'code-review', text = '결함 없음', isError = false) => { const c = call('Skill', { skill, args: 'medium src/a.js' }); return `${c.line}\n${result(c.id, text, isError)}`; };
const cycleBare = (args = '함수 추가') => msg('user', `<command-message>exec-cycle</command-message>\n<command-name>/exec-cycle</command-name>\n<command-args>${args}</command-args>`);
const cycle = (args) => `${cycleBare(args)}\n${crLines()}`;

// 한 장면 — 임시 프로젝트 · 기록 파일 · 훅 실행
function scene() {
  const proj = tmp('cyclegate-');
  const path = join(proj, 'session.jsonl');
  writeFileSync(path, '');
  const w = (...lines) => appendFileSync(path, `${lines.join('\n')}\n`);
  const cr = (...a) => w(crLines(...a));
  const edit = (file = 'src/a.js', name = 'Edit') => {
    const c = call(name, name === 'NotebookEdit' ? { notebook_path: join(proj, file) } : { file_path: join(proj, file) });
    w(c.line, result(c.id, '수정함'));
  };
  const ids = ['단위 테스트'];
  const verify = (ok = true, cmd = 'node .harness/tools/verify.mjs', out) => {
    const c = call('Bash', { command: cmd });
    w(c.line, result(c.id, out ?? (ok ? ids.map((i) => `✅ ${i} — 통과`).join('\n') :'Exit code 1\n⛔ 단위 테스트 — 종료코드 1'), !ok));
  };
  const run = (extra = {}) => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', transcript_path: path, cwd: proj, ...extra }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  };
  return { proj, path, w, cr, edit, verify, run, ids };
}
const blocked = (out) => out?.decision === 'block';

test('⭐ 사이클을 안 불렀으면 통과 — 코드를 고쳐도 아무것도 안 한다', () => {
  const s = scene();
  s.edit();
  s.w(say('끝'));
  assert.equal(s.run(), null);
});

test('⭐ 사이클을 불렀어도 수정이 없으면 통과 — 설계 · 승인 대기', () => {
  const s = scene();
  s.w(cycle(), say('어떤 방식이 좋을까요?'));
  assert.equal(s.run(), null);
});

test('⭐ 수정 뒤 verify 가 없으면 되돌린다 — 이유에 verify 와 사용자에게 묻는 탈출구', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /verify/);
  assert.match(out.reason, /ponytail/);
  assert.match(out.reason, /cycle-skill.mjs user ponytail-review/);
  assert.match(out.reason, /사용자에게 묻/);
});

test('⭐ verify 가 실패했으면 되돌린다 — 도구 오류(exit 1)로도, 오류 표시 없이 ⛔ 줄만 있어도', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify(false);
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
  const t = scene();
  t.w(cycle());
  t.edit();
  t.verify(true, 'node .harness/tools/verify.mjs || true', '⛔ 단위 테스트 — 종료코드 1');
  t.w(say(NET));
  assert.ok(blocked(t.run()));
});

test('⭐ 리뷰가 없으면 되돌린다 — verify 는 통과했으니 ponytail 만 말한다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify();
  s.w(say('끝났습니다'));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /ponytail/);
  assert.match(out.reason, /cycle-skill.mjs user ponytail-review/);
  assert.doesNotMatch(out.reason, /verify 가 없|verify 를 돌/);
});

test('⭐ 수정 뒤 verify 통과 + 리뷰 결과(net 줄 · Lean already)가 둘 다 있으면 통과', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify();
  s.w(say(NET));
  assert.equal(s.run(), null);
  const t = scene();
  t.w(cycle());
  t.edit('src/b.js', 'Write');
  t.verify();
  t.w(say('Lean already. Ship.'));
  assert.equal(t.run(), null);
});

test('⭐ 통과한 뒤 다시 수정하면 되돌린다 — 증거는 마지막 수정 뒤의 것만', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify();
  s.w(say(NET));
  assert.equal(s.run(), null);
  s.edit('src/a.js', 'MultiEdit');
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /verify/);
  assert.match(out.reason, /ponytail/);
});

test('⭐ 앞선 사이클의 증거는 새 /exec-cycle 뒤에 안 쳐준다', () => {
  const s = scene();
  s.w(cycle('첫 일'));
  s.edit();
  s.verify();
  s.w(say(NET));
  assert.equal(s.run(), null);
  s.w(cycle('둘째 일'));
  s.edit();
  assert.ok(blocked(s.run()));
});

test('Skill 도구로 부른 사이클도 사이클이다', () => {
  const s = scene();
  const c = call('Skill', { skill: 'exec-cycle', args: '일' });
  s.w(c.line, result(c.id, 'Launching skill'));
  s.edit();
  assert.ok(blocked(s.run()));
});

test('코드가 아닌 수정(문서 · .harness · .claude · 프로젝트 밖)은 수정으로 세지 않는다 — 설계 단계의 스펙 · 계획 문서', () => {
  const s = scene();
  s.w(cycle());
  s.edit('docs/superpowers/specs/design.md', 'Write');
  s.edit('README.txt');
  s.edit('.harness/harness.json');
  s.edit('.claude/settings.json');
  const c = call('Write', { file_path: join(tmp('outside-'), 'plan.js') });
  s.w(c.line, result(c.id, '씀'));
  assert.equal(s.run(), null);
  s.edit('docs/tool.js');
  assert.ok(blocked(s.run()), 'docs/ 밑이라도 .md 가 아닌 파일은 코드다 — 문서 확장자만 뺀다');
});

test('NotebookEdit 도 수정이다', () => {
  const s = scene();
  s.w(cycle());
  s.edit('a.ipynb', 'NotebookEdit');
  assert.ok(blocked(s.run()));
});

test('verify --baseline 은 검사가 아니다 · 다른 명령은 verify 가 아니다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify(true, 'node .harness/tools/verify.mjs --baseline');
  s.verify(true, 'node --test');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
});

test('마지막 응답이 리뷰 결과면 기록이 늦게 써져도 통과 — Stop 입력의 last_assistant_message 도 본다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify();
  assert.ok(blocked(s.run()));
  assert.equal(s.run({ last_assistant_message: NET }), null);
});

test('API 요청 사본 줄에 든 명령 글자는 사이클 호출이 아니다 · 도구 결과 글에 든 net 줄도 리뷰가 아니다', () => {
  const s = scene();
  s.w(JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: '<command-name>/exec-cycle</command-name>' } }));
  s.edit();
  assert.equal(s.run(), null);
  const t = scene();
  t.w(cycle());
  t.edit();
  t.verify();
  const c = call('Read', { file_path: 'x' });
  t.w(c.line, result(c.id, 'net: -9 lines possible.'));
  assert.ok(blocked(t.run()));
});

test('기록이 없거나 깨졌으면 통과 — 훅이 세션을 막지 않는다', () => {
  const s = scene();
  assert.equal(s.run({ transcript_path: join(s.proj, '없음.jsonl') }), null);
  s.w('{깨짐', cycle(), '또 깨짐');
  s.edit();
  assert.ok(blocked(s.run()));
  assert.equal(s.run({ transcript_path: undefined }), null);
});

test('⭐ 큰 기록(수십 MB · 요청 사본 줄 포함)에서도 30초 안에 끝난다', () => {
  const s = scene();
  const blob = `${JSON.stringify({ type: 'api-request-blob', message: { role: 'user', content: 'x'.repeat(1 << 20) } })}\n`;
  for (let i = 0; i < 48; i++) appendFileSync(s.path, blob);
  s.w(cycle());
  for (let i = 0; i < 3000; i++) s.w(say('긴 대화 '.repeat(20)));
  s.edit();
  s.verify();
  s.w(say(NET));
  const t0 = Date.now();
  assert.equal(s.run(), null);
  assert.ok(Date.now() - t0 < 15_000, `${Date.now() - t0}ms`);
});

// 검증 전용 /exec-review — 코드 수정이 없어도 호출 뒤 verify 통과 + 리뷰 결과가 있어야 끝낸다
const reviewBare = (args = '') => msg('user', `<command-message>exec-review</command-message>\n<command-name>/exec-review</command-name>\n<command-args>${args}</command-args>`);
const review = (args) => `${reviewBare(args)}\n${crLines()}`;

test('⭐ exec-review 뒤 아무것도 안 하고 끝내면 되돌린다 — 수정이 없어도', () => {
  const s = scene();
  s.w(review(), say('봤습니다'));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /exec-review/);
  assert.match(out.reason, /verify/);
  assert.match(out.reason, /ponytail/);
});

test('⭐ exec-review 뒤 verify 만 있으면 되돌린다 — 리뷰 결과가 빠졌다', () => {
  const s = scene();
  s.w(review());
  s.verify();
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /ponytail/);
  assert.doesNotMatch(out.reason, /verify 가 없다/);
});

test('⭐ exec-review 뒤 verify 통과 + 리뷰 결과가 둘 다 있으면 통과', () => {
  const s = scene();
  s.w(review());
  s.verify();
  s.w(say(NET));
  assert.equal(s.run(), null);
});

test('exec-review 뒤 수정이 있으면 마지막 수정 뒤의 증거가 필요하다', () => {
  const s = scene();
  s.w(review());
  s.verify();
  s.w(say(NET));
  s.edit();
  assert.ok(blocked(s.run()));
  s.verify();
  s.w(say(NET));
  assert.equal(s.run(), null);
});

test('exec-cycle 뒤 exec-review 를 부르면 exec-review 규칙을 따른다 — 수정이 없어도 증거 필요', () => {
  const s = scene();
  s.w(cycle(), say('설계 질문'));
  assert.equal(s.run(), null);
  s.w(review());
  assert.ok(blocked(s.run()));
});

test('exec-review 뒤 exec-cycle 을 부르면 exec-cycle 규칙으로 돌아간다 — 수정이 없으면 통과', () => {
  const s = scene();
  s.w(review(), cycle(), say('설계 질문'));
  assert.equal(s.run(), null);
});

test('Skill 도구로 exec-review 를 불러도 같다', () => {
  const s = scene();
  const c = call('Skill', { skill: 'exec-review' });
  s.w(c.line, result(c.id, 'ok'));
  assert.ok(blocked(s.run()));
});

test('옛 이름은 알아보지 않는다', () => {
  const s = scene();
  s.w(msg('user', '<command-name>/run-' + 'cycle</command-name>'));
  s.edit();
  assert.equal(s.run(), null);
});

// 27차 ① — 사용자 대기 표지: 사용자 행동을 기다리며 멈출 때는 막지 않는다(마지막 줄에 이유와 함께 보이게 적는다)
const WAIT = '픽스처를 실행해 주세요.\n⏸ 사용자 대기 — DB 픽스처 실행';

test('⭐ 마지막 줄이 「⏸ 사용자 대기 — 이유」면 코드를 고쳤어도 막지 않는다 — Stop 입력으로도 기록으로도', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  assert.ok(blocked(s.run()));
  assert.equal(s.run({ last_assistant_message: WAIT }), null);
  s.w(say(WAIT));
  assert.equal(s.run(), null);
});

test('⭐ 표지는 마지막 줄 · 이유가 있을 때만 — 중간 줄 · 이유 없음 · 뒤에 다른 말 · 앞선 대기 뒤의 새 수정은 막는다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  for (const text of ['⏸ 사용자 대기 — 이유\n그리고 끝났습니다', '⏸ 사용자 대기', '⏸ 사용자 대기 — ', '끝났습니다 ⏸ 사용자 대기 — 이유']) {
    assert.ok(blocked(s.run({ last_assistant_message: text })), text);
  }
  s.w(say(WAIT));
  assert.equal(s.run(), null);
  s.edit('src/b.js');
  s.w(say('이어서 고쳤습니다'));
  assert.ok(blocked(s.run()), '대기 뒤 다시 고치고 끝내려 하면 증거를 요구한다');
});

test('exec-review 도 대기 표지는 통과시킨다', () => {
  const s = scene();
  s.w(review(), say(WAIT));
  assert.equal(s.run(), null);
});

// 27차 ① — verify 는 verify 가 덮는(covers) 파일을 고쳤을 때만 요구한다. ponytail 리뷰는 코드 수정이면 그대로
const COVER = [{ id: 'unit', kind: 'exit-code', cmd: 'node --test', covers: ['src/**'] }];
const withChecks = (checks) => { const s = scene(); put(s.proj, '.harness/harness.json', JSON.stringify({ checks })); s.ids.splice(0, s.ids.length, ...checks.map((c) => c.id)); return s; };

test('⭐ covers 밖 파일(.sql 등)만 고치면 verify 는 안 요구하고 ponytail 리뷰만 요구한다', () => {
  const s = withChecks(COVER);
  s.w(cycle());
  s.edit('db/fixture.sql');
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /ponytail/);
  assert.doesNotMatch(out.reason, /verify/);
  s.w(say(NET));
  assert.equal(s.run(), null);
});

test('⭐ covers 에 걸리는 파일을 고치면 verify 를 요구한다 — 덮지 않는 파일을 섞어도', () => {
  const s = withChecks(COVER);
  s.w(cycle());
  s.edit('db/fixture.sql');
  s.edit('src/a.js');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
  s.verify();
  assert.equal(s.run(), null);
});

test('⭐ 덮는 파일 수정 → verify 통과 뒤의 안 덮는 수정은 verify 를 다시 요구하지 않는다 · 덮는 수정이 또 있으면 요구한다', () => {
  const s = withChecks(COVER);
  s.w(cycle());
  s.edit('src/a.js');
  s.verify();
  s.edit('db/fixture.sql');
  s.w(say(NET));
  assert.equal(s.run(), null);
  s.edit('src/b.js');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
});

test('⭐ covers 를 가진 검사가 없거나 harness.json 을 못 읽으면 모든 코드 수정에 verify — 지금 그대로', () => {
  for (const checks of [[{ id: 'a', kind: 'exit-code', cmd: 'x' }], []]) {
    const s = withChecks(checks);
    s.w(cycle());
    s.edit('db/fixture.sql');
    s.w(say(NET));
    assert.match(s.run().reason, /verify/);
  }
  const s = scene();
  put(s.proj, '.harness/harness.json', '{깨짐');
  s.w(cycle());
  s.edit('db/fixture.sql');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
});

test('exec-review 는 안 덮는 파일만 고쳤어도 verify 를 요구한다 — 검증 전용', () => {
  const s = withChecks(COVER);
  s.w(review());
  s.edit('db/fixture.sql');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
});

// 27차 고침 — verify 증거는 실제로 돌렸고 결과가 온전해야 한다
const verifyRun = (cmd, out) => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify(true, cmd, out);
  s.w(say(NET));
  return s.run();
};

test('⭐ verify 파일을 읽는 명령(cat · grep · head · less)은 verify 를 돌린 증거가 아니다', () => {
  for (const cmd of ['cat .harness/tools/verify.mjs', 'grep -n ✅ .harness/tools/verify.mjs', 'head -5 .harness/tools/verify.mjs', 'less .harness/tools/verify.mjs']) {
    assert.match(verifyRun(cmd).reason, /verify/, cmd);
  }
});

test('⭐ node 로 verify 를 돌리는 꼴은 증거다 — 따옴표 경로 · cd 뒤 · 옵션 · 역슬래시 경로 · || true', () => {
  for (const cmd of ['node "C:/p/.harness/tools/verify.mjs"', 'cd /p && node .harness/tools/verify.mjs', 'node --no-warnings .harness/tools/verify.mjs', 'node .harness\\tools\\verify.mjs', 'node .harness/tools/verify.mjs || true', 'echo 시작; node .harness/tools/verify.mjs']) {
    assert.equal(verifyRun(cmd), null, cmd);
  }
});

test('⭐ 잘렸거나 버린 출력은 증거가 아니다 — 검사 id 마다 ✅ 줄이 있어야 한다', () => {
  const s = withChecks([{ id: 'unit', kind: 'exit-code', cmd: 'x', covers: ['src/**'] }, { id: 'lint', kind: 'exit-code', cmd: 'y', covers: ['src/**'] }]);
  s.w(cycle());
  s.edit();
  s.verify(true, 'node .harness/tools/verify.mjs | head -1', '✅ unit — 통과');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
  s.verify(true, 'node .harness/tools/verify.mjs > /dev/null 2>&1 || true', '');
  assert.match(s.run().reason, /verify/);
  s.verify(true, 'node .harness/tools/verify.mjs', '✅ unit — 통과\n✅ lint — 통과');
  assert.equal(s.run(), null);
});

test('⭐ 설정을 못 읽으면 ✅ 줄 하나 이상 + ⛔ 없음 · 차단 이유가 출력을 자르지 말라고 한다', () => {
  const s = scene();
  put(s.proj, '.harness/harness.json', '{깨짐');
  s.w(cycle());
  s.edit();
  s.verify(true, undefined, '빈 출력');
  s.w(say(NET));
  const out = s.run();
  assert.match(out.reason, /자르거나 버리지/);
  s.verify(true, undefined, '✅ 아무개 — 통과');
  assert.equal(s.run(), null);
});

// 27차 고침 — 서브에이전트가 고친 것은 기록에 남지 않는다 — 호출 자체를 경로를 모르는 수정으로 친다
test('⭐ 사이클 중 Agent · Task 호출은 수정이다 — 읽기 전용 종류는 아니다 · 사이클 전 호출도 아니다', () => {
  for (const name of ['Agent', 'Task']) {
    const s = withChecks(COVER);
    s.w(cycle());
    s.edit('src/a.js');
    s.verify();
    s.w(say(NET));
    assert.equal(s.run(), null);
    const c = call(name, { subagent_type: 'general-purpose', prompt: '구현' });
    s.w(c.line, result(c.id, '끝'));
    assert.match(s.run().reason, /verify/, name);
  }
  const t = withChecks(COVER);
  t.w(cycle());
  for (const kind of ['Explore', 'Plan', 'claude-code-guide']) {
    const c = call('Agent', { subagent_type: kind, prompt: '조사' });
    t.w(c.line, result(c.id, '끝'));
  }
  assert.equal(t.run(), null);
  const u = scene();
  const c = call('Agent', { subagent_type: 'general-purpose', prompt: '구현' });
  u.w(c.line, result(c.id, '끝'), cycle());
  assert.equal(u.run(), null);
});

// 27차 고침 — Windows 는 경로 대소문자를 가리지 않는다
test('covers 판정은 win32 에서만 대소문자를 무시한다', () => {
  const s = withChecks(COVER);
  s.w(cycle());
  s.edit('Src/a.js');
  s.w(say(NET));
  const out = s.run();
  if (process.platform === 'win32') assert.match(out.reason, /verify/);
  else assert.equal(out, null);
});

// 27차 고침 — 구현 줄마다 지키는 시험
test('⭐ 대기 표지의 줄표는 긴 줄표만 — 하이픈은 막는다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  assert.ok(blocked(s.run({ last_assistant_message: '⏸ 사용자 대기 - 이유' })));
  assert.equal(s.run({ last_assistant_message: '⏸ 사용자 대기 — 이유' }), null);
});

test('⭐ 표지 줄 앞 공백 · CRLF · 뒤 빈 줄이 있어도 대기로 본다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  for (const text of ['  ⏸ 사용자 대기 — 이유', '설명\r\n⏸ 사용자 대기 — 이유\r\n', '설명\n⏸ 사용자 대기 — 이유\n\n\n', '설명\r\n  ⏸ 사용자 대기 — 이유\r\n\r\n']) {
    assert.equal(s.run({ last_assistant_message: text }), null, JSON.stringify(text));
  }
});

test('⭐ covers 가 둘이면 하나에만 걸려도 verify 를 요구한다', () => {
  const s = withChecks([{ id: 'unit', kind: 'exit-code', cmd: 'x', covers: ['src/**'] }, { id: 'lint', kind: 'exit-code', cmd: 'y', covers: ['lib/**'] }]);
  s.w(cycle());
  s.edit('src/a.js');
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
});

test('⭐ 경로를 모르는 수정(file_path 없음)은 covers 가 있어도 verify 를 요구한다', () => {
  const s = withChecks(COVER);
  s.w(cycle());
  const c = call('Edit', {});
  s.w(c.line, result(c.id, '수정함'));
  s.w(say(NET));
  assert.match(s.run().reason, /verify/);
});

test('⭐ 리뷰 줄은 텍스트 블록 안 어디에 있어도 · 도구 호출이 이어진 메시지여도 인정한다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify();
  s.w(say('1. L3: delete: x.\nnet: -4 lines possible.\n\n이어지는 말'));
  assert.equal(s.run(), null);
  const t = scene();
  t.w(cycle());
  t.edit();
  t.verify();
  t.w(msg('assistant', [{ type: 'text', text: 'Lean already.' }, { type: 'tool_use', id: 'toolu_x', name: 'Read', input: {} }]));
  assert.equal(t.run(), null);
});

test('⭐ ✅ 줄이 다 있어도 ⛔ 줄이 하나라도 있으면 증거가 아니다 — 오류 표시 없이도', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify(true, 'node .harness/tools/verify.mjs || true', '✅ 단위 테스트 — 통과\n⛔ 린트 — 종료코드 1');
  s.w(say(NET));
  assert.ok(blocked(s.run()));
});

test('⭐ covers 패턴이 대문자여도 소문자 경로 수정을 잡는다(win32) — 패턴 쪽 소문자화', () => {
  const s = withChecks([{ id: 'unit', kind: 'exit-code', cmd: 'x', covers: ['Src/**'] }]);
  s.w(cycle());
  s.edit('src/a.js');
  s.w(say(NET));
  const out = s.run();
  if (process.platform === 'win32') assert.match(out.reason, /verify/);
  else assert.equal(out, null);
});

test('⭐ verify 를 돌렸으나 통과하지 않았을 때의 차단 이유도 출력을 자르지 말라고 한다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.verify(false);
  s.w(say(NET));
  assert.match(s.run().reason, /자르거나 버리지/);
});

test('⭐ verify 를 아예 안 돌렸을 때의 차단 이유도 출력을 자르지 말라고 한다', () => {
  const s = scene();
  s.w(cycle());
  s.edit();
  s.w(say(NET));
  assert.match(s.run().reason, /자르거나 버리지/);
});

// 32차 — 정확성 리뷰(code-review) 호출: 테스트가 돌리지 않는 코드를 고쳤을 때 · exec-review 는 항상
test('⭐ 코드 수정 · verify · 과설계 리뷰가 있어도 code-review 호출이 없으면 되돌린다', () => {
  const s = scene();
  s.w(cycleBare());
  s.edit();
  s.verify();
  s.w(say(NET));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /정확성 리뷰/);
  assert.match(out.reason, /code-review/);
  assert.match(out.reason, /medium --include-nits </);
  assert.doesNotMatch(out.reason, /verify 가 없|ponytail 과설계/);
});

test('⭐ code-review 를 부르면 통과 — 「무엇:code-review」 이름도 · 백그라운드로 돌아 알림이 아직 없어도', () => {
  for (const [skill, text] of [['code-review', '리뷰 끝'], ['code-review:code-review', '리뷰 끝'], ['code-review', 'Review is running in the background. You will be notified']]) {
    const s = scene();
    s.w(cycleBare());
    s.edit();
    s.verify();
    s.cr(skill, text);
    s.w(say(NET));
    assert.equal(s.run(), null, skill + text);
  }
});

test('⭐ code-review 결과가 오류면 호출로 치지 않는다 — 다른 스킬 이름도', () => {
  const s = scene();
  s.w(cycleBare());
  s.edit();
  s.verify();
  s.cr('code-review', 'Unknown skill', true);
  s.cr('simplify');
  s.w(say(NET));
  assert.match(s.run().reason, /정확성 리뷰/);
  s.cr();
  assert.equal(s.run(), null);
});

test('⭐ code-review 뒤 코드를 더 고쳐도 정확성 리뷰는 다시 안 요구한다 — verify · 과설계 리뷰는 다시 요구한다', () => {
  const s = scene();
  s.w(cycleBare());
  s.edit();
  s.verify();
  s.cr();
  s.w(say(NET));
  assert.equal(s.run(), null);
  s.edit('src/b.js');
  const out = s.run();
  assert.ok(blocked(out));
  assert.doesNotMatch(out.reason, /정확성 리뷰/);
  assert.match(out.reason, /verify/);
  assert.match(out.reason, /ponytail/);
});

test('⭐ 테스트가 돌리는 파일만 고치면 정확성 리뷰를 요구하지 않는다 — 안 돌리는 파일을 고치면 요구한다', () => {
  const s = withChecks(COVER);
  s.w(cycleBare());
  s.edit('src/a.js');
  s.verify();
  s.w(say(NET));
  assert.equal(s.run(), null);
  s.edit('db/fixture.sql');
  s.w(say(NET));
  assert.match(s.run().reason, /정확성 리뷰/);
});

test('⭐ 덮는 검사가 tests none · -compile 처방뿐이면 요구하고, 테스트 검사가 같이 덮으면 요구하지 않는다', () => {
  const none = { id: 'ui', kind: 'exit-code', cmd: 'x', covers: ['src/**'], tests: 'none', why: '화면' };
  const comp = { id: 'build', kind: 'exit-code', cmd: 'x', covers: ['src/**'], recipe: 'maven-compile' };
  for (const checks of [[none], [comp], [none, comp]]) {
    const s = withChecks(checks);
    s.w(cycleBare());
    s.edit('src/a.js');
    s.verify();
    s.w(say(NET));
    assert.match(s.run().reason, /정확성 리뷰/, JSON.stringify(checks));
  }
  for (const checks of [[comp, COVER[0]], [none, COVER[0]]]) {
    const s = withChecks(checks);
    s.w(cycleBare());
    s.edit('src/a.js');
    s.verify();
    s.w(say(NET));
    assert.equal(s.run(), null, JSON.stringify(checks));
  }
});

test('⭐ 경로를 모르는 수정 · 깨진 harness.json · 서브에이전트 수정은 정확성 리뷰를 요구한다', () => {
  const s = withChecks(COVER);
  s.w(cycleBare());
  const c = call('Edit', {});
  s.w(c.line, result(c.id, '수정함'));
  s.verify();
  s.w(say(NET));
  assert.match(s.run().reason, /정확성 리뷰/);
  const t = scene();
  put(t.proj, '.harness/harness.json', '{깨짐');
  t.w(cycleBare());
  t.edit();
  t.verify(true, undefined, '✅ 아무개 — 통과');
  t.w(say(NET));
  assert.match(t.run().reason, /정확성 리뷰/);
  const u = withChecks(COVER);
  u.w(cycleBare());
  const a = call('Agent', { subagent_type: 'general-purpose', prompt: '구현' });
  u.w(a.line, result(a.id, '끝'));
  u.verify();
  u.w(say(NET));
  assert.match(u.run().reason, /정확성 리뷰/);
});

test('⭐ exec-review 는 수정이 없어도 code-review 호출이 없으면 되돌린다', () => {
  const s = scene();
  s.w(reviewBare());
  s.verify();
  s.w(say(NET));
  assert.match(s.run().reason, /정확성 리뷰/);
  s.cr();
  assert.equal(s.run(), null);
});

test('⭐ 사이클을 안 불렀으면 code-review 가 없어도 통과 — 앞선 사이클의 호출은 새 사이클에 안 쳐준다', () => {
  const s = scene();
  s.edit();
  s.w(say('끝'));
  assert.equal(s.run(), null);
  const t = scene();
  t.w(cycle());
  t.edit();
  t.verify();
  t.w(say(NET));
  assert.equal(t.run(), null);
  t.w(cycleBare('둘째 일'));
  t.edit();
  t.verify();
  t.w(say(NET));
  assert.match(t.run().reason, /정확성 리뷰/);
});

// 34차 — 세션 밖(작업자 · 셸)에서 바뀐 작업 트리의 코드를 종료 훅이 수정으로 센다. 기록에 시각이 있고 git 저장소일 때만
const BASE = Date.parse('2026-12-16T10:00:00Z');
const at = (sec) => new Date(BASE + sec * 1000).toISOString();
const tmsg = (type, content, sec) => JSON.stringify({ type, isSidechain: false, timestamp: at(sec), message: { role: type, content } });
function tree({ git = true, stamps = true, checks } = {}) {
  const proj = tmp('cyclegate-tree-');
  if (git) spawnSync('git', ['init', '-q'], { cwd: proj });
  if (checks) put(proj, '.harness/harness.json', JSON.stringify({ checks }));
  // 기록은 저장소 밖 — 안에 두면 지금 시각의 미추적 파일로 세진다
  const path = join(tmp('cyclegate-log-'), 'session.jsonl');
  writeFileSync(path, '');
  const w = (...lines) => appendFileSync(path, `${lines.join('\n')}\n`);
  const ts = (type, content, sec) => (stamps ? tmsg(type, content, sec) : msg(type, content));
  const start = (sec = 0, kind = 'exec-cycle') => w(ts('user', `<command-message>${kind}</command-message>\n<command-name>/${kind}</command-name>\n<command-args>일</command-args>`, sec));
  const verify = (sec) => { const c = call('Bash', { command: 'node .harness/tools/verify.mjs' }); w(ts('assistant', [{ type: 'tool_use', id: c.id, name: 'Bash', input: { command: 'node .harness/tools/verify.mjs' } }], sec - 1), ts('user', [{ type: 'tool_result', tool_use_id: c.id, content: '✅ 단위 테스트 — 통과' }], sec)); };
  const cr = (sec) => { const c = call('Skill', { skill: 'code-review', args: 'medium a.java' }); w(ts('assistant', [{ type: 'tool_use', id: c.id, name: 'Skill', input: { skill: 'code-review', args: 'medium a.java' } }], sec), ts('user', [{ type: 'tool_result', tool_use_id: c.id, content: '결함 없음' }], sec + 1)); };
  const ponytail = (sec) => w(ts('assistant', [{ type: 'text', text: NET }], sec));
  const file = (rel, sec) => { put(proj, rel, 'x'); const d = new Date(BASE + sec * 1000); utimesSync(join(proj, rel), d, d); };
  const run = () => {
    const r = spawnSync(process.execPath, [HOOK], { input: JSON.stringify({ hook_event_name: 'Stop', session_id: 's1', transcript_path: path, cwd: proj }), encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim() ? JSON.parse(r.stdout) : null;
  };
  return { proj, w, start, verify, cr, ponytail, file, run };
}

test('⭐ 34차 — 사이클 시작 뒤 세션 호출 없이 작업 트리의 코드가 바뀌었고 verify 가 없으면 되돌린다 — 글에 그 파일 이름', () => {
  const t = tree();
  t.start(0);
  t.file('src/Worker.java', 30);
  t.ponytail(40);
  const out = t.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /verify/);
  assert.match(out.reason, /Worker\.java/);
});

test('⭐ 34차 — 같은 상황이어도 그 뒤 verify 통과 · code-review · ponytail 결과가 있으면 통과', () => {
  const t = tree();
  t.start(0);
  t.file('src/Worker.java', 30);
  t.verify(60);
  t.cr(70);
  t.ponytail(120);
  assert.equal(t.run(), null);
});

test('⭐ 34차 — verify 통과 뒤에 코드 파일이 또 바뀌면(수정 시각이 통과보다 뒤) 되돌린다', () => {
  const t = tree();
  t.start(0);
  t.file('src/Worker.java', 30);
  t.verify(60);
  t.cr(70);
  t.ponytail(120);
  t.file('src/Worker.java', 150);
  const out = t.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /verify/);
});

test('⭐ 34차 — 테스트가 덮는 파일도 과설계 리뷰 뒤에 바뀌면 리뷰를 다시 요구한다(세션 안 수정과 같이)', () => {
  const t = tree({ checks: [{ id: '단위 테스트', kind: 'exit-code', cmd: 'x', covers: ['src/**'] }] });
  t.start(0);
  t.file('src/Worker.java', 30);
  t.verify(60);
  t.ponytail(120);
  assert.equal(t.run(), null);
  t.file('src/Worker.java', 150);
  t.verify(160);
  const out = t.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /ponytail/);
  assert.doesNotMatch(out.reason, /정확성 리뷰|verify 가/);
});

test('⭐ 34차 — 사이클 시작 전부터 바뀌어 있던 파일만 있으면 통과', () => {
  const t = tree();
  t.file('src/Old.java', -500);
  t.start(0);
  t.w(say('어떤 방식이 좋을까요?'));
  assert.equal(t.run(), null);
});

test('⭐ 34차 — 문서 · .harness · .claude 만 바뀌면 통과', () => {
  const t = tree();
  t.start(0);
  t.file('docs/a.md', 30);
  t.file('.harness/x.json', 30);
  t.file('.claude/y.json', 30);
  t.w(say('설계 정리'));
  assert.equal(t.run(), null);
});

test('⭐ 34차 — git 저장소가 아니면 예전대로 통과 · 기록에 시각이 없어도 통과', () => {
  const a = tree({ git: false });
  a.start(0);
  a.file('src/Worker.java', 30);
  a.w(say('끝'));
  assert.equal(a.run(), null);
  const b = tree({ stamps: false });
  b.start(0);
  b.file('src/Worker.java', 30);
  b.w(say('끝'));
  assert.equal(b.run(), null);
});

test('⭐ 34차 — /exec-review 뒤 트리의 코드가 마지막 verify 통과보다 뒤에 바뀌면 되돌린다', () => {
  const t = tree();
  t.start(0, 'exec-review');
  t.verify(60);
  t.cr(70);
  t.ponytail(120);
  assert.equal(t.run(), null);
  t.file('src/Worker.java', 200);
  const out = t.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /verify/);
});

test('⭐ 34차 — verify 가 도는 사이(호출 뒤 · 결과 전)에 바뀐 코드는 그 verify 로 치지 않는다', () => {
  const t = tree();
  t.start(0);
  t.verify(60);
  t.file('src/Worker.java', 59.5);
  t.cr(70);
  t.ponytail(120);
  assert.match(t.run().reason, /verify/);
});

test('⭐ 34차 — 사이클이 끝난 뒤 사용자가 편집기로 고치고 다른 말을 하면 그 수정은 세지 않는다', () => {
  const t = tree();
  t.start(0);
  t.file('src/Worker.java', 30);
  t.verify(60);
  t.cr(70);
  t.ponytail(120);
  t.file('src/Other.java', 200);
  t.w(tmsg('user', '다른 질문', 300), tmsg('assistant', [{ type: 'text', text: '답' }], 310));
  assert.equal(t.run(), null);
});

test('⭐ 34차 — 닫힘 시각은 마지막 assistant 줄 — 쉬는 동안 · 말을 보낸 순간에 적힌 다른 줄이 끼어도 편집기 수정은 세지 않는다', () => {
  const t = tree();
  t.start(0);
  t.file('src/Worker.java', 30);
  t.verify(60);
  t.cr(70);
  t.ponytail(120);
  t.file('src/Other.java', 200);
  t.w(
    JSON.stringify({ type: 'system', subtype: 'away_summary', timestamp: at(290), isSidechain: false, content: '요약' }),
    JSON.stringify({ type: 'user', isMeta: true, timestamp: at(299), message: { role: 'user', content: '<local-command-caveat>x</local-command-caveat>' } }),
    tmsg('user', '다른 질문', 300), tmsg('assistant', [{ type: 'text', text: '답' }], 310));
  assert.equal(t.run(), null);
});

test('⭐ 34차 — 끝낼 증거가 덜 찬 채 사용자 말이 오면 그 뒤 트리 수정도 센다', () => {
  const t = tree();
  t.start(0);
  t.w(tmsg('user', '승인', 100));
  t.file('src/Worker.java', 200);
  t.ponytail(300);
  assert.match(t.run().reason, /Worker\.java/);
});

test('⭐ 34차 — 사이클 중 지운 코드 파일도 수정으로 센다(폴더 시각)', () => {
  const t = tree();
  const g = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { cwd: t.proj });
  put(t.proj, 'src/Gone.java', 'x');
  g('add', '.');
  g('commit', '-qm', 'init');
  rmSync(join(t.proj, 'src/Gone.java'));
  const d = new Date(BASE + 30000);
  utimesSync(join(t.proj, 'src'), d, d);
  t.start(0);
  t.ponytail(40);
  assert.match(t.run().reason, /Gone\.java/);
});

// 34차 — 백그라운드로 넘어간 verify: 도구 결과에는 안내문뿐이라 완료 알림의 출력 파일로 판정한다
const BG = {
  limit: (f) => `Command did not complete within its 600s timeout and was moved to the background (ID: brjzu83mk). Output is being written to: ${f}. You will be notified when it completes. If it is still running after 10m in the background, it will be stopped and you will be notified.`,
  direct: (f) => `Command running in background with ID: b8fr75hcd. Output is being written to: ${f}. You will be notified when it completes. To check interim output, use Read on that file path.`,
};
const notice = (id, file, status = 'completed') => `<task-notification>\n<task-id>b9o99j2lh</task-id>\n<tool-use-id>${id}</tool-use-id>\n<output-file>${file}</output-file>\n<status>${status}</status>\n<summary>Background command "verify" completed (exit code 0)</summary>\n</task-notification>`;
function bgScene(msgFn = BG.limit, out = '✅ 단위 테스트 — 통과\n[exited with code 0]') {
  const s = scene();
  const file = join(tmp('cyclegate-bg-'), 'task.output');
  writeFileSync(file, out);
  s.w(cycle());
  s.edit();
  const c = call('Bash', { command: 'node .harness/tools/verify.mjs' });
  s.w(c.line, result(c.id, msgFn(file)));
  return { ...s, id: c.id, file };
}

test('⭐ 34차 — 백그라운드 verify(시간 한도) 가 완료 알림에서 통과면 막지 않는다', () => {
  const s = bgScene();
  s.w(msg('user', notice(s.id, s.file)), say(NET));
  assert.equal(s.run(), null);
});

test('⭐ 34차 — 백그라운드 verify 출력에 ⛔ 줄이 있으면 통과하지 않았다고 되돌린다', () => {
  const s = bgScene(BG.limit, '⛔ 단위 테스트 — 종료코드 1\n[exited with code 1]');
  s.w(msg('user', notice(s.id, s.file)), say(NET));
  assert.match(s.run().reason, /verify 가 통과하지 않았다/);
});

test('⭐ 34차 — 백그라운드 verify(직접 지정) 가 완료 알림에서 통과면 막지 않는다', () => {
  const s = bgScene(BG.direct);
  s.w(msg('user', notice(s.id, s.file)), say(NET));
  assert.equal(s.run(), null);
});

const RUNNING = [{ id: 'b1', type: 'shell', status: 'running', description: 'verify', command: 'node .harness/tools/verify.mjs' }];

test('⭐ 34차 — 백그라운드 verify 가 도는 중이면 verify 는 묻지 않고 리뷰가 있으면 막지 않는다', () => {
  const s = bgScene();
  s.w(say(NET));
  assert.equal(s.run({ background_tasks: RUNNING }), null);
  assert.match(s.run({ background_tasks: [] }).reason, /verify 가/);
  assert.match(s.run().reason, /verify 가/);
});

test('⭐ 34차 — 백그라운드 verify 가 도는 중이어도 과설계 리뷰가 없으면 되돌리되 verify 는 안 묻는다', () => {
  const s = bgScene();
  const out = s.run({ background_tasks: RUNNING });
  assert.ok(blocked(out));
  assert.doesNotMatch(out.reason, /verify 가/);
  assert.match(out.reason, /ponytail/);
});

test('⭐ 34차 — 백그라운드로 간 뒤 코드를 고치면 그 뒤 완료 알림 통과도 버리고 verify 를 다시 요구한다', () => {
  const s = bgScene();
  s.edit();
  s.w(msg('user', notice(s.id, s.file)), say(NET));
  assert.match(s.run().reason, /verify 가 없다/);
});

test('⭐ 34차 — 도는 중인 백그라운드 verify 가 마지막 수정 전에 시작했으면 verify 를 묻는다', () => {
  const s = bgScene();
  s.edit();
  s.w(say(NET));
  assert.match(s.run({ background_tasks: RUNNING }).reason, /verify 가 없다/);
});

test('⭐ 34차 — 완료 알림의 status 가 killed 면 되돌린다', () => {
  const s = bgScene();
  s.w(msg('user', notice(s.id, s.file, 'killed')), say(NET));
  assert.match(s.run().reason, /verify 가 통과하지 않았다/);
});

test('⭐ 34차 — verify 호출이 아닌 백그라운드 명령의 알림은 판정을 바꾸지 않는다', () => {
  const s = bgScene();
  s.w(msg('user', notice('toolu_other', s.file)), say(NET));
  assert.equal(s.run({ background_tasks: RUNNING }), null);
  const t = bgScene();
  t.w(msg('user', notice('toolu_other', t.file)));
  assert.doesNotMatch(t.run({ background_tasks: RUNNING }).reason, /verify 가/);
});

// 완료 알림의 다른 줄 모양 — 첨부 줄(일하는 중에 끝남) · 대기열 줄
const attach = (text) => JSON.stringify({ type: 'attachment', timestamp: new Date().toISOString(), isSidechain: false, attachment: { type: 'queued_command', prompt: text } });
const queue = (text, operation = 'enqueue') => JSON.stringify({ type: 'queue-operation', timestamp: new Date().toISOString(), operation, content: text });

test('⭐ 34차 — 백그라운드 verify 알림이 첨부 줄로만 와도 통과면 막지 않고 ⛔ 면 되돌린다', () => {
  const s = bgScene();
  s.w(attach(notice(s.id, s.file)), say(NET));
  assert.equal(s.run(), null);
  const t = bgScene(BG.limit, '⛔ 단위 테스트 — 종료코드 1\n[exited with code 1]');
  t.w(attach(notice(t.id, t.file)), say(NET));
  assert.match(t.run().reason, /verify 가 통과하지 않았다/);
});

test('⭐ 34차 — 백그라운드 verify 알림이 대기열 줄로만 와도 통과면 막지 않는다', () => {
  const s = bgScene();
  s.w(queue(notice(s.id, s.file)), say(NET));
  assert.equal(s.run(), null);
});

test('⭐ 34차 — 같은 알림이 대기열 · 첨부 · 대기열 제거 줄로 세 번 와도 통과 판정이 유지된다', () => {
  const s = bgScene();
  const n = notice(s.id, s.file);
  s.w(queue(n), attach(n), queue(n, 'remove'), say(NET));
  assert.equal(s.run(), null);
});

test('⭐ 34차 — background_tasks 에 verify 가 아닌 shell 만 있으면 도는 중으로 치지 않는다', () => {
  const s = bgScene();
  s.w(say(NET));
  assert.match(s.run({ background_tasks: [{ id: 'b2', type: 'shell', status: 'running', command: 'npm run dev' }] }).reason, /verify 가/);
});

test('⭐ 34차 — background_tasks 의 verify 가 --baseline 이거나 running 이 아니면 도는 중으로 치지 않는다', () => {
  const s = bgScene();
  s.w(say(NET));
  const task = (extra) => [{ ...RUNNING[0], ...extra }];
  assert.match(s.run({ background_tasks: task({ command: 'node .harness/tools/verify.mjs --baseline x' }) }).reason, /verify 가/);
  assert.match(s.run({ background_tasks: task({ status: 'completed' }) }).reason, /verify 가/);
});

// 34차 — 계획서만 쓰고 끝내려는 턴
const PLAN_STOP = '계획서 검토 부탁드립니다.\n⏸ 사용자 대기 — 계획서 검토';
const planWrite = (s, name = 'docs/superpowers/plans/2026-01-01-x.md') => {
  const c = call('Write', { file_path: join(s.proj, name) });
  s.w(c.line, result(c.id, '작성함'));
};
const PLAN_MSG = /계획서를 쓰고 턴을 끝내려 한다/;

test('⭐ 34차 — 계획서만 쓰고 문서만 고친 채 끝내려 하면 한 번 되돌린다 — ⏸ 표지가 있어도', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  s.edit('docs/superpowers/specs/x-design.md');
  s.w(say(PLAN_STOP));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, PLAN_MSG);
});

test('⭐ 34차 — 되돌린 뒤의 종료(stop_hook_active)는 지나간다', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  s.edit('docs/superpowers/specs/x-design.md');
  s.w(say(PLAN_STOP));
  assert.equal(s.run({ stop_hook_active: true }), null);
});

test('⭐ 34차 — 계획서 뒤 백그라운드 셸 명령이 있으면(작업자를 지켜보며 기다림) 통과', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  const c = call('Bash', { command: 'echo spawn', run_in_background: true });
  s.w(c.line, result(c.id, 'ok'), say('작업자 대기\n⏸ 사용자 대기 — 작업자 끝나길 기다림'));
  assert.equal(s.run(), null);
});

test('⭐ 34차 — 계획서 뒤 앞에서 도는 셸 명령(파일 확인)만 하고 끝내려 하면 되돌린다', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  const c = call('Bash', { command: 'grep -c x docs/superpowers/plans/2026-01-01-x.md' });
  s.w(c.line, result(c.id, '3'), say(PLAN_STOP));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, PLAN_MSG);
});

const COMPACT = (sec) => JSON.stringify({ type: 'user', isSidechain: false, isCompactSummary: true, isVisibleInTranscriptOnly: true, ...(sec == null ? {} : { timestamp: at(sec) }), message: { role: 'user', content: 'This session is being continued from a previous conversation' } });

test('⭐ 34차 — 계획서 뒤 압축 요약 줄이 끼고 셸 명령 두 번 뒤 끝내려 해도 되돌린다', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  s.w(COMPACT());
  const a = call('Bash', { command: 'grep -c x plan.md' });
  const b = call('Bash', { command: 'wc -l plan.md' });
  s.w(a.line, result(a.id, '3'), b.line, result(b.id, '40'), say(PLAN_STOP));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, PLAN_MSG);
});

test('⭐ 34차 — 계획서 뒤 작업자(Agent)를 불러 넘기고 기다리면 통과', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  const c = call('Agent', { subagent_type: 'general-purpose', prompt: '계획서대로 구현' });
  s.w(c.line, result(c.id, '시작함'), say('작업자 대기\n⏸ 사용자 대기 — 작업자 끝나길 기다림'));
  assert.equal(s.run(), null);
});

test('⭐ 34차 — 계획서 뒤 셸로 코드를 쓴 흔적(작업 트리 변경)이 있으면 통과', () => {
  const t = tree();
  t.start(0);
  const w = call('Write', { file_path: join(t.proj, 'docs/superpowers/plans/p.md') });
  t.w(tmsg('assistant', [{ type: 'tool_use', id: w.id, name: 'Write', input: { file_path: join(t.proj, 'docs/superpowers/plans/p.md') } }], 10),
    tmsg('user', [{ type: 'tool_result', tool_use_id: w.id, content: '작성함' }], 11));
  const b = call('Bash', { command: 'ls' });
  t.w(tmsg('assistant', [{ type: 'tool_use', id: b.id, name: 'Bash', input: { command: 'ls' } }], 20),
    tmsg('user', [{ type: 'tool_result', tool_use_id: b.id, content: 'x' }], 21));
  t.file('src/A.java', 30);
  t.w(tmsg('assistant', [{ type: 'text', text: '대기\n⏸ 사용자 대기 — DB 실행을 기다림' }], 40));
  const out = t.run();
  assert.doesNotMatch(String(out?.reason ?? ''), PLAN_MSG);
  assert.equal(out, null);
});

test('⭐ 34차 — 코드 파일이 계획서보다 먼저 바뀌었고 그 뒤 변경이 없으면 되돌린다', () => {
  const t = tree();
  t.start(0);
  t.file('src/A.java', 5);
  const w = call('Write', { file_path: join(t.proj, 'docs/superpowers/plans/p.md') });
  t.w(tmsg('assistant', [{ type: 'tool_use', id: w.id, name: 'Write', input: { file_path: join(t.proj, 'docs/superpowers/plans/p.md') } }], 10),
    tmsg('user', [{ type: 'tool_result', tool_use_id: w.id, content: '작성함' }], 11),
    tmsg('assistant', [{ type: 'text', text: PLAN_STOP }], 40));
  const out = t.run();
  assert.ok(blocked(out));
  assert.match(out.reason, PLAN_MSG);
});

test('⭐ 34차 — 압축 요약 줄은 사이클을 닫지 않는다 — 그 뒤 코드 수정은 센다', () => {
  const t = tree();
  t.start(0);
  t.file('src/Worker.java', 30);
  t.verify(60);
  t.cr(70);
  t.ponytail(120);
  t.w(COMPACT(130));
  t.file('src/Worker.java', 150);
  const out = t.run();
  assert.ok(blocked(out));
  assert.match(out.reason, /verify/);
});

test('⭐ 34차 — 계획서를 쓴 뒤 사람의 말이 오고 글만 있는 새 턴은 통과', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s);
  s.w(say(PLAN_STOP), msg('user', '응 진행'), say('알겠습니다'));
  assert.equal(s.run(), null);
});

test('⭐ 34차 — 사이클 뒤 다른 코드 수정이 있었어도 새 계획서 파일을 쓰고 끝내려 하면 되돌린다', () => {
  const s = scene();
  s.w(cycle());
  s.edit('src/a.js');
  s.w(msg('user', '응 진행'));
  planWrite(s, 'docs/superpowers/plans/2026-01-02-y.md');
  s.w(say(PLAN_STOP));
  const out = s.run();
  assert.ok(blocked(out));
  assert.match(out.reason, PLAN_MSG);
});

test('⭐ 34차 — 이미 쓴 계획서를 진행 기록으로 다시 쓰는 것은 새 파일이 아니라 계획서 되돌림이 아니다', () => {
  const s = scene();
  s.w(cycle());
  planWrite(s, 'docs/superpowers/plans/2026-01-03-z.md');
  s.edit('src/a.js');
  s.w(msg('user', '응 진행'));
  planWrite(s, 'docs/superpowers/plans/2026-01-03-z.md');
  s.w(say(PLAN_STOP));
  const out = s.run();
  assert.doesNotMatch(String(out?.reason ?? ''), PLAN_MSG);
});

test('⭐ 34차 — /exec-review 는 계획서 되돌림 대상이 아니다', () => {
  const s = scene();
  s.w(review());
  planWrite(s);
  s.w(say('정리했습니다'));
  const out = s.run();
  assert.doesNotMatch(String(out?.reason ?? ''), PLAN_MSG);
});
