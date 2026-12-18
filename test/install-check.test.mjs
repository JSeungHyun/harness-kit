import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, writeFileSync, readFileSync, readdirSync, statSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { target, put, repoFile, tmp, kitRepo } from './scene.mjs';
import { applyMode } from '../tools/install-mode.mjs';
import { checkInstall, checkAll, custom } from '../tools/install-check.mjs';
import { partOf } from '../lib/parts.mjs';
import { applyPolicy } from '../tools/policy-apply.mjs';
import { upgrade } from '../tools/upgrade.mjs';

const KIT = fileURLToPath(new URL('..', import.meta.url));
const TOOL = join(KIT, 'tools', 'install-check.mjs');
const HEAD = execFileSync('git', ['-C', KIT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const pin = (name) => JSON.parse(repoFile('.claude-plugin/marketplace.json')).plugins.find((p) => p.name === name);
const STATE = { decisions: '.harness/state/decisions.md', lessons: '.harness/state/lessons.md' };
const fill = (s) => s.replaceAll('<decisions>', STATE.decisions).replaceAll('<lessons>', STATE.lessons)
  .replaceAll('<graph-tools>', '.harness/tools').replaceAll('<graph-rules>', '`.claude/rules/graph.md`');
const CHECK = { id: 't', cmd: 'node -e "0"', kind: 'exit-code', covers: ['src/**'], why: '시험용 명령 — 처방 밖' };

// ⑥ 은 PC 상태라 대상 밖이다 — 가짜 사용자 폴더에 고정 커밋에서 받은 리뷰 스킬을 둔다
function pc(skill = repoFile('templates/user-skills/ponytail-review/SKILL.md'), { superpowers = true, enabled = false } = {}) {
  const dir = tmp('claudecfg-');
  put(dir, 'skills/ponytail-review/SKILL.md', skill);
  // 사이클이 읽는 superpowers 스킬 — 설치 기록 + 스킬 파일(꺼 둔 상태가 기본)
  const installPath = join(dir, 'plugins/cache/harness-kit/superpowers');
  for (const s of ['brainstorming', 'writing-plans', 'executing-plans']) put(installPath, `skills/${s}/SKILL.md`, `${s}\n`);
  put(dir, 'plugins/installed_plugins.json', JSON.stringify({ version: 2, plugins: superpowers ? { 'superpowers@harness-kit': [{ scope: 'user', installPath, version: pin('superpowers').version }] } : {} }));
  if (enabled) put(dir, 'settings.json', JSON.stringify({ enabledPlugins: { 'superpowers@harness-kit': true } }));
  return dir;
}
process.env.CLAUDE_CONFIG_DIR = pc();
const PLUGINS = [{ id: 'superpowers@harness-kit', scope: 'user', enabled: false, version: pin('superpowers').version }];

// SETUP ②~⑥ 대로 얹은 대상 — 키트 판 그대로
function installed({ mode = 'local', profile = 'existing', checks = [CHECK], files = {}, state } = {}) {
  const dir = target({ profile, mode, ...(state ? { state } : {}), checks });
  for (const d of ['lib', 'tools', 'policy']) cpSync(join(KIT, d), join(dir, '.harness', d), { recursive: true });
  for (const [src, dst] of [['templates/rules/harness.md', '.claude/rules/harness.md'], ['templates/rules/graph.md', '.claude/rules/graph.md'], ['templates/skills/exec-cycle/SKILL.md', '.claude/skills/exec-cycle/SKILL.md'], ['templates/skills/exec-review/SKILL.md', '.claude/skills/exec-review/SKILL.md'], ['templates/skills/exec-edge/SKILL.md', '.claude/skills/exec-edge/SKILL.md'], ['templates/skills/exec-build/SKILL.md', '.claude/skills/exec-build/SKILL.md']]) {
    put(dir, dst, fill(repoFile(src)));
  }
  const local = mode !== 'share';
  put(dir, `.claude/${local ? 'settings.local.json' : 'settings.json'}`, JSON.stringify(applyPolicy({}, { local }).settings));
  put(dir, local ? 'CLAUDE.local.md' : 'CLAUDE.md', '# 지도\n');
  put(dir, '.harness/kit-commit', `${HEAD}\n`);
  for (const [rel, body] of Object.entries(files)) put(dir, rel, body);
  return dir;
}
const check = (dir, plugins = PLUGINS) => Object.fromEntries(checkInstall(dir, { plugins }).map((r) => [r.n, r]));
const bad = (rows) => Object.values(rows).filter((r) => !r.ok).map((r) => r.n);

test('⭐ 키트대로 얹은 대상은 ①~⑨ 모두 ✅ — 로컬 · 공유', () => {
  const local = check(installed());
  assert.deepEqual(Object.keys(local), ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨']);
  assert.deepEqual(bad(local), [], JSON.stringify(local, null, 1));
  assert.deepEqual(bad(check(shared())), []);
});

// 공유 설치는 git 저장소이고 install-mode share 를 거쳤다
function shared() {
  const dir = installed({ mode: 'share' });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  applyMode('share', dir);
  return dir;
}

test('⛔ 공유 설치인데 기록 파일이 merge=union 이 아니면 ⑤ 가 잡고 install-mode share 를 처방한다 — 로컬 설치는 보지 않는다 (18차)', () => {
  const dir = installed({ mode: 'share' });
  execFileSync('git', ['init', '-q'], { cwd: dir });
  const before = check(dir)['⑤'];
  assert.equal(before.ok, false);
  assert.match(before.observed, /merge=union.*install-mode\.mjs share/);
  applyMode('share', dir);
  assert.equal(check(dir)['⑤'].ok, true);
  const local = installed();
  execFileSync('git', ['init', '-q'], { cwd: local });
  assert.equal(check(local)['⑤'].ok, true);
});

test('다를 수 있는 것은 보지 않는다 — 그래프 데이터 · 장부 본문 · 기준선 · 검사 명령 · 지시 파일 본문 · 프로젝트가 더한 도구', () => {
  const dir = installed({ files: {
    '.harness/graph/requests.jsonl': `${JSON.stringify({ date: '2026-10-01', recorded: '2026-10-01', req: '주문 취소', terms: { 취소: 'order.cancel' } })}\n`,
    [STATE.lessons]: '# 교훈\n| L1 | 증상 | 원인 | 검증 부족 | |\n',
    '.harness/baseline/t.txt': 'a::b\n',
    'CLAUDE.local.md': '# 이 프로젝트의 지도\n- 빌드: <모듈>/gradlew\n',
    '.harness/tools/our-tool.mjs': '// 프로젝트 것',
  } });
  assert.deepEqual(bad(check(dir)), []);
});

test('⛔ ① 키트 도구가 키트 판과 다르거나 지운 도구가 남으면 — 줄바꿈만 다른 것은 같다', () => {
  const dir = installed({ files: { '.harness/tools/state-check.mjs': '// 지운 도구' } });
  writeFileSync(join(dir, '.harness/tools/verify.mjs'), '// 옛 판');
  writeFileSync(join(dir, '.harness/lib/config.mjs'), repoFile('lib/config.mjs').replace(/\r?\n/g, '\r\n'));
  const r = check(dir)['①'];
  assert.equal(r.ok, false);
  assert.match(r.observed, /verify\.mjs/);
  assert.match(r.observed, /state-check\.mjs/);
  assert.doesNotMatch(r.observed, /config\.mjs/);
});

test('⛔ ② 프로젝트가 고친 규칙은 ⛔ + 다른 줄 요약 — 옛 키트 판이면 갱신을, 고쳤으면 --own-rules 를 가리킨다', () => {
  const first = execFileSync('git', ['-C', KIT, 'rev-list', '--reverse', 'HEAD', '--', 'templates/rules/harness.md'], { encoding: 'utf8' }).split('\n')[0];
  const old = fill(execFileSync('git', ['-C', KIT, 'show', `${first}:templates/rules/harness.md`], { encoding: 'utf8' }));
  const mine = installed({ state: STATE, files: { '.claude/rules/harness.md': `${fill(repoFile('templates/rules/harness.md'))}\n- 이 프로젝트는 배포 전에 정확성 리뷰를 한 번 더 한다\n` } });
  const rows = check(mine);
  assert.equal(rows['②'].ok, false);
  assert.match(rows['②'].observed, /\+1 −0/);
  assert.match(rows['②'].observed, /정확성 리뷰를 한 번 더/);
  assert.match(rows['②'].observed, /--own-rules/);
  const outdated = check(installed({ state: STATE, files: { '.claude/rules/harness.md': old } }))['②'];
  assert.equal(outdated.ok, false);
  assert.match(outdated.observed, /옛 키트 판/);
});
test('⛔ ④ policy-apply 를 다시 돌리면 바뀌는 것이 있으면 — 빠진 권한 · 걷은 관문 훅의 옛 등록 · 지운 도구 allow', () => {
  const settings = applyPolicy({}, { local: true }).settings;
  settings.permissions.deny = settings.permissions.deny.slice(1);
  settings.permissions.allow.push('Bash(node .harness/tools/state-check.mjs)');
  settings.hooks = { Stop: [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.harness/tools/gate-hook.mjs"' }] }] };
  const r = check(installed({ files: { '.claude/settings.local.json': JSON.stringify(settings) } }))['④'];
  assert.equal(r.ok, false);
  assert.match(r.observed, /permissions\.deny/);
  assert.match(r.observed, /permissions\.allow/);
  assert.match(r.observed, /hooks\.Stop/);
});

test('④ 키트 정책을 받지 않은 설치(--only — 지시 파일이 권한을 정한 대상)는 그 모양대로 본다 · 키트 그래프 훅을 켠 설치는 그 훅도 본다', () => {
  const only = applyPolicy({ env: { PONYTAIL_DEFAULT_MODE: 'lite' } }, { local: true, only: true }).settings;
  const r = check(installed({ files: { '.claude/settings.local.json': JSON.stringify(only) } }))['④'];
  assert.equal(r.ok, true, r.observed);
  assert.match(r.observed, /키트 정책 없음/);
  const oldGraphHook = applyPolicy({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.harness/tools/graph-hook.mjs"' }] }] } }, { local: true }).settings;
  const g = check(installed({ files: { '.claude/settings.local.json': JSON.stringify(oldGraphHook) } }))['④'];
  assert.equal(g.ok, false);
  assert.match(g.observed, /hooks\.UserPromptSubmit/);
});

test('⛔ ⑤ harness.json — 빌드 · 테스트 단서가 있는데 covers 검사가 없으면 · 모드 값이 틀리면 · 장부는 요구하지 않는다(25차)', () => {
  const bare = check(installed({ checks: [{ id: 't', cmd: 'node -e "0"', kind: 'exit-code' }], files: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) } }))['⑤'];
  assert.equal(bare.ok, false);
  assert.match(bare.observed, /covers/);
  const dir = installed();
  writeFileSync(join(dir, '.harness/harness.json'), JSON.stringify({ profile: 'existing', mode: 'locale', checks: [CHECK] }));
  const r = check(dir)['⑤'];
  assert.equal(r.ok, false);
  assert.match(r.observed, /mode/);
  assert.doesNotMatch(r.observed, /장부/);
});

test('⛔ ⑥ PC — plugin-plan 이 낼 명령이 있으면 · 목록을 못 읽으면 · 사용자 스킬이 키트 판과 다르면', () => {
  const dir = installed();
  const old = check(dir, [{ ...PLUGINS[0], version: '6.1.1' }])['⑥'];
  assert.equal(old.ok, false);
  assert.match(old.observed, /claude plugin update superpowers@harness-kit/);
  assert.match(check(dir, null)['⑥'].observed, /목록을 읽지 못함/);
  const keep = process.env.CLAUDE_CONFIG_DIR;
  try {
    process.env.CLAUDE_CONFIG_DIR = pc('키트 판이 아닌 글\n');
    const stale = check(dir)['⑥'];
    assert.equal(stale.ok, false);
    assert.match(stale.observed, /--review-skill/);
  } finally { process.env.CLAUDE_CONFIG_DIR = keep; }
});

test('⛔ ⑦ AGENTS.md 가 있는데 Claude 지시 파일이 import 하지 않으면 — 공유는 커밋되는 CLAUDE.md 가 해야 한다', () => {
  assert.equal(check(installed({ files: { 'AGENTS.md': '# 지도' } }))['⑦'].ok, false);
  assert.equal(check(installed({ files: { 'AGENTS.md': '# 지도', 'CLAUDE.local.md': '@AGENTS.md\n' } }))['⑦'].ok, true);
  assert.equal(check(installed({ mode: 'share', files: { 'AGENTS.md': '# 지도', 'CLAUDE.local.md': '@AGENTS.md\n' } }))['⑦'].ok, false);
});

test('⛔ ⑧ 동작 — verify 가 실패하면', () => {
  const red = check(installed({ checks: [{ ...CHECK, cmd: 'node -e "process.exit(1)"' }] }))['⑧'];
  assert.equal(red.ok, false);
  assert.match(red.observed, /verify exit 1/);
  assert.doesNotMatch(red.observed, /관문 훅/);
});

test('⑧ 신규 대상의 첫 테스트 전 「실행된 테스트가 0개」는 정상이다 — 기존 대상은 ⛔', () => {
  // 테스트가 아직 없는 러너는 testcase 0개인 XML 을 쓴다
  const empty = 'node -e "require(\'fs\').mkdirSync(\'r\',{recursive:true});require(\'fs\').writeFileSync(\'r/j.xml\',\'<testsuites></testsuites>\')"';
  const junit = [{ id: 't', cmd: empty, kind: 'junit-xml', evidence: 'r', covers: ['src/**'] }];
  assert.equal(check(installed({ profile: 'new', checks: junit }))['⑧'].ok, true);
  assert.equal(check(installed({ profile: 'existing', checks: junit }))['⑧'].ok, false);
});

test('⛔ ⑨ 설치본이 기록한 키트 커밋이 없거나 키트의 지금 커밋과 다르면', () => {
  const none = installed();
  writeFileSync(join(none, '.harness/kit-commit'), '');
  assert.equal(check(none)['⑨'].ok, false);
  assert.match(check(installed({ files: { '.harness/kit-commit': `${'0'.repeat(40)}\n` } }))['⑨'].observed, /0000000/);
});

test('⛔ ⑨ 커밋 안 된 키트로 갱신한 설치(kit-commit <sha>-dirty) — 커밋 뒤 다시 갱신', () => {
  const r = check(installed({ files: { '.harness/kit-commit': `${HEAD}-dirty\n` } }))['⑨'];
  assert.equal(r.ok, false);
  assert.match(r.observed, /커밋 안 된 키트로 갱신됨 — 커밋 뒤 다시 갱신/);
});

test('⭐ ⑨ 설치본 커밋 뒤 키트가 내보내지 않는 것(문서)만 바꿨으면 ✅ — 내보내는 경로가 바뀌었거나 키트가 모르는 커밋이면 ⛔ · --all 도 같은 판정', () => {
  const kit = kitRepo();
  const root = tmp('installs-');
  const dir = join(root, 'a');
  cpSync(installed({ files: { '.harness/kit-commit': `${kit.sha}\n` } }), dir, { recursive: true });
  const env = { ...kit.env, CLAUDE_CONFIG_DIR: pc() };
  const run = (args) => spawnSync(process.execPath, [join(kit.dir, 'tools', 'install-check.mjs'), ...args], { encoding: 'utf8', env }).stdout;
  const nine = () => run([dir]).match(/^\| ⑨ \| .*$/m)?.[0] ?? '';
  const commit = (rel) => { put(kit.dir, rel, `${rel}\n`); kit.git('add', '-A'); kit.git('commit', '-q', '-m', rel); return kit.git('rev-parse', 'HEAD').trim(); };

  const docs = commit('docs/plan.md');
  assert.match(nine(), new RegExp(`설치본 ${kit.sha.slice(0, 7)} · 키트 ${docs.slice(0, 7)} \\(그 뒤 문서만 바뀜\\) \\| ✅ \\|$`));
  assert.match(run(['--all', root]), /^\| a \| .*그 뒤 문서만 바뀜.*\| ✅ \|$/m);

  writeFileSync(join(dir, '.harness/kit-commit'), `${'f'.repeat(40)}\n`);
  assert.match(nine(), /\| ⛔ \|$/);

  writeFileSync(join(dir, '.harness/kit-commit'), `${kit.sha}\n`);
  commit('tools/new-tool.mjs');
  assert.match(nine(), /\| ⛔ \|$/);
});

test('⛔ 키트 작업 트리에 커밋 안 된 변경이 있으면 단일 · --all 모두 표 위에 ⛔ · 판정 줄 없이 exit 1 — 우회 환경변수면 지금처럼', () => {
  const kit = kitRepo();
  const root = tmp('installs-');
  cpSync(installed({ files: { '.harness/kit-commit': `${kit.sha}\n` } }), join(root, 'a'), { recursive: true });
  const env = { ...kit.env, CLAUDE_CONFIG_DIR: pc() };
  const run = (args, e = env) => spawnSync(process.execPath, [join(kit.dir, 'tools', 'install-check.mjs'), ...args], { encoding: 'utf8', env: e });
  const clean = run(['--all', root]);
  assert.equal(clean.status, 0, clean.stdout + clean.stderr);

  // ① 이 보지 않는 템플릿만 고친다 — 설치는 그대로 키트 판이고, 거부는 키트 상태 때문이다
  put(kit.dir, 'templates/rules/graph.md', '작업 중\n');
  const all = run(['--all', root]);
  assert.equal(all.status, 1, all.stdout + all.stderr);
  assert.match(all.stdout, /^⛔ 키트 작업 트리에 커밋 안 된 변경 — 판정은 커밋 뒤에.*templates\/rules\/graph\.md/);
  assert.match(all.stdout, /^\| a \| .*\| ✅ \|$/m);
  assert.doesNotMatch(all.stdout, /설치 1곳 모두 키트 판/);
  const one = run([join(root, 'a')]);
  assert.equal(one.status, 1, one.stdout + one.stderr);
  assert.match(one.stdout, /^⛔ 키트 작업 트리에 커밋 안 된 변경 — 판정은 커밋 뒤에/);
  assert.match(one.stdout, /^\| ⑨ \| .*\| ✅ \|$/m);
  assert.doesNotMatch(one.stdout, /이식 성공|이식 실패/);

  const dev = run(['--all', root], { ...env, HARNESS_KIT_DIRTY_OK: '1' });
  assert.equal(dev.status, 0, dev.stdout + dev.stderr);
  assert.doesNotMatch(dev.stdout, /커밋 안 된/);
});

test('⛔ ① 그래프 도구도 키트 판과 비교한다 — 옛 자기 그래프 설치도 예외가 아니다(13차)', () => {
  const dir = installed();
  writeFileSync(join(dir, '.harness/harness.json'), JSON.stringify({ profile: 'existing', mode: 'local', graph: { tools: 'tools' }, state: STATE, checks: [CHECK] }));
  writeFileSync(join(dir, '.harness/tools/graph-hook.mjs'), '// 옛 판');
  const r = check(dir)['①'];
  assert.equal(r.ok, false);
  assert.match(r.observed, /graph-hook\.mjs/);
});

test('⛔ ⑤ 옛 자기 그래프는 이관 미완 · graph.store 가 없으면 · 키트 밖 그래프 도구를 가리키는 참조가 있으면(파일:행)', () => {
  const legacy = installed();
  writeFileSync(join(legacy, '.harness/harness.json'), JSON.stringify({ profile: 'existing', mode: 'local', graph: { tools: 'tools' }, state: STATE, checks: [CHECK] }));
  assert.match(check(legacy)['⑤'].observed, /이관 미완.*--migrate-graph/);
  const store = (s) => { const d = installed(); writeFileSync(join(d, '.harness/harness.json'), JSON.stringify({ profile: 'existing', mode: 'local', graph: { store: s }, state: STATE, checks: [CHECK] })); return d; };
  const missing = check(store('data/graph.jsonl'))['⑤'];
  assert.equal(missing.ok, false);
  assert.match(missing.observed, /graph\.store 없음 \(data\/graph\.jsonl\)/);
  const present = store('data/graph.jsonl');
  put(present, 'data/graph.jsonl', '');
  assert.equal(check(present)['⑤'].ok, true);
  const refs = check(installed({ files: { 'AGENTS.md': '# 지도\n- `node tools/graph-find.mjs <어근>`\n', 'CLAUDE.local.md': '@AGENTS.md\n' } }))['⑤'];
  assert.equal(refs.ok, false);
  assert.match(refs.observed, /AGENTS\.md:2/);
});

test('⛔ ⑤ 설치 글(지시 파일 · 규칙 · 스킬 · 에이전트)이 키트 그래프 쓰는 법(도구 이름 · supersedes · ⏸)을 따로 적으면 — 그래프 쓰는 법은 키트 graph.md · 훅 하나', () => {
  const own = check(installed({ files: {
    'AGENTS.md': '# 지도\n- 사용자 말이 없으면 `node .harness/tools/graph-alias.mjs` 로 등록\n', 'CLAUDE.local.md': '@AGENTS.md\n',
    '.claude/rules/project-graph.md': '# 더하는 줄\n- 하다 만 턴은 note 를 ⏸ 로\n',
    '.claude/skills/memo/SKILL.md': '---\nname: memo\n---\n낡으면 supersedes 로\n',
    '.claude/agents/helper.md': '끝나면 graph-append 로 기록\n' } }))['⑤'];
  assert.equal(own.ok, false);
  assert.match(own.observed, /그래프 쓰는 법.*AGENTS\.md:2.*project-graph\.md:2.*memo\/SKILL\.md:4.*helper\.md:1/);
  // 이 저장소 사실은 남는다 · 키트가 깔아 준 지도 틀도 통과한다
  const facts = check(installed({ files: { '.claude/rules/project-graph.md': '# 더하는 줄\n- DB 를 다뤘으면 `tables` 에 스키마 접두어까지\n',
    'AGENTS.md': repoFile('templates/map/AGENTS.md'), 'CLAUDE.md': repoFile('templates/map/CLAUDE.md'), 'CLAUDE.local.md': repoFile('templates/map/CLAUDE.local.md') } }))['⑤'];
  assert.equal(facts.ok, true, facts.observed);
});

test('⛔ ④ 그래프 훅이 .harness/tools/graph-hook.mjs 가 아니면(옛 자기 그래프 훅) — policy-apply 가 바꿔 끼울 곳으로 잡힌다', () => {
  const settings = applyPolicy({ hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/tools/graph-hook.mjs"' }] }] } }, { local: true }).settings;
  const r = check(installed({ files: { '.claude/settings.local.json': JSON.stringify(settings) } }))['④'];
  assert.equal(r.ok, false);
  assert.match(r.observed, /hooks\.UserPromptSubmit/);
});

test('⭐ --all <폴더> — 그 아래 설치마다 ⑨ 판 · ① 동일만 표로, 뒤처지거나 다르면 exit 1', () => {
  const root = tmp('installs-');
  cpSync(installed(), join(root, 'a'), { recursive: true });
  cpSync(installed({ files: { '.harness/kit-commit': `${'0'.repeat(40)}\n` } }), join(root, 'b'), { recursive: true });
  put(root, 'c/readme.md', '키트를 얹지 않은 폴더');
  const all = () => spawnSync(process.execPath, [TOOL, '--all', root], { encoding: 'utf8' });
  const r = all();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^\| a \| .*\| ✅ \|$/m);
  assert.match(r.stdout, /^\| b \| .*0000000.*\| ⛔ \|$/m);
  assert.doesNotMatch(r.stdout, /^\| c \|/m);
  writeFileSync(join(root, 'b/.harness/kit-commit'), `${HEAD}\n`);
  const ok = all();
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /설치 2곳 모두 키트 판/);
  // 판이 같아도 설치 글이 그래프 쓰는 법을 따로 두면 갈라진 것이다
  put(join(root, 'b'), '.claude/skills/memo/SKILL.md', '하다 만 것은 ⏸ 로\n');
  const own = all();
  assert.equal(own.status, 1, own.stdout);
  assert.match(own.stdout, /^\| b \| .*memo\/SKILL\.md:1.*\| ⛔ \|$/m);
});

test('--all 제외 목록(키트 저장소 .harness/harness.json installs.skip) — 제외 줄로만 보이고 판정에서 뺀다 · 없는 이름은 ⚠️ · 설정 · 키가 없으면 그대로', () => {
  const root = tmp('installs-');
  cpSync(installed(), join(root, 'a'), { recursive: true });
  cpSync(installed({ files: { '.harness/kit-commit': `${'0'.repeat(40)}\n` } }), join(root, 'b'), { recursive: true });
  const conf = (body) => { const d = target(body); return join(d, '.harness', 'harness.json'); };

  const r = checkAll(root, conf({ checks: [], installs: { skip: ['b', 'gone'] } }));
  assert.equal(r.ok, true, r.text);
  assert.match(r.text, /^\| b \| 제외\(\.harness\/harness\.json installs\.skip\) \|/m);
  assert.doesNotMatch(r.text, /0000000/);
  assert.match(r.text, /^⚠️ .*gone/m);
  assert.doesNotMatch(r.text, /^⚠️ .*\bb\b/m);

  for (const none of [join(tmp('noconf-'), 'harness.json'), conf({ checks: [] })]) {
    const old = checkAll(root, none);
    assert.equal(old.ok, false, old.text);
    assert.match(old.text, /^\| b \| .*0000000.*\| ⛔ \|$/m);
    assert.doesNotMatch(old.text, /제외|⚠️/);
  }
});

const AUDIT_STORE = '.harness/graph/requests.jsonl';
const recs = (n, tag = 'r') => Array.from({ length: n }, (_, i) => JSON.stringify({ req: `${tag}${i}` })).join('\n') + '\n';
// 설치 사본 — store 를 주면 harness.json 의 graph.store 로 기록 위치를 따로 정한 설치
function auditInstall(root, name, files, store) {
  const dir = installed({ files });
  if (store) put(dir, '.harness/harness.json', JSON.stringify({ ...JSON.parse(readFileSync(join(dir, '.harness/harness.json'), 'utf8')), graph: { store } }));
  cpSync(dir, join(root, name), { recursive: true });
}

test('--all 그래프 감사 칸 — 감사가 읽은 줄 뒤 새 기록 수 · 30건부터 ⚠️ · 값 없음 · 숫자 아님 ⚠️(기록 0 이면 아님) · 없음 — · 읽기 실패 · BOM · req 없는 줄 · graph.store · exit 불변 · 모든 행 칸 수 같음', () => {
  const root = tmp('installs-');
  auditInstall(root, 'edge', { [AUDIT_STORE]: recs(5, 'a') + recs(29, 'b') });
  auditInstall(root, 'late', { [AUDIT_STORE]: recs(5, 'a') + recs(30, 'b') });
  auditInstall(root, 'done', { [AUDIT_STORE]: recs(34) });
  auditInstall(root, 'mixed', { [AUDIT_STORE]: `﻿${JSON.stringify({ req: 'bom' })}\n깨진 줄\n${JSON.stringify({ note: 'req 없음' })}\n${JSON.stringify({ req: 5 })}\n[1]\nnull\n${recs(3)}` });
  auditInstall(root, 'never', { [AUDIT_STORE]: recs(4) });
  auditInstall(root, 'nonnum', { [AUDIT_STORE]: recs(3) });
  auditInstall(root, 'empty', { [AUDIT_STORE]: '깨진 줄\n' });
  auditInstall(root, 'nofile', {});
  auditInstall(root, 'unread', { [`${AUDIT_STORE}/x`]: '폴더' });
  auditInstall(root, 'custom', { 'tools/graph/requests.jsonl': recs(31) }, 'tools/graph/requests.jsonl');
  auditInstall(root, 'skipped', {});
  const conf = (body) => join(target(body), '.harness', 'harness.json');
  const audit = { edge: 5, late: 5, done: 34, mixed: 0, nonnum: '2026-01-15', nofile: 3, unread: 0, custom: 0, gone: 7 };

  const r = checkAll(root, conf({ checks: [], installs: { skip: ['skipped'], graphAudit: audit } }));
  const row = (name) => r.text.split('\n').find((l) => l.startsWith(`| ${name} |`));
  const cellOf = (name) => row(name).split(/(?<!\\)\|/)[6].trim();
  assert.equal(cellOf('edge'), '29건(5줄 뒤)');
  assert.equal(cellOf('late'), '⚠️ 30건(5줄 뒤)');
  assert.equal(cellOf('done'), '0건(34줄 뒤)');
  assert.equal(cellOf('mixed'), '4건(0줄 뒤)');
  assert.equal(cellOf('never'), '⚠️ 감사 기록 없음 · 전체 4건');
  assert.equal(cellOf('nonnum'), '⚠️ 감사 기록 없음 · 전체 3건');
  assert.equal(cellOf('empty'), '0건');
  assert.equal(cellOf('nofile'), '—');
  assert.equal(cellOf('unread'), '읽기 실패');
  assert.equal(cellOf('custom'), '⚠️ 31건(0줄 뒤)');
  const lateLine = r.text.match(/^⚠️ 그래프 감사가 밀린 설치: (.+) — 절차 docs\/graph-port\.md §주기 감사$/m);
  assert.deepEqual(lateLine[1].split(' · ').sort(), ['custom', 'late', 'never', 'nonnum']);
  assert.match(r.text, /^⚠️ installs\.graphAudit 에 있는데 이 폴더에 설치가 없다: gone — 목록이 낡았다$/m);
  assert.equal(r.ok, true, r.text);
  // 머리 · 구분선 · 제외 줄 · 설치 줄 모두 칸 수가 같다 — 어긋나면 마크다운 표가 깨진다
  const widths = r.text.split('\n').filter((l) => l.startsWith('|')).map((l) => l.match(/(?<!\\)\|/g).length);
  assert.ok(widths.length >= 12 && new Set(widths).size === 1, widths.join());

  // 설정에 키가 없어도 표는 같은 모양 · 판정은 그대로 · 감사 값 없음 + 기록 0 은 ⚠️ 아님
  const none = checkAll(root, conf({ checks: [] }));
  assert.equal(none.ok, true, none.text);
  assert.match(none.text.split('\n').find((l) => l.startsWith('| late |')), /\| ⚠️ 감사 기록 없음 · 전체 35건 \|/);
  assert.match(none.text.split('\n').find((l) => l.startsWith('| empty |')), /\| 0건 \|/);
  assert.doesNotMatch(none.text, /graphAudit 에 있는데/);
});

test('--all 감사 밀림 안내 줄은 키트가 커밋 안 된 상태면 숨긴다 — 칸은 그대로', () => {
  const kit = kitRepo();
  const root = tmp('installs-');
  cpSync(installed({ files: { '.harness/kit-commit': `${kit.sha}\n`, [AUDIT_STORE]: recs(35) } }), join(root, 'a'), { recursive: true });
  const env = { ...kit.env, CLAUDE_CONFIG_DIR: pc() };
  const run = () => spawnSync(process.execPath, [join(kit.dir, 'tools', 'install-check.mjs'), '--all', root], { encoding: 'utf8', env });
  assert.match(run().stdout, /^⚠️ 그래프 감사가 밀린 설치: a/m);
  put(kit.dir, 'templates/rules/graph.md', '작업 중\n');
  const dirty = run();
  assert.doesNotMatch(dirty.stdout, /그래프 감사가 밀린/);
  assert.match(dirty.stdout, /^\| a \| .*⚠️ 감사 기록 없음 · 전체 35건/m);
});

test('⛔ CLI — 하나라도 ⛔ 면 exit 1 · 표 끝에 판정 줄 · 대상의 사본으로 돌리면 거부', () => {
  const dir = installed({ files: { '.harness/kit-commit': '' } });
  const r = spawnSync(process.execPath, [TOOL, dir], { encoding: 'utf8', env: { ...process.env, CLAUDE_CONFIG_DIR: pc() } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /^\| ⑨ \|.*\| ⛔ \|$/m);
  assert.match(r.stdout, /^⛔ 이식 실패 — /m);
  assert.match(r.stdout, /^## 프로젝트 맞춤 — 판정 아님/m);
  const copy = spawnSync(process.execPath, [join(dir, '.harness', 'tools', 'install-check.mjs'), dir], { encoding: 'utf8' });
  assert.equal(copy.status, 1);
  assert.match(copy.stderr, /키트 저장소의/);
});

test('⛔ ⑤ 검사마다 처방 id 또는 why — 없거나 처방 id 가 목록에 없으면 ⛔ + 검사 id · why 만 · 처방만이면 ✅', () => {
  const plain = { id: 'g', cmd: 'node -e "0"', kind: 'exit-code' };
  const five = (...checks) => check(installed({ checks: [CHECK, ...checks] }))['⑤'];
  const none = five(plain, { ...plain, id: 'h', why: '  ' });
  assert.equal(none.ok, false);
  assert.match(none.observed, /처방 · why 없는 검사 g, h/);
  assert.match(none.observed, /"recipe": "<처방 id>".*"why"/);
  const unknown = five({ ...plain, recipe: 'no-such' });
  assert.equal(unknown.ok, false);
  assert.match(unknown.observed, /목록에 없는 처방 g\(no-such\)/);
  assert.equal(five({ ...plain, recipe: 'graph-check' }).ok, true);
  assert.equal(five({ ...plain, why: '이 프로젝트는 컨테이너 안에서만 빌드된다' }).ok, true);
});

test('⭐ 표 아래 「프로젝트 맞춤」 절 — 판정 아님 · 검사마다 id · kind · 명령 앞부분 · covers 개수 · 처방 또는 why · graph.names · graph.store · 프로젝트 규칙 · 기록 건수 · 장부 줄 수', () => {
  const rec = (req) => JSON.stringify({ date: '2026-10-01', recorded: '2026-10-01', req, files: [] });
  const dir = installed({
    state: STATE,
    checks: [{ id: 'graph-check', cmd: 'node .harness/tools/graph-find.mjs --check', kind: 'exit-code', recipe: 'graph-check' }, CHECK],
    files: { '.harness/graph/requests.jsonl': `${rec('주문 취소')}\n${rec('주문 조회')}\n`, '.claude/rules/project-harness.md': '# 이 프로젝트의 규칙\n' },
  });
  const raw = JSON.parse(readFileSync(join(dir, '.harness/harness.json'), 'utf8'));
  writeFileSync(join(dir, '.harness/harness.json'), JSON.stringify({ ...raw, graph: { names: ['shop'] } }));
  assert.deepEqual(bad(check(dir)), []);
  const text = custom(dir);
  assert.match(text, /^## 프로젝트 맞춤 — 판정 아님/m);
  assert.match(text, /^\| graph-check \| exit-code \| node \.harness\/tools\/graph-find\.mjs --check \| 0 \| 처방 graph-check \|$/m);
  assert.match(text, /^\| t \| exit-code \| node -e "0" \| 1 \| why: 시험용 명령 — 처방 밖 \|$/m);
  assert.match(text, /graph\.names shop · graph\.store \.harness\/graph\/requests\.jsonl · 기록 2건/);
  assert.match(text, /프로젝트 규칙 \.claude\/rules\/project-harness\.md/);
  assert.match(text, /장부 \.harness\/state\/decisions\.md \d+줄 · \.harness\/state\/lessons\.md \d+줄/);
  assert.doesNotMatch(text, /^테스트 없음 — /m);
});

test('⭐ 관문 훅 걷기(22차) — 옛 설치(관문 도구 · 정책 파일 · Stop 훅 등록 · 옛 규칙)를 갱신하고 policy-apply 를 돌리면 도구 · 정책 파일 · 훅 등록이 사라지고 규칙이 새 판이다 · ①~⑨ ✅ — 로컬 · 공유 · 키트 정책을 받지 않은 설치(옛 --only gate-hook)', () => {
  // 옛 규칙은 22차 전 커밋(21차)에 고정 — HEAD 로 두면 다음 커밋부터 옛 판이 아니게 되어 시험이 깨진다
  const was = (rel) => fill(execFileSync('git', ['-C', KIT, 'show', `3d87065:${rel}`], { encoding: 'utf8' }));
  const gate = { type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.harness/tools/gate-hook.mjs'], timeout: 10 };
  const apply = (dir, ...flags) => assert.equal(spawnSync(process.execPath, [join(dir, '.harness/tools/policy-apply.mjs'), dir, ...flags], { encoding: 'utf8' }).status, 0);
  for (const [name, mode, base] of [['로컬', 'local', applyPolicy({}, { local: true }).settings], ['공유', 'share', applyPolicy({}, { local: false }).settings], ['키트 정책 없음', 'local', { env: { PONYTAIL_DEFAULT_MODE: 'lite' } }]]) {
    const file = mode === 'share' ? '.claude/settings.json' : '.claude/settings.local.json';
    const dir = installed({ mode, state: STATE, files: {
      '.harness/tools/gate-hook.mjs': '// 옛 관문 훅', '.harness/policy/gate-hook.json': '{}',
      '.claude/rules/harness.md': was('templates/rules/harness.md'), '.claude/rules/graph.md': was('templates/rules/graph.md'),
      [file]: JSON.stringify({ ...base, hooks: { ...base.hooks, Stop: [{ hooks: [gate] }] } }),
    } });
    if (mode === 'share') { execFileSync('git', ['init', '-q'], { cwd: dir }); applyMode('share', dir); }
    const before = check(dir);
    assert.ok(['①', '②', '④'].every((n) => !before[n].ok), `${name}: ${bad(before)}`);
    assert.match(before['①'].observed, /지운 것 남음.*gate-hook\.mjs/);

    const up = upgrade(dir);
    assert.equal(up.stop, false, up.text);
    assert.match(up.text, /policy-apply\.mjs(?: --local)?(?: --clean)?$/m);
    apply(dir, ...(mode === 'share' ? [] : ['--local']), ...(name === '키트 정책 없음' ? ['--clean'] : []));
    put(dir, '.harness/kit-commit', `${HEAD}\n`);
    for (const f of ['.harness/tools/gate-hook.mjs', '.harness/policy/gate-hook.json']) assert.equal(existsSync(join(dir, f)), false, `${name} ${f}`);
    assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /gate-hook/, name);
    assert.equal(fill(readFileSync(join(dir, '.claude/rules/harness.md'), 'utf8')).replace(/\r\n/g, '\n'), fill(repoFile('templates/rules/harness.md')).replace(/\r\n/g, '\n'));
    const done = check(dir);
    assert.deepEqual(bad(done), [], `${name} ${JSON.stringify(done, null, 1)}`);
    // 받지 않던 정책(권한)을 새로 받지 않았다
    if (name === '키트 정책 없음') {
      assert.equal(JSON.parse(readFileSync(join(dir, file), 'utf8')).permissions, undefined);
      assert.match(done['④'].observed, /키트 정책 없음/);
    }
  }
});

// 25차 덜어내기 — 키트가 지운 문서 · 도구 · 장부 틀이 옛 설치에서도 사라진다. 옛 판은 지운 커밋의 부모(24차)에 고정한다
const PREV = '6383568';
const was = (rel) => fill(execFileSync('git', ['-C', KIT, 'show', `${PREV}:${rel}`], { encoding: 'utf8' }));
const OLD_DOCS = () => ({
  '.claude/rules/harness.md': was('templates/rules/harness.md'), '.claude/rules/graph.md': was('templates/rules/graph.md'),
  '.claude/skills/final-gate/SKILL.md': was('templates/skills/final-gate/SKILL.md'),
  '.claude/agents/kit-implementer.md': was('templates/agents/kit-implementer.md'), '.claude/agents/kit-verifier.md': was('templates/agents/kit-verifier.md'),
  '.harness/tools/decision-check.mjs': '// 옛 도구', '.harness/tools/lesson-append.mjs': '// 옛 도구',
  [STATE.decisions]: was('templates/state/decisions.md'), [STATE.lessons]: was('templates/state/lessons.md'),
});
const GONE_NOW = ['.harness/tools/decision-check.mjs', '.harness/tools/lesson-append.mjs', '.claude/skills/final-gate/SKILL.md', '.claude/agents/kit-implementer.md', '.claude/agents/kit-verifier.md', STATE.decisions, STATE.lessons];

test('⭐ 덜어내기(25차) — 옛 설치(final-gate · 에이전트 둘 · 장부 도구 둘 · 손대지 않은 장부 둘 · 정책 allow)를 갱신하고 policy-apply 를 돌리면 모두 사라지고 ①~⑨ ✅ — 로컬 · 공유', () => {
  for (const mode of ['local', 'share']) {
    const file = mode === 'share' ? '.claude/settings.json' : '.claude/settings.local.json';
    const base = applyPolicy({}, { local: mode !== 'share' }).settings;
    base.permissions.allow.push('Bash(node .harness/tools/decision-check.mjs)');
    const dir = installed({ mode, state: STATE, files: { ...OLD_DOCS(), [file]: JSON.stringify(base) } });
    if (mode === 'share') { execFileSync('git', ['init', '-q'], { cwd: dir }); applyMode('share', dir); }
    const before = check(dir);
    assert.equal(before['①'].ok, false, mode);
    assert.match(before['①'].observed, /지운 것 남음.*decision-check\.mjs/);
    assert.match(before['①'].observed, /final-gate\/SKILL\.md/);

    const up = upgrade(dir);
    assert.equal(up.stop, false, up.text);
    assert.match(up.text, /🧹 걷음.*final-gate\/SKILL\.md/);
    spawnSync(process.execPath, [join(dir, '.harness/tools/policy-apply.mjs'), dir, ...(mode === 'share' ? [] : ['--local'])], { encoding: 'utf8' });
    put(dir, '.harness/kit-commit', `${HEAD}\n`);
    for (const f of GONE_NOW) assert.equal(existsSync(join(dir, f)), false, `${mode} ${f}`);
    assert.equal(existsSync(join(dir, '.claude/skills/final-gate')), false, '빈 final-gate 폴더');
    assert.doesNotMatch(readFileSync(join(dir, file), 'utf8'), /decision-check/);
    assert.deepEqual(bad(check(dir)), [], mode);
  }
});

test('⭐ 덜어내기(25차) — 장부에 내용을 썼으면 남기고 ⚠️ · 설치가 고친 final-gate 도 남기고 ⚠️ — 남은 고친 문서가 지운 것을 말하면 ⑤ ⛔ 파일:행', () => {
  const used = `${was('templates/state/lessons.md')}| L1 | 검증 부족 | 증상 | 원인 | 테스트 |\n`;
  const mine = `${was('templates/skills/final-gate/SKILL.md')}\n- 이 프로젝트의 단계\n`;
  const dir = installed({ state: STATE, files: { ...OLD_DOCS(), [STATE.lessons]: used, '.claude/skills/final-gate/SKILL.md': mine } });
  const up = upgrade(dir);
  assert.equal(up.stop, false, up.text);
  assert.match(up.text, /⚠️ \.harness\/state\/lessons\.md — .*남겼다/);
  assert.match(up.text, /⚠️ \.claude\/skills\/final-gate\/SKILL\.md — 키트에서 지운 문서인데 설치가 고쳤다 · 남겼다/);
  assert.equal(readFileSync(join(dir, STATE.lessons), 'utf8'), used);
  assert.equal(readFileSync(join(dir, '.claude/skills/final-gate/SKILL.md'), 'utf8').replace(/\r\n/g, '\n'), mine);
  assert.equal(existsSync(join(dir, STATE.decisions)), false);
  put(dir, '.harness/kit-commit', `${HEAD}\n`);
  const rows = check(dir);
  assert.deepEqual(bad(rows), ['③', '⑤'], JSON.stringify(rows, null, 1));
  assert.match(rows['⑤'].observed, /키트에서 지운 것을 가리키는 곳 .*final-gate\/SKILL\.md:\d+/);
});

test('⛔ 덜어내기(25차) — 설치 글(지시 파일 · 프로젝트 규칙)이 지운 것을 가리키면 ⑤ ⛔ 파일:행 · --all 표에 같은 칸 ⛔ · 이름은 policy/removed.json 에서 뽑는다', () => {
  const dir = installed({ files: { 'AGENTS.md': '# 지도\n\n- 실패하면 `node .harness/tools/lesson-append.mjs` 로 적는다\n', 'CLAUDE.local.md': '@AGENTS.md\n',
    '.claude/rules/project-x.md': '# 더하는 줄\n- 끝나면 final-gate 를 부른다 · kit-verifier 에 맡긴다\n' } });
  const five = check(dir)['⑤'];
  assert.equal(five.ok, false);
  assert.match(five.observed, /키트에서 지운 것을 가리키는 곳 AGENTS\.md:3, \.claude\/rules\/project-x\.md:2 — 그 줄을 지운다/);
  const root = tmp('installs-');
  cpSync(dir, join(root, 'a'), { recursive: true });
  const all = checkAll(root);
  assert.equal(all.ok, false, all.text);
  assert.match(all.text, /^\| a \|.*설치 글이 지운 것을 가리킴 AGENTS\.md:3.*\| ⛔ \|$/m);
  // 같은 설치가 그 줄을 지우면 ✅
  put(dir, 'AGENTS.md', '# 지도\n');
  put(dir, '.claude/rules/project-x.md', '# 더하는 줄\n');
  assert.equal(check(dir)['⑤'].ok, true);
});

test('⭐ 「테스트 없음」 선언(검사의 "tests": "none" + why) — 단서가 있어도 ⑤ ✅ · 맞춤 절에 늘 「테스트 없음 — 코드 변경마다 /code-review」 · 선언 없으면 지금처럼 ⛔ · why 없는 선언은 ⛔ · 테스트 소스가 생기면 ⚠️', () => {
  const pom = { 'pom.xml': '<project/>' };
  const compile = { id: 'compile', cmd: 'node -e "0"', kind: 'exit-code', recipe: 'java-javac-compile' };
  const bare = check(installed({ checks: [compile], files: pom }))['⑤'];
  assert.equal(bare.ok, false);
  assert.match(bare.observed, /covers/);
  const noWhy = check(installed({ checks: [{ ...compile, tests: 'none' }], files: pom }))['⑤'];
  assert.equal(noWhy.ok, false);
  assert.match(noWhy.observed, /「테스트 없음」 선언에 why 없음 compile/);

  const dir = installed({ checks: [{ ...compile, tests: 'none', area: 'java', why: '테스트 소스 없음 — 첫 테스트 때 junit 검사와 covers 를 더한다' }], files: pom });
  assert.deepEqual(bad(check(dir)), []);
  assert.match(custom(dir), /^테스트 없음 — 코드 변경마다 \/code-review \(compile: 테스트 소스 없음/m);
  assert.doesNotMatch(custom(dir), /테스트가 생겼다/);
  put(dir, 'src/test/java/AppTest.java', 'class AppTest {}\n');
  assert.equal(check(dir)['⑤'].ok, true);
  assert.match(custom(dir), /^⚠️ 테스트가 생겼다 — junit 검사와 covers 를 더할 때 \(src\/test\)/m);
});

test('⛔ 상수 밖 자리에 프로젝트 차이를 만들면 이식 검사가 잡는다 — 설치본의 모든 파일이 lib/parts.mjs 세 갈래 중 하나이고, 키트 소유는 비교 자리마다 한 줄만 달라도 ⛔', () => {
  const dir = installed();
  const raw = JSON.parse(readFileSync(join(dir, '.harness/harness.json'), 'utf8'));
  const files = readdirSync(dir, { recursive: true }).map((f) => f.split('\\').join('/')).filter((f) => statSync(join(dir, f)).isFile());
  assert.deepEqual(files.filter((f) => !partOf(f, raw)), [], '갈래가 없는 설치 파일');
  // 공유 모드만 얹는 민감 정보 패턴(SETUP ③ 에서 프로젝트에 맞춘다)
  const share = installed({ mode: 'share', files: { '.harness/scan.json': repoFile('templates/scan.json') } });
  const shared = readdirSync(share, { recursive: true }).map((f) => f.split('\\').join('/')).filter((f) => statSync(join(share, f)).isFile());
  assert.deepEqual(shared.filter((f) => !partOf(f, raw)), [], '갈래가 없는 공유 설치 파일');
  assert.equal(partOf('.harness/scan.json', raw), 'config');
  assert.equal(partOf('.harness/state/dirty-kit.json', raw), 'kit'); // 커밋 전 판 갱신의 지문
  const kit = files.filter((f) => partOf(f, raw) === 'kit');
  assert.ok(kit.includes('.harness/policy/recipes.json') && kit.includes('.harness/kit-commit'), kit.join(' '));
  // .harness 의 lib · tools · policy 는 같은 목록(kitFiles)을 한 번에 비교한다 — 폴더마다 하나 · 새로 든 처방 목록 · 나머지는 하나씩
  const one = [...new Set([...new Map(kit.map((f) => [/^\.harness\/(lib|tools|policy)\//.test(f) ? f.split('/')[1] : f, f])).values(), '.harness/policy/recipes.json'])];
  for (const f of one) {
    const before = readFileSync(join(dir, f));
    writeFileSync(join(dir, f), Buffer.concat([before, Buffer.from('\n프로젝트 차이\n')]));
    assert.notDeepEqual(bad(check(dir)), [], f);
    writeFileSync(join(dir, f), before);
  }
  assert.deepEqual(bad(check(dir)), []);
});

test('⭐ ④ 반대편 설정 파일 — 로컬 설치의 settings.json · 공유 설치의 settings.local.json 에 지운 도구의 훅 · allow 가 남으면 ⛔ · 걷으면 ✅', () => {
  const gate = { Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/.harness/tools/gate-hook.mjs'] }] }] };
  for (const [mode, side] of [['local', '.claude/settings.json'], ['share', '.claude/settings.local.json']]) {
    const dir = installed({ mode, files: { [side]: JSON.stringify({ hooks: gate, permissions: { allow: ['Bash(node .harness/tools/state-check.mjs)'] } }) } });
    const r = check(dir)['④'];
    assert.equal(r.ok, false, mode);
    assert.ok(r.observed.includes(`반대편 ${side} 에 걷을 것 남음: hooks.Stop: gate-hook.mjs, permissions.allow: Bash(node .harness/tools/state-check.mjs)`), r.observed);
    assert.match(r.observed, /upgrade 가 낸 policy-apply 줄을 돌린다/);
    put(dir, side, JSON.stringify({}));
    assert.equal(check(dir)['④'].ok, true, mode);
  }
});


test('⭐ ⑤ 코드 영역마다 덮는 검사 — Java + JS 검사만이면 ⛔(영역 이름 · 처방) · Java 를 덮는 검사를 더하면 ✅ · 영역마다 「테스트 없음」 선언 (26차)', () => {
  const files = { 'pom.xml': '<project/>', 'src/main/java/com/example/App.java': 'class App {}\n', 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'tools/a.mjs': '0\n' };
  const js = { ...CHECK, id: 'npm-test', covers: ['tools/**'], recipe: 'node-npm-test' };
  const java = { id: 'compile', cmd: 'node -e "0"', kind: 'exit-code', covers: ['src/main/java/**'], recipe: 'java-javac-compile' };
  const only = check(installed({ checks: [js], files }))['⑤'];
  assert.equal(only.ok, false);
  assert.ok(only.observed.includes('코드 영역 Java(pom.xml'), only.observed);
  assert.ok(only.observed.includes('maven-compile'), only.observed);
  assert.deepEqual(bad(check(installed({ checks: [js, java], files }))), []);
  const none = { id: 'g', cmd: 'node -e "0"', kind: 'exit-code', recipe: 'graph-check', tests: 'none', why: 'javac 를 못 돌린다' };
  assert.equal(check(installed({ checks: [js, none], files }))['⑤'].ok, false, 'area 없는 선언은 영역을 맡지 않는다');
  assert.equal(check(installed({ checks: [js, { ...none, area: 'java' }], files }))['⑤'].ok, true);
  // 빌드 파일 없는 Java — javac 검사의 covers 가 소스에 닿아야
  const buildless = { 'src/com/example/A.java': 'class A {}\n' };
  assert.equal(check(installed({ checks: [{ ...java, covers: ['lib/**'] }], files: buildless }))['⑤'].ok, false);
  assert.equal(check(installed({ checks: [{ ...java, covers: ['src/**/*.java'] }], files: buildless }))['⑤'].ok, true);
});

test('⭐ ⑥ 옛 ponytail 플러그인이 PC 에 남았으면 ⚠️ + 걷는 명령 — ⛔ 는 아니다(ok 그대로)', () => {
  const r = check(installed(), [...PLUGINS, { id: 'ponytail@harness-kit', scope: 'user', enabled: false, version: '4.13.0' }])['⑥'];
  assert.equal(r.ok, true, r.observed);
  assert.match(r.warn, /claude plugin uninstall ponytail@harness-kit --scope user/);
});
