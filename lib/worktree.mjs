// 같은 저장소의 git 작업 트리 — 로컬 전용 설치는 git 에 없어 `git worktree add` 에 따라가지 않는다(33차). 설계안.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const real = (p) => (process.platform === 'win32' ? realpathSync.native(p).toLowerCase() : realpathSync.native(p));
export const samePath = (a, b) => existsSync(a) && existsSync(b) && real(a) === real(b);

// 맨 앞이 메인. git 이 없거나 저장소가 아니면 빈 목록 · 폴더가 사라진 작업 트리 · bare 는 뺀다
export function worktrees(dir) {
  const r = spawnSync('git', ['worktree', 'list', '--porcelain'], { cwd: dir, encoding: 'utf8' });
  if (r.status !== 0) return [];
  return r.stdout.split(/\r?\n\r?\n/).filter((b) => b.startsWith('worktree ') && !/^bare$/m.test(b))
    .map((b) => resolve(b.split(/\r?\n/)[0].slice('worktree '.length))).filter((p) => existsSync(p));
}

// 설치는 저장소 루트에만 얹는다(detect 가 하위 폴더를 멈춘다) — 루트끼리 견준다
export const otherTrees = (dir) => worktrees(dir).filter((t) => !samePath(t, dir));

const DOC = 'CLAUDE.local.md';
const OWN = new Set(['worktrees']); // Claude Code 가 자기 작업 트리를 두는 자리 — 잇지 않는다

// 메인에서 작업 트리로 이을 것 — 폴더(.harness · 스킬 등)는 링크, 규칙 · 설정 · CLAUDE.local.md 는 파일 하드링크.
// ⛔ 폴더 링크 안의 규칙과 프로젝트 밖을 가리키는 @import 는 Claude Code 가 읽지 않는다(2026-12-14 실측 — 스킬 · 훅은 폴더 링크로도 읽힌다). git 이 추적하는 것은 git 이 가져오므로 뺀다
export function linkItems(main) {
  const tracked = (spawnSync('git', ['ls-files', '--', '.claude', DOC], { cwd: main, encoding: 'utf8' }).stdout ?? '').split('\n').filter(Boolean);
  const items = [{ rel: '.harness', dir: true }];
  const at = join(main, '.claude');
  for (const e of existsSync(at) ? readdirSync(at, { withFileTypes: true }) : []) {
    if (e.isDirectory() && e.name === 'rules') {
      items.push(...readdirSync(join(at, 'rules'), { recursive: true }).map((f) => ({ rel: `.claude/rules/${String(f).replace(/\\/g, '/')}` })).filter((i) => statSync(join(main, i.rel)).isFile()));
    } else if (e.isDirectory() && !OWN.has(e.name)) items.push({ rel: `.claude/${e.name}`, dir: true });
    else if (e.name === 'settings.local.json') items.push({ rel: `.claude/${e.name}` });
  }
  if (existsSync(join(main, DOC))) items.push({ rel: DOC });
  return items.filter((i) => !tracked.some((t) => t === i.rel || t.startsWith(`${i.rel}/`)));
}

// same 이어짐 · missing 없음 · relink 내용은 같은데 끊긴 하드링크(편집 도구가 파일을 바꿔치기해 저장한다) · differs 내용이 다르다 · own 작업 트리에 따로 있는 폴더
// whole .claude 가 통째로 링크 — 그 안의 규칙은 읽히지 않는다
export function linkState(main, wt, item) {
  const src = join(main, item.rel);
  const dst = join(wt, item.rel);
  if (item.rel.startsWith('.claude/') && lstatSync(join(wt, '.claude'), { throwIfNoEntry: false })?.isSymbolicLink()) return 'whole';
  if (!lstatSync(dst, { throwIfNoEntry: false })) return 'missing';
  if (item.dir) return samePath(src, dst) ? 'same' : 'own';
  const id = (p) => { const s = statSync(p, { bigint: true }); return `${s.dev}:${s.ino}`; };
  if (id(src) === id(dst)) return 'same';
  return readFileSync(src).equals(readFileSync(dst)) ? 'relink' : 'differs';
}
