// /exec-cycle 스킬 템플릿 — 앞머리(세션이 스스로 시작 · Stop 훅)와 깔리는 문서 목록(26차)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { repoFile } from './scene.mjs';
import { DOCS, partOf } from '../lib/parts.mjs';

const SKILL = 'templates/skills/exec-cycle/SKILL.md';
const head = () => repoFile(SKILL).replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
const body = () => repoFile(SKILL).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');

test('⭐ 앞머리 — 세션이 스스로 시작할 수 있다(disable-model-invocation 없음 · 설명에 시작 · 제외 경계) · Stop 훅은 cycle-gate 를 30초 안에', () => {
  const h = head();
  assert.match(h, /^name: exec-cycle$/m);
  assert.match(h, /^description: .{10,}$/m);
  assert.doesNotMatch(h, /disable-model-invocation/);
  assert.match(h, /^description: .*코드를 고치기 전에 시작한다.*쓰지 않는다/m);
  assert.match(h, /^hooks:\n\s+Stop:/m);
  assert.match(h, /command: 'node "\$\{CLAUDE_PROJECT_DIR\}\/\.harness\/tools\/cycle-gate\.mjs"'/);
  assert.match(h, /timeout: 30/);
});

test('⭐ 본문 — 단계 일곱(설계 · 계획 · 구현 · verify · 정확성 리뷰 · ponytail · 보고) · superpowers · ponytail 은 Skill 도구가 아니라 cycle-skill 로 파일을 읽는다', () => {
  const b = body();
  for (const word of ['brainstorming', 'writing-plans', 'executing-plans', 'verify.mjs', 'ponytail-review', 'cycle-skill.mjs', 'code-review', 'medium --include-nits <']) assert.ok(b.includes(word), word);
  assert.match(b, /Skill 도구/);
  assert.match(b, /^7\. 보고/m);
  assert.match(b, /net:/);
  assert.match(b, /Lean already/);
  assert.match(b, /그래프/);
  assert.ok(b.length < 2500, `본문 ${b.length}자 — 짧게`);
});

test('⭐ 34차 — 계획서를 저장하면 검토를 기다리지 않고 구현으로 간다 · 묻고 멈추는 곳은 설계와 사용자만 할 수 있는 행동뿐', () => {
  const b = body();
  assert.match(b.match(/^2\. 계획.*$/m)?.[0] ?? '', /계획서를 저장하면 검토를 기다리지 않고 3 으로 간다/);
  assert.ok(b.includes('묻고 멈추는 곳은 설계(1 — 설계 대화와 승인)와 사용자만 할 수 있는 행동'));
  assert.ok(b.includes('그 밖의 검토 대기 · 선택 질문은 하지 않는다'));
});

test('⭐ 34차 — 3단계: 구현자는 하나(이 세션이거나 2 의 계획서를 넘겨받은 작업자 하나) · 리뷰어 · 병렬 디스패치 금지 · 4 부터는 이 세션', () => {
  const step = body().match(/^3\. 구현.*$/m)?.[0] ?? '';
  assert.match(step, /구현자는 하나/);
  assert.match(step, /이 세션이 직접 하거나.*2 의 계획서를 넘겨받은 작업자 하나/);
  assert.ok(!body().includes('승인된 계획서'));
  assert.match(step, /리뷰어 · 병렬 디스패치는 쓰지 않는다/);
  assert.match(step, /4 부터는 이 세션/);
});

test('깔리는 문서 목록에 있다 — 설치 위치 · 갈래(kit) · 템플릿 파일', () => {
  const d = DOCS.find(([src]) => src === SKILL);
  assert.deepEqual(d, [SKILL, '.claude/skills/exec-cycle/SKILL.md', 'exec-cycle']);
  assert.ok(existsSync(new URL(`../${SKILL}`, import.meta.url)));
  assert.equal(partOf('.claude/skills/exec-cycle/SKILL.md', {}), 'kit');
});

test('⭐ exec-review — 검증 전용 · 같은 훅 · 설계 단계 없이 verify · 정확성 리뷰 · ponytail · 보고 · 깔리는 문서 목록에 있다', () => {
  const R = 'templates/skills/exec-review/SKILL.md';
  const h = repoFile(R).replace(/\r\n/g, '\n').match(/^---\n([\s\S]*?)\n---\n/)?.[1] ?? '';
  const b = repoFile(R).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  assert.match(h, /^name: exec-review$/m);
  assert.match(h, /^disable-model-invocation: true$/m);
  assert.match(h, /command: 'node "\$\{CLAUDE_PROJECT_DIR\}\/\.harness\/tools\/cycle-gate\.mjs"'/);
  assert.match(h, /timeout: 30/);
  for (const word of ['verify.mjs', 'ponytail-review', 'cycle-skill.mjs', 'net:', 'Lean already', '그래프', 'code-review', 'medium --include-nits <']) assert.ok(b.includes(word), word);
  assert.ok(!/brainstorming|writing-plans|executing-plans/.test(b), '설계 · 계획 · 구현 단계가 없다');
  assert.ok(b.length < 1500, `본문 ${b.length}자 — 짧게`);
  assert.deepEqual(DOCS.find(([src]) => src === R), [R, '.claude/skills/exec-review/SKILL.md', 'exec-review']);
  assert.equal(partOf('.claude/skills/exec-review/SKILL.md', {}), 'kit');
});

test('⭐ 27차 — 두 스킬 모두 「⏸ 사용자 대기 — 이유」 표지를 안내한다 · exec-cycle 은 커밋 금지 때 작업 스크립트 대신 계획서에 진행을 적게 한다', () => {
  const R = 'templates/skills/exec-review/SKILL.md';
  const strip = (rel) => repoFile(rel).replace(/\r\n/g, '\n').replace(/^---\n[\s\S]*?\n---\n/, '');
  for (const b of [body(), strip(R)]) assert.match(b, /⏸ 사용자 대기 — <이유>/);
  assert.match(body(), /커밋을 막았.*task-start.*task-done.*계획서에 진행/s);
  assert.ok(body().length < 2500 && strip(R).length < 1500, '본문 예산');
});
