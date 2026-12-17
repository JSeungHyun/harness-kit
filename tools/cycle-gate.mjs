#!/usr/bin/env node
// /exec-cycle · /exec-review 중에만 도는 종료 훅(스킬 앞머리의 Stop) — 마지막으로 부른 스킬 뒤에 코드를 고쳤으면(exec-review 는 안 고쳐도),
// 마지막 수정(없으면 호출) 뒤에 verify 통과와 ponytail 리뷰 결과가 있어야 끝낸다. 테스트가 돌리지 않는 코드를 고쳤거나 exec-review 면 code-review 호출도 있어야 한다.
// 없으면 {"decision":"block"}. 훅 실패는 막지 않는다. 세션 밖(작업자 · 셸)이 고친 코드는 git status + 수정 시각으로 센다(기록에 시각이 있고 git 저장소일 때만).
// verify 는 verify 가 덮는(covers) 파일을 고쳤을 때만 요구한다(covers 가 하나도 없으면 모든 코드 수정). 마지막 줄이 「⏸ 사용자 대기 — 이유」면 완료가 아니라 대기라 막지 않는다
// 백그라운드로 넘어간 verify 는 완료 알림(사용자 줄 · 첨부 줄 · 대기열 줄)의 출력 파일로 판정하고, 마지막 수정 뒤 시작한 그 verify 가 종료 훅 입력의 background_tasks 에서 아직 돌면 verify 를 묻지 않는다
// 새 계획서 파일을 쓰고 구현을 시작하지 않은 채(코드 수정 · 작업자 호출 · 백그라운드 명령 · 작업 트리의 코드 변경 없음) 끝내려는 턴은 한 번 되돌린다
// 세션 기록은 줄 단위로 읽는다 — API 요청 사본 줄(수 MB)은 파싱하지 않는다
import { createReadStream, existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { loadConfig } from '../lib/config.mjs';
import { globMatch } from './detect.mjs';

const EDITS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const START = /<command-name>\s*\/?(?:[\w-]+:)?(exec-cycle|exec-review)\s*<\/command-name>/;
// ponytail-review 스킬이 끝에 내는 줄 그대로
const REVIEW = /net:\s*-?\d+\s+lines?\s+possible|Lean already/i;
// 사용자 행동을 기다리며 멈출 때 스킬이 마지막 줄에 적게 하는 표지 — 사용자 눈에 보인다
const WAIT = /^⏸ 사용자 대기 — \S/;
// node 로 verify 를 실행하는 꼴만 — cat · grep 처럼 파일을 읽는 명령은 아니다
const RUNS_VERIFY = /(?:^|[;&|(\n])\s*node\s+(?:-\S+\s+)*["']?\S*verify\.mjs/;
// 서브에이전트가 고치는 것은 기록에 안 남는다 — 읽기 전용 종류를 뺀 호출은 경로를 모르는 수정으로 친다
const AGENTS = new Set(['Agent', 'Task']);
const READ_ONLY_AGENTS = new Set(['Explore', 'Plan', 'claude-code-guide']);
// 백그라운드로 넘어간 명령의 안내문(출력 경로) · 끝 알림
const BG_OUT = /Output is being written to:\s*(\S.*?\.output)/;
const NOTICE = /<task-notification>[\s\S]*?<tool-use-id>([^<]+)<\/tool-use-id>(?:[\s\S]*?<output-file>([^<]+)<\/output-file>)?[\s\S]*?<status>([^<]+)<\/status>/;
// 기록할 verify 실행 꼴 — --baseline 은 판정 대상이 아니다
const verifyRun = (cmd) => RUNS_VERIFY.test(cmd) && !/--baseline/.test(cmd);
// 계획 스킬이 계획서를 두는 자리
const PLAN_FILE = /(?:^|[\\/])plans[\\/][^\\/]+\.md$/i;
const WIN = process.platform === 'win32';

const text = (c) => (typeof c === 'string' ? c : Array.isArray(c) ? c.map((b) => (typeof b === 'string' ? b : b?.text ?? '')).join('\n') : '');

// 설계 단계가 쓰는 스펙 · 계획 문서와 설정은 코드 수정이 아니다 — 프로젝트 밖 · 문서 확장자 · .harness · .claude. rel: 프로젝트 기준 경로(모르면 null)
function codeEdit(input, root) {
  const file = input?.file_path ?? input?.notebook_path;
  if (typeof file !== 'string') return { code: true, rel: null };
  const rel = relative(root, file).replace(/\\/g, '/');
  return { code: !(rel.startsWith('..') || isAbsolute(rel) || /\.(md|mdx|txt|rst)$/i.test(rel) || /^\.(harness|claude)\//.test(rel)), rel };
}

// 검사들의 covers 모음 · 테스트가 돌리는 covers(tests 'none' · -compile 처방 제외) · 검사 id — 설정을 못 읽거나 하나도 없으면 빈 목록(= 모든 코드 수정이 verify · 정확성 리뷰 대상)
function checkInfo(root) {
  try {
    const { checks } = loadConfig(root);
    const ran = checks.filter((c) => c.tests !== 'none' && !/-compile$/.test(c.recipe ?? ''));
    return { globs: checks.flatMap((c) => c.covers ?? []), tested: ran.flatMap((c) => c.covers ?? []), ids: checks.map((c) => c.id) };
  } catch { return { globs: [], tested: [], ids: [] }; }
}

// verify 결과가 온전한가 — ⛔ 줄 없음 + 검사 id 마다 ✅ 줄(설정을 모르면 ✅ 줄 하나 이상)
function intact(out, ids) {
  const lines = out.split(/\r?\n/);
  if (lines.some((l) => l.startsWith('⛔'))) return false;
  return ids.length ? ids.every((id) => lines.some((l) => l.startsWith(`✅ ${id} —`))) : lines.some((l) => l.startsWith('✅'));
}

const covered = (g, rel) => globMatch(WIN ? g.toLowerCase() : g, WIN ? rel.toLowerCase() : rel);

// review: exec-review 는 수정이 없어도 증거를 요구한다 · needVerify: verify 가 덮는 파일을 고쳤다(exec-review 는 처음부터)
// needCr · cr: 테스트가 안 돌리는 코드를 고쳤다 · code-review 를 불렀다 — 부른 뒤 더 고쳐도 다시 안 요구한다(지적마다 리뷰를 또 돌리면 끝나지 않는다 — 회귀는 verify · 과설계 리뷰가 본다)
// startTs · verTs · revTs: 시작 · 마지막으로 통과한 verify 의 호출 · 마지막 리뷰 결과의 기록 시각(ms · 없으면 null)
// closed: 끝낼 증거가 다 찬 채 사용자의 다음 말이 오면 그 앞 마지막 assistant 줄의 시각 — 그 뒤 트리 수정은 사이클 밖(사용자 편집기)이라 세지 않는다
const state = (started, edited, review = false, startTs = null) => ({ started, edited, review, needVerify: review, needCr: review, cr: false, ran: false, verified: false, reviewed: false, startTs, verTs: null, revTs: null, closed: null });
const stamp = (o) => { const t = Date.parse(o.timestamp ?? ''); return Number.isNaN(t) ? null : t; };
const done = (s) => s.reviewed && (!s.needVerify || s.verified) && (!s.needCr || s.cr);

// 사이클 시작 뒤 수정 시각이 바뀐 작업 트리의 코드 파일(지운 파일은 폴더 시각) — 저장소가 아니거나 git 이 없거나 시간 초과면 null(보지 않는다)
function treeEdits(root, startTs) {
  try {
    // 저장소 루트는 .git 을 찾아 올라가 얻는다 — git 을 한 번 더 띄우면 Windows 에서 턴 끝마다 약 0.4초다
    const real = realpathSync.native(root);
    let base = real;
    while (!existsSync(join(base, '.git'))) { const up = dirname(base); if (up === base) return null; base = up; }
    const st = spawnSync('git', ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'], { cwd: root, encoding: 'utf8', timeout: 10000, windowsHide: true });
    if (st.status !== 0) return null;
    const found = [];
    for (const e of st.stdout.split('\0')) {
      if (e.length < 4) continue;
      const abs = resolve(base, e.slice(3));
      let m = null;
      for (let p = abs; m == null; p = dirname(p)) { try { m = statSync(p).mtimeMs; } catch { if (p === base) break; } }
      if (m == null) continue;
      const { code, rel } = codeEdit({ file_path: abs }, real);
      if (code && m > startTs) found.push({ rel, m });
    }
    return found;
  } catch { return null; }
}

async function judge(path, root) {
  let s = state(false, false);
  let last = '';
  const { globs, tested, ids } = checkInfo(root);
  const pending = new Map(); // verify 호출 id → 호출 시각
  const bg = new Map(); // 백그라운드로 간 verify 호출 id → { file: 안내문의 출력 경로, ts: 호출 시각 }
  const crCalls = new Set();
  let asstTs = null;
  const plans = new Set(); // 이미 쓴 계획서 경로 — 같은 계획서를 다시 쓰는 것은 새 파일이 아니다
  let planOnly = false; // 새 계획서를 쓴 뒤 구현(코드 수정 · 작업자 · 백그라운드 명령 · 트리 변경)을 아직 시작하지 않은 상태
  let planTs = null; // 마지막으로 새 계획서를 쓴 줄의 시각 — 그 뒤 트리의 코드 변경이 구현의 증거
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line || line.startsWith('{"type":"api-request')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.isSidechain) continue;
    if (o.type === 'assistant') asstTs = stamp(o) ?? asstTs;
    // 완료 알림은 사용자 줄 · 첨부 줄 · 대기열 줄 셋 중 하나로 온다
    const alert = o.type === 'attachment' ? o.attachment?.prompt : o.type === 'queue-operation' ? o.content : o.type === 'user' ? text(o.message?.content) : null;
    const note = typeof alert === 'string' ? NOTICE.exec(alert) : null;
    if (o.type !== 'user' && o.type !== 'assistant' && !note) continue;
    const c = o.message?.content;
    const cmd = o.type === 'user' ? START.exec(text(typeof c === 'string' ? c : (c ?? []).filter((b) => b?.type === 'text'))) : null;
    const human = o.type === 'user' && !note && !o.isMeta && !o.isCompactSummary && !(Array.isArray(c) && c.some((b) => b?.type === 'tool_result'));
    if (human) planOnly = false;
    if (cmd) {
      planOnly = false;
      s = state(true, false, cmd[1] === 'exec-review', stamp(o));
      pending.clear();
      bg.clear();
      crCalls.clear();
    } else if (human && s.closed == null && done(s)) {
      s.closed = asstTs;
    }
    if (note && bg.has(note[1].trim())) {
      const id = note[1].trim();
      const { file, ts } = bg.get(id);
      let out = null;
      if (note[3].trim() === 'completed') { try { out = readFileSync((note[2] ?? file).trim(), 'utf8'); } catch { /* 못 읽으면 실패로 */ } }
      s.ran = true;
      s.verified = out != null && intact(out, ids);
      s.verTs = s.verified ? ts : null;
      bg.delete(id);
    }
    if ((o.type !== 'user' && o.type !== 'assistant') || !Array.isArray(c)) continue;
    for (const b of c) {
      if (o.type === 'assistant' && b.type === 'text') {
        last = b.text ?? '';
        if (REVIEW.test(last)) { s.reviewed = true; s.revTs = stamp(o); }
      } else if (o.type === 'user' && b.type === 'tool_result' && crCalls.delete(b.tool_use_id)) {
        if (!b.is_error) s.cr = true;
      } else if (o.type === 'user' && b.type === 'tool_result' && pending.has(b.tool_use_id)) {
        const ts = pending.get(b.tool_use_id);
        pending.delete(b.tool_use_id);
        const out = text(b.content);
        const away = BG_OUT.exec(out);
        if (away && (b.is_error || !intact(out, ids))) bg.set(b.tool_use_id, { file: away[1], ts });
        else {
          s.ran = true;
          s.verified = !b.is_error && intact(out, ids);
          s.verTs = s.verified ? ts : null;
        }
      } else if (o.type === 'assistant' && b.type === 'tool_use') {
        const called = b.name === 'Skill' ? /(?:^|:)(exec-cycle|exec-review)$/.exec(b.input?.skill ?? '') : null;
        const agent = AGENTS.has(b.name) && !READ_ONLY_AGENTS.has(b.input?.subagent_type);
        const edit = (EDITS.has(b.name) || agent) && s.started ? (agent ? { code: true, rel: null } : codeEdit(b.input, root)) : null;
        const file = b.input?.file_path;
        const planKey = b.name === 'Write' && typeof file === 'string' && PLAN_FILE.test(file) ? file.replace(/\\/g, '/').toLowerCase() : null;
        if (planKey && !plans.has(planKey)) { plans.add(planKey); planOnly = true; planTs = stamp(o); }
        else if (edit?.code || (b.name === 'Bash' && b.input?.run_in_background === true)) planOnly = false;
        if (called) {
          planOnly = false;
          s = state(true, false, called[1] === 'exec-review', stamp(o));
          pending.clear();
          bg.clear();
          crCalls.clear();
        } else if (b.name === 'Skill' && /(?:^|:)code-review$/.test(b.input?.skill ?? '')) {
          crCalls.add(b.id);
        } else if (edit?.code) {
          const hit = edit.rel === null || !globs.length || globs.some((g) => covered(g, edit.rel));
          const untested = edit.rel === null || !tested.some((g) => covered(g, edit.rel));
          s = { ...s, edited: true, reviewed: false, ...(untested ? { needCr: true } : {}), ...(hit ? { needVerify: true, ran: false, verified: false } : {}) };
          if (hit) { pending.clear(); bg.clear(); }
        } else if (b.name === 'Bash' && verifyRun(b.input?.command ?? '')) {
          pending.set(b.id, stamp(o));
        }
      }
    }
  }
  // 세션 밖 수정 — 작업 트리에서 시작 뒤(사이클이 닫혔으면 그 전까지) 바뀐 코드 파일. 시각을 모르는 통과 · 리뷰는 무른다
  const outside = [];
  let hitTs = -Infinity;
  if (s.started && s.startTs != null) {
    for (const { rel, m } of treeEdits(root, s.startTs) ?? []) {
      if (s.closed != null && m > s.closed) continue;
      if (planTs != null && m > planTs) planOnly = false;
      const hit = !globs.length || globs.some((g) => covered(g, rel));
      const untested = !tested.some((g) => covered(g, rel));
      outside.push(rel);
      s.edited = true;
      if (s.revTs == null || m > s.revTs) s.reviewed = false;
      if (hit) { s.needVerify = true; hitTs = Math.max(hitTs, m); if (s.verTs == null || m > s.verTs) s.verified = false; }
      if (untested) s.needCr = true;
    }
  }
  // 도는 중인 백그라운드 verify 가 마지막 수정 뒤에 시작됐나 — 앞선 수정은 bg.clear() 가 이미 걸렀다
  const bgFresh = [...bg.values()].some(({ ts }) => (ts == null ? hitTs === -Infinity : ts > hitTs));
  return { s, last, outside, bgFresh, planOnly };
}

async function main(raw) {
  const input = JSON.parse(raw);
  if (input.agent_id || typeof input.transcript_path !== 'string') return;
  const { s, last, outside, bgFresh, planOnly } = await judge(input.transcript_path, input.cwd ?? process.env.CLAUDE_PROJECT_DIR ?? process.cwd());
  if (s.started && !s.review && planOnly && input.stop_hook_active !== true) {
    process.stdout.write(JSON.stringify({ decision: 'block', reason: '/exec-cycle 중 계획서를 쓰고 턴을 끝내려 한다 — 사이클은 계획서 검토 · 실행 방식 선택을 기다리지 않는다. 3(구현)으로 이어 간다. 구현을 이미 작업자에게 넘겼거나, 사용자가 계획서까지만 요청했거나, 설계 승인을 아직 받지 못했거나, 사용자만 할 수 있는 행동(DB 실행 등)을 기다리는 멈춤이면 마지막 줄에 `⏸ 사용자 대기 — <이유>` 를 적고 다시 끝낸다(이 되돌림은 한 번뿐이다).' }));
    return;
  }
  if (!s.started || !(s.edited || s.review)) return;
  const said = typeof input.last_assistant_message === 'string' ? input.last_assistant_message : last;
  if (WAIT.test(said.trimEnd().split('\n').at(-1).trim())) return;
  const running = bgFresh && Array.isArray(input.background_tasks) && input.background_tasks.some((t) => t?.type === 'shell' && t.status === 'running' && typeof t.command === 'string' && verifyRun(t.command));
  const need = [];
  if (s.needVerify && !s.verified && !running) need.push(s.ran ? '마지막 수정 뒤 verify 가 통과하지 않았다 — 고치고 `node .harness/tools/verify.mjs` 를 출력을 자르거나 버리지 말고 exit 0 까지 다시 돌린다' : '마지막 수정 뒤 verify 가 없다 — `node .harness/tools/verify.mjs` 를 출력을 자르거나 버리지 말고 그대로 돌린다');
  if (s.needCr && !s.cr) need.push('정확성 리뷰가 없다 — Skill 도구로 `code-review` 를 인자 `medium --include-nits <바꾼 코드 파일>` 로 부른다(백그라운드로 돌면 결과 알림이 온 뒤 결함 지적을 고친다)');
  if (!s.reviewed && !REVIEW.test(input.last_assistant_message ?? '')) need.push('ponytail 과설계 리뷰 결과가 없다 — `node .harness/tools/cycle-skill.mjs user ponytail-review` 가 낸 파일을 읽고 리뷰해 보고에 `net: -N lines possible.` 또는 `Lean already.` 줄을 낸다');
  if (!need.length) return;
  process.stdout.write(JSON.stringify({ decision: 'block', reason: `${s.edited ? '/exec-cycle · /exec-review 중 코드를 고쳤는데' : '/exec-review 는 검증 전용이라 수정이 없어도'} 끝낼 증거가 빠졌다 — ${need.join(' · ')}.${outside.length ? ` 작업 트리에서 시작 뒤 바뀐 코드:${outside.slice(0, 3).join(' · ')}.` : ''} 사용자 행동을 기다리는 멈춤이면 마지막 줄에 \`⏸ 사용자 대기 — <이유>\` 를 적는다. 같은 이유로 계속 막히면 사용자에게 묻고 멈춘다(무엇이 막혔는지 말한다).` }));
}

let raw = '';
process.stdin.on('data', (d) => { raw += d; });
process.stdin.on('end', () => {
  main(raw).catch(() => { /* 훅 실패는 막지 않는다 */ });
});
