// 33차 — 로컬 전용 설치와 git 작업 트리: 잇기(worktree-link) · verify 가 대상을 밝힘 · 그래프 경로 검사 · --all 이 이은 작업 트리를 설치로 세지 않음
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, lstatSync, statSync, readFileSync, writeFileSync, renameSync, appendFileSync, symlinkSync, cpSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { applyMode } from '../tools/install-mode.mjs';
import { checkAll } from '../tools/install-check.mjs';
import { gitRepo, graphInstall, put, tmp, target } from './scene.mjs';

const tool = (name) => fileURLToPath(new URL(`../tools/${name}.mjs`, import.meta.url));
const STORE = '.harness/graph/requests.jsonl';
const exit0 = 'node -e "process.exit(0)"';
const ino = (p) => statSync(p, { bigint: true }).ino;
// 편집 도구처럼 새 파일을 써서 바꿔치기한다 — 하드링크가 끊긴다
const swap = (path, body) => { writeFileSync(`${path}.tmp`, body); renameSync(`${path}.tmp`, path); };

// 로컬 전용 설치 + 같은 저장소의 작업 트리 하나
function local(files = {}) {
  const r = gitRepo({ 'src/a.js': '1\n', ...files });
  put(r.dir, '.harness/harness.json', JSON.stringify({ checks: [{ id: 'ok', cmd: exit0, kind: 'exit-code', covers: ['src/**'] }] }));
  put(r.dir, STORE, '{"req":"a"}\n');
  put(r.dir, '.claude/rules/harness.md', '규칙\n');
  put(r.dir, '.claude/settings.local.json', '{}\n');
  put(r.dir, '.claude/skills/exec-cycle/SKILL.md', '스킬\n');
  put(r.dir, 'CLAUDE.local.md', '설치 글\n');
  applyMode('local', r.dir);
  const wt = join(tmp('wt-'), 'tree');
  r.git('worktree', 'add', '-q', wt, '-b', 'feat');
  const link = (to = wt) => spawnSync(process.execPath, [tool('worktree-link'), to], { cwd: r.dir, encoding: 'utf8' });
  const verify = (at = r.dir) => spawnSync(process.execPath, [tool('verify'), at], { encoding: 'utf8' });
  return { ...r, wt, link, verify };
}

test('⭐ worktree-link — 폴더(.harness · 스킬)는 링크 · 규칙 · 설정 · CLAUDE.local.md 는 하드링크 · git 에 안 보인다 · 기록은 한 벌 · 다시 돌려도 같다 · 작업 트리를 지워도 메인 것은 남는다', () => {
  const s = local();
  const first = s.link();
  assert.equal(first.status, 0, first.stdout + first.stderr);
  for (const d of ['.harness', '.claude/skills']) assert.ok(lstatSync(join(s.wt, d)).isSymbolicLink(), d);
  // 폴더 링크 안의 규칙은 Claude Code 가 읽지 않는다(실측) — .claude 와 rules 는 진짜 폴더, 파일이 메인과 같은 파일이다
  for (const d of ['.claude', '.claude/rules']) assert.equal(lstatSync(join(s.wt, d)).isSymbolicLink(), false, d);
  for (const f of ['.claude/rules/harness.md', '.claude/settings.local.json', 'CLAUDE.local.md']) assert.equal(ino(join(s.wt, f)), ino(join(s.dir, f)), f);
  assert.equal(readFileSync(join(s.wt, '.claude/skills/exec-cycle/SKILL.md'), 'utf8'), '스킬\n');
  assert.equal(s.git('-C', s.wt, 'status', '--porcelain'), '');

  appendFileSync(join(s.wt, STORE), '{"req":"b"}\n');
  assert.equal(readFileSync(join(s.dir, STORE), 'utf8'), '{"req":"a"}\n{"req":"b"}\n');

  const again = s.link();
  assert.equal(again.status, 0, again.stdout);
  assert.doesNotMatch(again.stdout, /^[+~] /m);

  s.git('worktree', 'remove', '--force', s.wt);
  rmSync(s.wt, { recursive: true, force: true });
  assert.equal(readFileSync(join(s.dir, STORE), 'utf8'), '{"req":"a"}\n{"req":"b"}\n');
  assert.equal(readFileSync(join(s.dir, '.claude/rules/harness.md'), 'utf8'), '규칙\n');
  assert.equal(readFileSync(join(s.dir, '.claude/skills/exec-cycle/SKILL.md'), 'utf8'), '스킬\n');
});

test('⭐ 하드링크는 편집 도구의 바꿔치기 저장에 끊긴다 — 내용이 같으면 다시 잇고, 다르면 덮지 않고 exit 1 · verify 가 어긋난 작업 트리를 알린다 · 작업 트리 것을 지우고 다시 돌리면 메인 것으로', () => {
  const s = local();
  assert.equal(s.link().status, 0);
  assert.doesNotMatch(s.verify().stdout, /어긋난/);
  const rule = '.claude/rules/harness.md';

  swap(join(s.dir, rule), '규칙\n');
  assert.notEqual(ino(join(s.wt, rule)), ino(join(s.dir, rule)));
  const same = s.link();
  assert.equal(same.status, 0, same.stdout);
  assert.match(same.stdout, /^~ \.claude\/rules\/harness\.md — 끊긴 하드링크를 다시 이었다$/m);
  assert.equal(ino(join(s.wt, rule)), ino(join(s.dir, rule)));

  swap(join(s.dir, rule), '고친 규칙\n');
  assert.match(s.verify().stdout, /^⚠️ 메인과 어긋난 작업 트리\(규칙 · 설정이 끊겼거나 다르다\): \S*tree — 다시 잇기: node \.harness\/tools\/worktree-link\.mjs <경로>$/m);
  const diff = s.link();
  assert.equal(diff.status, 1);
  assert.match(diff.stdout, /⛔ \.claude\/rules\/harness\.md — 메인과 내용이 다르다\(나중에 바뀐 쪽: 메인\)/);
  assert.equal(readFileSync(join(s.wt, rule), 'utf8'), '규칙\n');

  rmSync(join(s.wt, rule));
  assert.equal(s.link().status, 0);
  assert.equal(readFileSync(join(s.wt, rule), 'utf8'), '고친 규칙\n');
  assert.doesNotMatch(s.verify().stdout, /어긋난/);
});

test('⭐ 통째로 이은 .claude(옛 모양 — 그 안의 규칙은 읽히지 않는다)는 verify 가 어긋났다고 알리고, worktree-link 가 링크만 풀고 다시 잇는다 — 메인 것은 그대로', () => {
  const s = local();
  symlinkSync(join(s.dir, '.harness'), join(s.wt, '.harness'), 'junction');
  symlinkSync(join(s.dir, '.claude'), join(s.wt, '.claude'), 'junction');
  assert.match(s.verify().stdout, /^⚠️ 메인과 어긋난 작업 트리/m);
  const r = s.link();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /^~ \.claude — 통째 링크를 풀고 다시 잇는다/m);
  assert.equal(lstatSync(join(s.wt, '.claude')).isSymbolicLink(), false);
  assert.equal(ino(join(s.wt, '.claude/rules/harness.md')), ino(join(s.dir, '.claude/rules/harness.md')));
  assert.equal(readFileSync(join(s.dir, '.claude/rules/harness.md'), 'utf8'), '규칙\n');
  assert.equal(readFileSync(join(s.dir, '.claude/settings.local.json'), 'utf8'), '{}\n');
  assert.doesNotMatch(s.verify().stdout, /어긋난/);
});

test('⛔ worktree-link — 같은 저장소의 다른 작업 트리가 아니면(메인 자신 · 남의 폴더) exit 1 · 작업 트리에 따로 있는 것은 덮지 않고 exit 1', () => {
  const s = local();
  assert.equal(s.link(s.dir).status, 1);
  assert.equal(s.link(tmp('else-')).status, 1);
  assert.equal(existsSync(join(s.wt, '.harness')), false);

  put(s.wt, '.claude/settings.local.json', '{"mine":1}\n');
  put(s.wt, '.claude/skills/mine/SKILL.md', '내 스킬\n');
  const r = s.link();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /⛔ \.claude\/settings\.local\.json — 메인과 내용이 다르다/);
  assert.match(r.stdout, /⛔ \.claude\/skills — 작업 트리에 따로 있다/);
  assert.equal(readFileSync(join(s.wt, '.claude/settings.local.json'), 'utf8'), '{"mine":1}\n');
  assert.equal(readFileSync(join(s.wt, '.claude/skills/mine/SKILL.md'), 'utf8'), '내 스킬\n');
  assert.ok(lstatSync(join(s.wt, '.harness')).isSymbolicLink());
});

test('worktree-link — git 이 추적하는 폴더(공유 설치)는 git 이 가져온다 · 잇지 않고 exit 0', () => {
  const r = gitRepo({ 'src/a.js': '1\n', '.harness/harness.json': '{"checks":[]}' });
  const wt = join(tmp('wt-'), 'tree');
  r.git('worktree', 'add', '-q', wt, '-b', 'feat');
  const out = spawnSync(process.execPath, [tool('worktree-link'), wt], { cwd: r.dir, encoding: 'utf8' });
  assert.equal(out.status, 0, out.stdout + out.stderr);
  assert.equal(lstatSync(join(wt, '.harness')).isSymbolicLink(), false);
  assert.match(out.stdout, /= \.harness — git 이 추적/);
});

test('⭐ verify — 다른 작업 트리가 있으면 판정 대상을 밝히고 하네스 없는 작업 트리를 이름으로 알린다 · 이으면 그 줄이 사라진다 · 작업 트리가 없으면 둘 다 없다 · exit 그대로', () => {
  const alone = spawnSync(process.execPath, [tool('verify'), target({ checks: [{ id: 'ok', cmd: exit0, kind: 'exit-code', covers: ['src/**'] }] })], { encoding: 'utf8' });
  assert.doesNotMatch(alone.stdout, /작업 트리/);

  const s = local();
  const bare = s.verify();
  assert.equal(bare.status, 0, bare.stdout + bare.stderr);
  const lines = bare.stdout.split(/\r?\n/);
  assert.match(lines[0], /^대상: .+ — 다른 작업 트리 1개의 코드는 보지 않는다\(거기서 고쳤으면 그 폴더에서 verify\)$/);
  assert.match(lines[1], /^⚠️ 하네스 없는 작업 트리: \S*tree — 잇기: node \.harness\/tools\/worktree-link\.mjs <경로>$/);
  assert.match(lines[2], /^✅ ok —/);

  assert.equal(s.link().status, 0);
  const linked = s.verify();
  assert.match(linked.stdout, /^대상: /);
  assert.doesNotMatch(linked.stdout, /하네스 없는/);
  // 작업 트리에서 돌리면 그 폴더가 대상이다 — 설정은 링크로 메인 것
  const inTree = s.verify(s.wt);
  assert.equal(inTree.status, 0, inTree.stdout + inTree.stderr);
  assert.match(inTree.stdout.split(/\r?\n/)[0], /^대상: \S*tree — 다른 작업 트리 1개/);
});

test('⭐ graph-find --check — 여기 없던 파일이 다른 작업 트리에 있으면 없는 경로가 아니다(안 합쳐진 브랜치 · ⚠️ 만) · 여기서 지운 파일은 옛 작업 트리에 남아 있어도 ⛔ · 어디에도 없으면 ⛔', () => {
  const scene = (files) => {
    const g = graphInstall(null, [{ req: '기록', files }]);
    const git = (...a) => execFileSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { cwd: g.dir, encoding: 'utf8' });
    put(g.dir, 'src/old.js', '1\n');
    put(g.dir, '.gitignore', '/.harness/\n');
    git('init', '-q');
    git('add', '-A');
    git('commit', '-qm', 'init');
    const wt = join(tmp('wt-'), 'tree');
    git('worktree', 'add', '-q', wt, '-b', 'feat');
    return { ...g, git, wt };
  };
  // 작업 트리에서 새로 만든(커밋 전) 파일을 가리키는 기록
  const fresh = scene(['src/new.js:10']);
  put(fresh.wt, 'src/new.js', '1\n');
  const ok = fresh.run('graph-find', ['--check']);
  assert.equal(ok.status, 0, ok.stdout);
  assert.match(ok.stdout, /⚠️ 다른 작업 트리에만 있는 경로 1개 — 그 브랜치가 합쳐지기 전이다: src\/new\.js$/m);
  assert.doesNotMatch(ok.stdout, /⛔ 없는 경로|참조 경로 전부 존재/);

  // 메인에서 지우고 커밋했는데 옛 작업 트리에는 남은 파일 — 낡은 기록이다
  const rot = scene(['src/old.js']);
  rot.git('rm', '-q', 'src/old.js');
  rot.git('commit', '-qm', 'rm');
  assert.equal(existsSync(join(rot.wt, 'src/old.js')), true);
  const bad = rot.run('graph-find', ['--check']);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /⛔ 없는 경로 {2}src\/old\.js/);

  const none = scene(['src/nowhere.js']).run('graph-find', ['--check']);
  assert.equal(none.status, 1);
  assert.match(none.stdout, /⛔ 없는 경로 {2}src\/nowhere\.js/);
});

test('⭐ install-check --all — .harness 가 링크인 폴더(이은 작업 트리)는 설치로 세지 않는다 · 감사 ⚠️ 도 안 낸다 · 표에는 한 줄로 보인다', () => {
  const root = tmp('installs-');
  const src = target({ checks: [] }, { [STORE]: '{"req":"a"}\n' });
  cpSync(src, join(root, 'shop'), { recursive: true });
  put(root, 'shop-feat/src/a.js', '1\n');
  symlinkSync(join(root, 'shop', '.harness'), join(root, 'shop-feat', '.harness'), 'junction');
  const conf = join(target({ checks: [], installs: { graphAudit: { shop: 1 } } }), '.harness', 'harness.json');
  const r = checkAll(root, conf);
  const rows = r.text.split('\n').filter((l) => l.startsWith('| shop'));
  assert.equal(rows.length, 2, r.text);
  assert.match(rows.find((l) => l.startsWith('| shop-feat |')), /^\| shop-feat \| 이은 작업 트리\(\.harness 링크\) — 설치로 세지 않는다 \|/);
  assert.doesNotMatch(r.text, /감사 기록 없음|그래프 감사가 밀린/);
  const widths = r.text.split('\n').filter((l) => l.startsWith('|')).map((l) => l.match(/(?<!\\)\|/g).length);
  assert.equal(new Set(widths).size, 1, widths.join());
});
