// 36차 — 스킬 글(exec-build)과 도구(build-run · sb-read)가 어긋나지 않게
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmp } from './scene.mjs';

const root = (p) => fileURLToPath(new URL(`../${p}`, import.meta.url));
const skill = readFileSync(root('templates/skills/exec-build/SKILL.md'), 'utf8').replace(/\r\n/g, '\n');

test('⭐ 앞머리에 disable-model-invocation: true — 사용자가 /exec-build 로 부를 때만 쓴다', () => {
  const head = skill.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? '';
  assert.match(head, /^name: exec-build$/m);
  assert.match(head, /^disable-model-invocation: true$/m);
});

test('⭐ 스킬 글이 build-run 명령 넷 · 작업 폴더 파일 이름 · sb-read 를 말한다', () => {
  for (const cmd of ['init', 'check', 'approve', 'run']) assert.match(skill, new RegExp(`build-run ${cmd} `), cmd);
  for (const f of ['screens.tsv', 'tables.md', 'reqs.json', 'rules.md', 'sb-read.mjs']) assert.ok(skill.includes(f), f);
});

test('⭐ build-run 이 그 명령을 실제로 받는다 — 모르는 명령은 사용법 exit 1 · 아는 명령은 그 다음 단계(git 확인)까지 간다', () => {
  const cwd = tmp('nogit-');
  const run = (...a) => spawnSync(process.execPath, [root('tools/build-run.mjs'), ...a], { encoding: 'utf8', cwd });
  const unknown = run('no-such-command', 'x');
  assert.equal(unknown.status, 1);
  assert.match(unknown.stderr, /사용법/);
  for (const cmd of ['init', 'check', 'approve', 'run']) {
    const r = run(cmd, 'x');
    assert.equal(r.status, 1, cmd);
    assert.match(r.stderr, /git 저장소/, cmd);
  }
});

test('⭐ 스킬 글에 「상한은 두지 않는다」 — 테이블 수에 상한을 두지 않는다', () => {
  assert.match(skill, /상한은 두지 않는다/);
});

test('⭐ 고도화 갈래 — 스킬이 말하는 analyze · --enhance · ## 결정 을 도구가 받는다', () => {
  assert.match(skill, /build-run analyze /);
  assert.match(skill, /build-run init <B> --enhance/);
  assert.ok(skill.includes('## 결정'));
  const cwd = tmp('nogit-');
  const r = spawnSync(process.execPath, [root('tools/build-run.mjs'), 'analyze', 'x'], { encoding: 'utf8', cwd });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /git 저장소/);
  assert.match(readFileSync(root('tools/build-run.mjs'), 'utf8'), /'--enhance'/);
  assert.match(readFileSync(root('lib/build.mjs'), 'utf8'), /'결정'/);
});
