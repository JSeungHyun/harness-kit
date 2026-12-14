#!/usr/bin/env node
// 로컬 전용 설치를 같은 저장소의 다른 작업 트리에 잇는다 — 설치 경로는 git 에 없어 `git worktree add` 에 따라가지 않는다(33차). 설계안.
//   node .harness/tools/worktree-link.mjs <작업 트리>     다시 돌려도 같다 — 끊긴 하드링크를 다시 잇는다
// 폴더(.harness · 스킬 등)는 메인을 가리키는 링크(Windows 정션 · 그 밖 심볼릭 링크 — 관리자 권한이 필요 없다) · 규칙 · settings.local.json · CLAUDE.local.md 는 파일 하드링크.
// 무엇을 어떻게 잇는지와 그 이유(실측)는 lib/worktree.mjs. 복사하지 않는다 — 복사한 기록 파일은 갈라지고 작업 트리와 함께 지워진다
// ⛔ 끝에 작업 트리에서 harness.json 이 읽히고 이은 것이 git 에 안 보이는지 확인한다 — 아니면 exit 1. 작업 트리에 따로 있는 것 · 메인과 내용이 다른 것은 덮지 않고 exit 1
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, statSync, symlinkSync, linkSync, unlinkSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { cli, CONFIG } from '../lib/config.mjs';
import { worktrees, samePath, linkItems, linkState } from '../lib/worktree.mjs';

const show = (p) => p.replace(/\\/g, '/');

export function link(target) {
  const wt = resolve(target);
  const [main, ...rest] = worktrees(wt);
  if (!main || !rest.some((t) => samePath(t, wt))) throw new Error(`같은 저장소의 다른 작업 트리가 아니다: ${wt}`);
  const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' }).stdout ?? '';
  if (!existsSync(join(main, CONFIG))) throw new Error(`메인 작업 트리에 설치가 없다: ${join(main, CONFIG)}`);
  if (git(main, 'ls-files', '--', CONFIG).trim()) return { ok: true, out: ['= .harness — git 이 추적한다(공유 설치는 작업 트리에 이미 온다)'] };

  const out = [];
  // 통째로 이은 .claude(옛 모양)는 링크만 푼다 — 메인 쪽 내용은 그대로다
  const whole = join(wt, '.claude');
  if (lstatSync(whole, { throwIfNoEntry: false })?.isSymbolicLink() && samePath(whole, join(main, '.claude'))) {
    unlinkSync(whole);
    out.push('~ .claude — 통째 링크를 풀고 다시 잇는다(폴더 링크 안의 규칙은 읽히지 않는다)');
  }
  for (const item of linkItems(main)) {
    const src = join(main, item.rel);
    const dst = join(wt, item.rel);
    const state = linkState(main, wt, item);
    if (state === 'same') out.push(`= ${item.rel}`);
    else if (state === 'missing' || state === 'relink') {
      if (state === 'relink') unlinkSync(dst);
      mkdirSync(dirname(dst), { recursive: true });
      if (item.dir) symlinkSync(src, dst, 'junction');
      else linkSync(src, dst);
      out.push(`${state === 'missing' ? '+' : '~'} ${item.rel}${state === 'relink' ? ' — 끊긴 하드링크를 다시 이었다' : ''}`);
    } else if (state === 'differs') {
      const newer = statSync(dst).mtimeMs > statSync(src).mtimeMs ? '작업 트리' : '메인';
      out.push(`⛔ ${item.rel} — 메인과 내용이 다르다(나중에 바뀐 쪽: ${newer}). 덮지 않는다 — 맞는 내용을 메인에 두고 작업 트리 것을 지운 뒤 다시 돌린다`);
    } else out.push(`⛔ ${item.rel} — 작업 트리에 따로 있다. 덮지 않는다 — 안의 것을 메인으로 옮기거나 지운 뒤 다시 돌린다`);
  }

  if (!existsSync(join(wt, CONFIG))) out.push(`⛔ 작업 트리에서 ${show(CONFIG)} 이 안 읽힌다`);
  // 메인에서도 보이는 것(프로젝트가 숨기지 않은 파일)은 이 도구의 일이 아니다 — 작업 트리에서만 새로 보이는 것을 잡는다
  const seen = (cwd) => new Set(git(cwd, 'status', '--porcelain', '--', '.harness', '.claude', 'CLAUDE.local.md').split('\n').filter(Boolean).map((l) => l.slice(3).replace(/\/$/, '')));
  const base = seen(main);
  const extra = [...seen(wt)].filter((p) => !base.has(p));
  if (extra.length) out.push(`⛔ 이은 것이 작업 트리의 git 에 보인다: ${extra.join(', ')} — install-mode local 이 돌았는지 보고, 링크 이름 그대로 보이면 .git/info/exclude 에 /<이름> 줄을 더한 뒤 다시 돌린다`);
  return { ok: !out.some((l) => l.startsWith('⛔')), out };
}

cli(import.meta.url, () => {
  const target = process.argv[2];
  if (!target) throw new Error('사용법: node .harness/tools/worktree-link.mjs <작업 트리>');
  const r = link(target);
  console.log(r.out.join('\n'));
  if (!r.ok) process.exit(1);
  console.log(`\n이 작업 트리의 코드는 그 폴더에서 검증한다: cd ${show(resolve(target))} && node .harness/tools/verify.mjs`);
});
