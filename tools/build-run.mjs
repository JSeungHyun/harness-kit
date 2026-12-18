#!/usr/bin/env node
// 기획서 기반 구축 실행기(36차) — 요건마다 구현 세션 → verify → 리뷰(코드 리뷰 + 수용 기준 · 지적 처분 판정) → 수정(최대 2번) → 실행기가 커밋. 설계안.
// 고도화 갈래(37차 · init --enhance) — 구현 전에 analyze 가 요건마다 읽기 전용 세션으로 현행 분석을 받는다.
//   node .harness/tools/build-run.mjs <init|check|approve|analyze|run|report|status> <B> [--part N] [--retry <id>]
// 흐름과 작업 폴더의 파일은 templates/skills/exec-build/SKILL.md. 순수 부분(검사 · 해시 · 정리본)은 lib/build.mjs
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { cli } from '../lib/config.mjs';
import { analysisErrors, analysisText, check, citesOf, commitMessage, criteriaOf, defaults, fingerprintOf, hashBundle, itemsOf, orderPart, parseScreens, readBundle, reportText, summaryLine, validId } from '../lib/build.mjs';

const out = (s) => process.stdout.write(`${s}\n`);
const fail = (msg) => { throw new Error(msg); };
const cut = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n)}…` : t; };
const readJson = (p, d) => (existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : d);
const writeJson = (p, v) => writeFileSync(p, `${JSON.stringify(v, null, 2)}\n`);
const nowIso = () => new Date().toISOString();

const IMPL = { type: 'object', required: ['status', 'summary', 'files'], properties: {
  status: { type: 'string', enum: ['done', 'question', 'blocked'] }, design: { type: 'string' }, summary: { type: 'string' },
  files: { type: 'array', items: { type: 'string' } }, decisions: { type: 'array', items: { type: 'string' } },
  questions: { type: 'array', items: { type: 'string' } }, disputes: { type: 'array', items: { type: 'string' } } } };
const VERDICT = { type: 'object', required: ['criteria', 'findings', 'overall'], properties: {
  criteria: { type: 'array', items: { type: 'object', required: ['id', 'verdict', 'evidence'], properties: {
    id: { type: 'string' }, verdict: { type: 'string', enum: ['met', 'unmet', 'unknown'] }, evidence: { type: 'string' } } } },
  findings: { type: 'array', items: { type: 'object', required: ['summary', 'file', 'disposition', 'reason'], properties: {
    summary: { type: 'string' }, file: { type: 'string' }, line: { type: 'integer' }, disposition: { type: 'string', enum: ['fix', 'fixed', 'keep'] }, reason: { type: 'string' } } } },
  extra: { type: 'array', items: { type: 'string' } }, overall: { type: 'string', enum: ['pass', 'fail'] } } };
const ANALYSIS = { type: 'object', required: ['body', 'questions'], properties: { body: { type: 'string' }, questions: { type: 'array', items: { type: 'string' } } } };
const DENY = ['Edit', 'Write', 'NotebookEdit'];
const USAGE = '사용법: node .harness/tools/build-run.mjs <init|check|approve|analyze|run|report|status> <B> [--part N] [--retry <id>] [--enhance(init)]';
// 리뷰 답 첫 줄의 「N findings」 — 꼴이 다르면 null(견주지 않는다)
const findingCount = (text) => {
  const t = String(text ?? '');
  const m = /^\s*(?:(\d+)|no)\s+findings?\b/i.exec(t);
  if (m) return Number(m[1] ?? 0);
  return t.split('\n').filter((l) => /^\s*\d+\.\s/.test(l)).length || null; // 첫 줄이 다른 꼴이면 번호 붙은 줄을 센다
};

const RULES = ({ rel, db, enhance }) => `규칙
- 요건 문서와 ${rel}/ · .harness/ · .claude/ 아래 파일은 고치지 않는다.
- ${rel}/rules.md 가 있으면 먼저 읽고 따른다. ${db ? `DB 는 ${db}. ` : ''}${enhance
    ? `DB 는 지금 있는 테이블을 쓴다. 새 테이블 · 컬럼은 요건 문서의 「DB」 절(과 ${rel}/tables.md 가 있으면 그 목록)에 적힌 것만 만든다 — 그 밖에 필요하면 만들지 말고 status 를 question 으로 하고 questions 에 적는다.`
    : `DB 는 ${rel}/tables.md 의 테이블만 쓴다 — 없는 테이블이 필요하면 만들지 말고 status 를 question 으로 하고 questions 에 적는다.`}
- git 으로 커밋 · 푸시 · stash · 되돌리기 · 브랜치 이동을 하지 않는다(커밋은 실행기가 한다).
- DB 에 접속하지 않는다. 서버를 띄우지 않는다. 브라우저를 열지 않는다.
- 하위 세션 · 서브에이전트를 띄우지 않는다. 스킬(/exec-cycle 등)을 부르지 않는다 — 이 지시문이 절차다.
- 요건이 모호해 구현을 정할 수 없으면 추측으로 만들지 말고 status 를 question 으로 하고 questions 에 적는다. 스스로 정해도 되는 작은 선택은 정하고 decisions 에 적는다.
마지막 답은 정해진 꼴로 낸다 — status(done · question · blocked) · design · summary · files(바꾼 파일) · decisions · questions · disputes.`;
const again = (K, id) => (K.enhance ? ` 현행 분석 ${K.rel}/analysis/${id}.md 도 다시 읽는다.` : '');
const P = {
  impl: (K, id) => `${K.rel}/reqs/${id}.md 의 요건을 이 저장소에 구현하라.

순서
1. ${K.enhance
    ? `요건 문서(「결정」 절 포함)와 현행 분석 ${K.rel}/analysis/${id}.md 를 끝까지 읽는다. 분석이 가리킨 파일:줄을 직접 열어 확인하고 이 저장소의 방식(이름 · 구조 · 쿼리 · 화면 스크립트 작성법)을 파악한다. 분석은 구현 전에 다른 세션이 쓴 글이다 — 지금 코드와 다르면 지금 코드를 따르고 decisions 에 적는다.`
    : '요건 문서를 끝까지 읽는다. 「본보기」에 적힌 기존 코드를 읽고 이 저장소의 방식(이름 · 구조 · 쿼리 · 화면 스크립트 작성법)을 파악한다.'}
2. 구현 전에 설계 메모를 5~10줄로 정한다(어느 파일에 무엇을 더하고 바꾸는지). 메모는 마지막 답의 design 칸에 적는다.
3. ${K.enhance ? '구현한다. 요건이 요구하지 않은 것은 고치지 않는다. 분석의 「건드리면 안 되는 동작」은 그대로 둔다 — 요건이 바꾸라고 한 것만 예외다.' : '구현한다. 요건이 요구하지 않은 것은 고치지 않는다.'}
4. node .harness/tools/verify.mjs 를 돌려 통과를 확인한다.

${RULES(K)}`,
  revise: (K, id) => `${K.rel}/reqs/${id}.md 요건 문서가 바뀌었다(수정). 이 요건은 이미 구현돼 커밋돼 있다 — 문서를 다시 읽고 지금 코드와 다른 부분만 고쳐라. 요건이 요구하지 않은 것은 고치지 않는다.${again(K, id)} 고친 뒤 node .harness/tools/verify.mjs 를 돌려 통과시킨다.

${RULES(K)}`,
  interrupted: (K, id) => `끊겼다 — ${K.rel}/reqs/${id}.md 요건 문서를 다시 읽고, 지금 작업 트리의 변경을 확인해 마무리하라.${again(K, id)} 끝낸 뒤 node .harness/tools/verify.mjs 를 돌려 통과시킨다.

${RULES(K)}`,
  verifyFail: (file, K) => `실행기가 돌린 verify 가 실패했다. 출력은 ${file} 에 있다. 원인을 고치고 node .harness/tools/verify.mjs 를 다시 돌려 통과시켜라.

${RULES(K)}`,
  fix: (file, K) => `다른 세션이 이 변경을 리뷰했다. 결과는 ${file} 에 있다. unmet 으로 판정된 수용 기준과 disposition 이 fix 인 지적을 고쳐라. 판정 전체(overall)가 fail 이면 그 이유도 해소한다. 동의하지 않는 지적은 고치지 말고 disputes 에 이유를 적는다. 고친 뒤 node .harness/tools/verify.mjs 를 다시 돌린다.

${RULES(K)}`,
  judge: (K, id, ids) => `이 저장소의 커밋 안 된 변경(git status · git diff HEAD · 새 파일)은 ${K.rel}/reqs/${id}.md 요건을 구현한 것이다. 요건 문서를 읽고 「수용 기준」을 하나씩 판정하라. 기준 id 는 ${ids.join(' · ')} — 하나도 빠뜨리지 않는다.
- 판정은 met · unmet · unknown. 근거는 코드에서 직접 확인한 것만 적는다(파일:줄). 화면을 띄워야만 알 수 있어 코드로 확인하지 못한 것은 unknown.
- 기준마다 바뀐 코드를 실제로 따라가 본다(화면 스크립트 → 요청 → 컨트롤러 → 서비스 → 쿼리). 구현한 쪽의 설명이나 주석을 믿지 않는다.
- 코드 리뷰가 낸 지적을 하나도 빼지 말고 findings 로 옮기고, 하나씩 fix(이번 변경이 만든 결함 — 고쳐야 완료) 또는 keep(고치지 않는다)과 이유를 적는다. 권한 · 인증 · 입력 검증 · 데이터 유실에 닿는 지적은 요건이 그렇게 하라고 적지 않은 한 fix 다. keep 한 지적은 이유와 함께 사람에게 보고된다. 지적이 없으면 findings 는 빈 배열.
- 요건이 요구하지 않은 변경이 있으면 extra 에 적는다.${K.enhance ? `
- ${K.rel}/analysis/${id}.md 는 구현 전에 다른 세션이 쓴 현행 분석이다. 판정 근거로 삼지 않는다(근거는 지금 코드와 요건 문서뿐). 다만 그 「건드리면 안 되는 동작」이 이번 변경으로 깨졌으면 findings 에 fix 로 적는다.` : ''}
- 파일을 고치지 않는다. DB · 서버 · 브라우저를 쓰지 않는다. 하위 세션을 띄우지 않는다.
결과는 정해진 꼴로 낸다 — criteria[{id, verdict, evidence}] · findings[{summary, file, line, disposition, reason}] · extra · overall(pass · fail).`,
  rejudge: () => `구현한 쪽이 지적을 반영해 수정했다. 앞서 unmet · fix 로 적은 항목을 지금 코드로 다시 확인하고, 다른 기준은 이번 수정으로 깨지지 않았는지만 본다. 앞의 코드 리뷰 지적은 그대로 findings 에 옮기되 처분(disposition)을 다시 정한다 — 수정으로 해소된 것은 fixed, 아직 고쳐야 하면 fix, 고치지 않기로 한 것은 keep. 파일은 고치지 않는다. 전체 결과를 같은 꼴로 다시 낸다.`,
  analyze: (K, req) => `${K.rel}/reqs/${req.id}.md 는 앞으로 다른 세션이 구현할 요건이다. 구현하지 않는다. 이 요건이 닿는 기존 코드를 읽고, 구현할 세션이 틀리지 않게 「지금 어떻게 돼 있나」를 적어라.

순서
1. 요건 문서를 끝까지 읽는다(수용 기준 id 포함).${(req.after ?? []).length ? ` 이 요건은 ${req.after.join(' · ')} 뒤에 구현된다 — 그 요건 문서(${req.after.map((a) => `${K.rel}/reqs/${a}.md`).join(' · ')})도 읽는다.` : ''}
2. 요건이 닿는 기존 코드를 실제로 따라가 읽는다 — 화면(뷰 · 스크립트) → 요청 주소 → 컨트롤러 → 서비스 → 쿼리. 비슷한 일을 이미 하는 기존 기능이 있으면 그것도 끝까지 따라간다.
3. 아래 절을 이 순서 · 이 제목으로 body 에 쓴다.
## 흐름 — 지금 동작을 단계로. 줄마다 근거.
## 지금 규칙 — 권한 · 인증 · 입력 검증 · 상태 조건이 어디서 어떻게 걸리나. 이 요건과 같은 종류의 기존 기능이 지키는 규칙을 빠짐없이.
## 쓰는 테이블 · 컬럼
## 영향 범위 — 바꿀 코드를 부르는 다른 곳(검색으로 확인한 호출처). 없으면 「없음(무엇으로 검색했나)」.
## 수용 기준마다 바꿀 곳 — 기준 id 마다: 어느 파일 · 어느 함수에 무엇을 더하거나 바꾸나 · 그대로 따라 할 기존 코드 · 빠뜨리기 쉬운 것.
## 건드리면 안 되는 동작 — 이 변경 뒤에도 그대로여야 하는 기존 동작.
4. 요건과 코드가 어긋나는 곳, 요건만으로는 정할 수 없어 사람이 정해야 하는 것은 body 에 쓰지 말고 questions 에 한 항목씩 적는다(무엇을 정해야 하나 · 고를 수 있는 답 · 근거). 없으면 빈 배열.

규칙
- 근거는 저장소 루트부터의 경로:줄 꼴로 적는다(예 src/a/B.java:120). 실행기가 그 파일과 줄이 실제로 있는지 검사한다.
- 코드에서 직접 읽어 확인한 것만 적는다. 확인하지 못한 것은 「추정」이라고 적는다.
- 파일을 만들지도 고치지도 않는다. git 으로 아무것도 바꾸지 않는다. DB · 서버 · 브라우저 · 테스트 실행 · verify 를 쓰지 않는다. 하위 세션 · 스킬을 쓰지 않는다.
- body 는 200줄을 넘기지 않는다. 「질문」 절은 쓰지 않는다(questions 로 낸다).
결과는 정해진 꼴로 낸다 — body(마크다운) · questions(문자열 배열).`,
  analyzeFix: (bad, total) => (total
    ? `근거 검사에서 걸렸다 — ${bad.map((x) => `${x.raw}(${x.why})`).join(' · ')}. 그 파일 · 줄을 다시 열어 확인하고(없는 것은 빼거나 「추정」으로), 근거를 저장소 루트부터의 경로:줄로 고쳐 전체 결과를 같은 꼴로 다시 낸다. 파일은 고치지 않는다.`
    : '근거 검사에서 걸렸다 — 파일:줄 근거가 하나도 없다. 읽은 코드의 근거를 저장소 루트부터의 경로:줄로 적어 전체 결과를 같은 꼴로 다시 낸다. 파일은 고치지 않는다.'),
  missing: (m, f) => `판정에서 빠졌다 —${m.length ? ` 기준 id ${m.join(' · ')}` : ''}${m.length && f ? ' ·' : ''}${f ? ` 코드 리뷰가 낸 지적 ${f[0]}건 중 ${f[1]}건만 findings 에 옮겼다(하나씩 따로 다 옮긴다 · 합치지 않는다)` : ''}. 빠진 것까지 넣어 전체 결과를 같은 꼴로 다시 낸다. 파일은 고치지 않는다.`,
};

// ── 작업 컨텍스트 ──
const gitAt = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const gitOut = (cwd, ...a) => gitAt(cwd, ...a).stdout ?? '';

function context(Barg, needCfg = true) {
  if (!Barg) fail(USAGE);
  const top = gitAt(process.cwd(), 'rev-parse', '--show-toplevel');
  if (top.status !== 0) fail('git 저장소 안에서 돌려야 한다');
  const root = resolve(top.stdout.trim());
  const B = isAbsolute(Barg) ? resolve(Barg) : resolve(root, Barg);
  const relB = relative(root, B).replace(/\\/g, '/');
  if (!relB || relB === '.' || relB.startsWith('..') || isAbsolute(relB)) fail(`작업 폴더는 저장소 안의 하위 폴더여야 한다: ${B}`);
  const C = { root, B, rel: relB, cfg: null };
  if (needCfg) {
    if (!existsSync(join(B, 'build.json'))) fail(`build.json 이 없다: ${join(B, 'build.json')} — init 을 먼저`);
    const raw = JSON.parse(readFileSync(join(B, 'build.json'), 'utf8'));
    const d = defaults(raw.name ?? basename(B));
    C.cfg = { ...d, ...raw, roles: { ...d.roles, ...raw.roles }, budgets: { ...d.budgets, ...raw.budgets }, minutes: { ...d.minutes, ...raw.minutes }, enhance: raw.enhance === true };
  }
  return C;
}

const statePath = (C) => join(C.B, 'state.json');
const loadState = (C) => ({ name: C.cfg.name, windows: null, cum: {}, reqs: {}, analysis: {}, ...readJson(statePath(C), {}) });
const saveState = (C) => { C.state.name = C.cfg.name; writeJson(statePath(C), C.state); };

function findClaude(cfg) {
  if (process.env.HARNESS_BUILD_CLAUDE) return JSON.parse(process.env.HARNESS_BUILD_CLAUDE);
  if (cfg.claude) return [cfg.claude];
  if (process.platform === 'win32') {
    const found = [join(process.env.APPDATA ?? '', 'npm', 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe'), join(process.env.USERPROFILE ?? '', '.local', 'bin', 'claude.exe')].find((p) => existsSync(p));
    if (!found) return null; // .cmd 껍데기는 셸 없이 못 띄운다 — shell:true 는 지시문 따옴표가 깨져 쓰지 않는다
    return [found];
  }
  return ['claude'];
}

const verifyCmd = () => (process.env.HARNESS_BUILD_VERIFY ? JSON.parse(process.env.HARNESS_BUILD_VERIFY) : [process.execPath, join(dirname(fileURLToPath(import.meta.url)), 'verify.mjs')]);

// ── 명령 ──
function init(C, opt) {
  mkdirSync(C.B, { recursive: true });
  const p = join(C.B, 'build.json');
  if (existsSync(p)) {
    if (opt.enhance && readJson(p, {}).enhance !== true) fail(`build.json 이 이미 있고 고도화가 아니다 — 그 파일의 enhance 를 true 로 고친다: ${p}`);
    return out(`= build.json 이 이미 있다 — 고치지 않는다: ${p}`);
  }
  writeJson(p, { ...defaults(basename(C.B)), enhance: !!opt.enhance });
  out(`+ ${p} — 기획서 · DB 종류 · 작업 브랜치를 채운다${opt.enhance ? ' (고도화 갈래 — 요건마다 analyze 로 현행 분석을 먼저 받는다)' : ''}`);
}

// 검사 + 현행 분석 쪽 오류(고도화) — 분석이 아직 없는 것은 오류가 아니다
function checkAll(b) {
  const r = check(b);
  const ids = (Array.isArray(b.reqs?.reqs) ? b.reqs.reqs : []).filter((x) => validId(x?.id)).map((x) => x.id);
  return { ...r, errors: [...r.errors, ...analysisErrors(b, ids, false)] };
}

function runCheck(C) {
  const r = checkAll(readBundle(C.B));
  for (const e of r.errors) out(`⛔ ${e}`);
  out(summaryLine(r));
  if (r.errors.length) process.exitCode = 1;
  return r;
}

function approve(C) {
  const r = checkAll(readBundle(C.B));
  if (r.errors.length) {
    for (const e of r.errors) out(`⛔ ${e}`);
    fail(`검사가 통과해야 승인한다 — ⛔ ${r.errors.length}건`);
  }
  const h = hashBundle(C.B);
  writeJson(join(C.B, 'approved.json'), { hash: h.hash, at: nowIso(), files: h.files });
  out(`✅ 승인 — ${h.hash} (파일 ${Object.keys(h.files).length}개)`);
}

function status(C) {
  const b = readBundle(C.B);
  const s = loadState(C);
  // 분석 칸은 파일 기준 — 사람이 분석 글을 고친 뒤에도 맞게
  const an = (id) => { if (b.analysis[id] == null) return '-'; const n = analysisErrors(b, [id], false).length; return n ? `막힘 ${n}건` : '완료'; };
  for (const r of Array.isArray(b.reqs?.reqs) ? b.reqs.reqs : []) {
    const e = s.reqs[r.id] ?? {};
    out(`${r.id} · 묶음 ${r.part} · ${e.status ?? '대기'} · ${e.commit ? e.commit.slice(0, 7) : '-'}${C.cfg.enhance ? ` · 분석 ${an(r.id)}` : ''}`);
  }
}

function writeReport(C, part) {
  const b = readBundle(C.B);
  if (!b.reqs?.reqs) fail('reqs.json 을 읽지 못했다');
  mkdirSync(join(C.B, 'report'), { recursive: true });
  const text = reportText({ cfg: C.cfg, part, state: loadState(C), reqs: b.reqs.reqs, screens: parseScreens(b.screens).rows });
  writeFileSync(join(C.B, 'report', `part-${part}.md`), text);
  out(`정리본: ${join(C.B, 'report', `part-${part}.md`)}`);
}

// ── run ──
// 실행기의 git 명령은 작업 폴더 전체를 뺀다 — 계획 · 기록 파일은 커밋하지 않는다
const spec = (C) => ['--', '.', `:(exclude)${C.rel}`];
const dirtyOutside = (C) => gitOut(C.root, 'status', '--porcelain', ...spec(C)).trim();

function say(C, s) {
  const line = `${new Date().toTimeString().slice(0, 8)} ${s}`;
  out(line);
  if (C.log) appendFileSync(C.log, `${line}\n`);
}
const pct = (x) => (x == null ? '?' : `${Math.round(x * 100)}%`);
const windowsText = (C) => `5시간 ${pct(C.limit?.five_hour?.utilization)} · 7일 ${pct(C.limit?.seven_day?.utilization)}`;
const tight = (C) => (C.limit?.five_hour?.utilization ?? 0) >= C.cfg.limitStop || (C.limit?.seven_day?.utilization ?? 0) >= C.cfg.limitStop;
const totalCost = (C) => [...Object.values(C.state.reqs), ...Object.values(C.state.analysis)].reduce((a, e) => a + (e.cost ?? 0), 0);
// 상한(cap)은 이번 실행이 쓴 몫으로 잰다 — 누적으로 재면 다음 묶음이 시작도 못 한다
const ranCost = (C) => totalCost(C) - (C.spent0 ?? 0);

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
const killTree = (c) => { if (process.platform === 'win32' && c.pid) spawnSync('taskkill', ['/T', '/F', '/PID', String(c.pid)]); else c.kill(); };

function session(C, E, req, step, o) {
  return new Promise((done) => {
    const sid = o.resume ?? randomUUID();
    const prior = o.resume ? C.state.cum[o.resume] ?? 0 : 0;
    // 지시문을 맨 앞에 · 여러 값을 받는 --disallowedTools 는 맨 뒤에(뒤 인자를 삼킨다)
    const args = ['-p', o.prompt, '--model', o.model, '--effort', o.effort, '--output-format', 'stream-json', '--verbose',
      '--permission-mode', o.mode, '--max-budget-usd', String(+(prior + o.budget).toFixed(2)),
      ...(o.resume ? ['--resume', o.resume] : ['--session-id', sid]),
      ...(o.schema ? ['--json-schema', JSON.stringify(o.schema)] : []),
      ...(o.deny ? ['--disallowedTools', ...o.deny] : [])];
    const name = `${req.id}-${step}`;
    const raw = join(C.B, 'runs', `${name}.jsonl`);
    // 실행기가 도중에 죽어도 다음 실행이 이어받게 구현 세션 id 를 띄우기 전에 적는다
    if (o.impl) { E.sessions.impl = sid; saveState(C); }
    const t0 = Date.now();
    say(C, `▶ ${name} · ${o.model}/${o.effort} · ${o.mode}${o.resume ? ' · 이어받기' : ''}`);
    const [cmd, ...pre] = C.claude;
    let result = null, tools = 0, err = '', settled = false, grace = null;
    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(kill);
      clearTimeout(grace);
      delete C.state.child;
      const row = { req: req.id, step, model: o.model, effort: o.effort, resumed: !!o.resume, exit: code, wallSec: Math.round((Date.now() - t0) / 1000), tools,
        ok: !!result && !result.is_error, subtype: result?.subtype ?? null, session: result?.session_id ?? sid, cost: result?.total_cost_usd ?? null, turns: result?.num_turns ?? null,
        usage: result?.usage ?? null, denials: result?.permission_denials ?? null,
        structured: result?.structured_output ?? null, text: result?.result ?? null, stderr: result ? undefined : err,
        windows: C.limit && { five: C.limit.five_hour?.utilization, seven: C.limit.seven_day?.utilization } };
      // 이어받은 세션은 누적 비용이 온다 — 이번 호출 몫만 더한다
      row.costDelta = Math.max(0, (row.cost ?? 0) - (C.state.cum[row.session] ?? 0));
      if (row.cost != null) C.state.cum[row.session] = row.cost;
      E.cost = +((E.cost ?? 0) + row.costDelta).toFixed(4);
      E.wallSec = (E.wallSec ?? 0) + row.wallSec;
      if (C.limit) C.state.windows = row.windows;
      saveState(C);
      appendFileSync(join(C.B, 'runs', 'results.jsonl'), `${JSON.stringify(row)}\n`);
      say(C, `■ ${name} · ${row.ok ? '끝' : `실패(${row.subtype ?? `exit ${code}`})`} · 도구 ${tools} · ${row.turns ?? '?'}턴 · ${row.wallSec}초 · $${row.costDelta.toFixed(2)} · 누적 $${totalCost(C).toFixed(2)} · 사용량 창 ${windowsText(C)}`);
      done(row);
    };
    const c = spawn(cmd, [...pre, ...args], { cwd: C.root, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } });
    if (c.pid) { C.state.child = c.pid; saveState(C); }
    const kill = setTimeout(() => {
      say(C, `  ⏱ 시간 초과 — ${name} 를 끝낸다`);
      killTree(c);
      grace = setTimeout(() => finish(-1), 5000); // close 가 안 오면 그대로 마무리(실패)
    }, o.minutes * 60 * 1000);
    c.stderr.on('data', (d) => { err = (err + d).slice(-2000); });
    createInterface({ input: c.stdout }).on('line', (line) => {
      appendFileSync(raw, `${line}\n`);
      let e; try { e = JSON.parse(line); } catch { return; }
      if (e.type === 'assistant') {
        for (const b of e.message?.content ?? []) {
          if (b.type === 'text' && b.text.trim()) say(C, `  💬 ${cut(b.text, 220)}`);
          if (b.type === 'tool_use') { tools++; say(C, `  ● ${b.name} ${cut(b.input?.file_path ?? b.input?.pattern ?? b.input?.command ?? b.input?.skill ?? b.input?.description ?? '', 130)}`); }
        }
      }
      if (e.type === 'user') for (const b of Array.isArray(e.message?.content) ? e.message.content : []) {
        if (b.type === 'tool_result' && b.is_error) say(C, `    ✖ ${cut(typeof b.content === 'string' ? b.content : JSON.stringify(b.content), 160)}`);
      }
      if (e.type === 'rate_limit_event' && e.rate_limit_info?.unifiedWindows) C.limit = e.rate_limit_info.unifiedWindows;
      if (e.type === 'result') result = e;
    });
    c.on('close', finish);
    c.on('error', (e2) => { say(C, `  ✖ 기동 실패 ${e2.message}`); finish(-1); });
  });
}

function runVerify(C, req, label) {
  const t0 = Date.now();
  const [cmd, ...pre] = verifyCmd();
  const v = spawnSync(cmd, pre, { cwd: C.root, encoding: 'utf8', timeout: 15 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  const text = `${v.stdout ?? ''}${v.stderr ?? ''}`;
  const file = `${C.rel}/runs/${req.id}-verify-${label}.txt`;
  writeFileSync(join(C.root, file), text);
  say(C, `${v.status === 0 ? '✔' : '⛔'} verify ${label} · exit ${v.status} · ${Math.round((Date.now() - t0) / 1000)}초 · ${cut(text.split(/\r?\n/).filter(Boolean).slice(-2).join(' / '), 160)}`);
  return { ok: v.status === 0, file };
}

const changedFiles = (C) => gitOut(C.root, 'diff', 'HEAD', '--name-only', '-z', ...spec(C)).split('\0').filter(Boolean);

function commitDone(C, req, revision) {
  gitAt(C.root, 'add', '-A', ...spec(C));
  const files = gitOut(C.root, 'diff', '--cached', '--name-only', '-z', ...spec(C)).split('\0').filter(Boolean);
  if (!files.length) return { ok: true, commit: null, changed: 0, note: '바뀐 것이 없어 커밋하지 않았다' };
  const r = gitAt(C.root, 'commit', '-q', '-m', commitMessage(C.cfg, req, revision), ...spec(C));
  if (r.status !== 0) return { ok: false, note: cut(`${r.stdout}${r.stderr}`, 300) };
  return { ok: true, commit: gitOut(C.root, 'rev-parse', 'HEAD').trim(), changed: files.length };
}

// 요건 하나 — { status, stop }
async function runReq(C, req, mode) {
  const K = { rel: C.rel, db: C.cfg.db, enhance: C.cfg.enhance === true };
  const E = C.state.reqs[req.id] ??= {};
  const docFile = join(C.B, 'reqs', `${req.id}.md`);
  const fpNow = () => fingerprintOf(readFileSync(docFile, 'utf8'), req);
  const fp0 = fpNow();
  const startCost = E.cost ?? 0;
  const t0 = Date.now();
  const role = (r) => C.cfg.roles[r];
  const resume = mode === 'resume' && E.sessions?.impl;
  const revision = mode === 'revise' || (resume && E.revision);
  const over = () => ranCost(C) >= C.cfg.cap || tight(C);
  const label = () => String((E.seq = (E.seq ?? 0) + 1)); // 증거 파일 번호 — 이어받아도 이어서 센다(덮지 않는다)
  Object.assign(E, { status: '진행 중', note: '', fingerprint: fp0, rounds: resume ? E.rounds ?? 0 : 0, revision: !!revision, startedAt: nowIso(),
    criteria: Object.fromEntries(criteriaOf(readFileSync(docFile, 'utf8')).map((c) => [c.id, c.text])), sessions: resume ? E.sessions : {}, wallSec: resume ? E.wallSec ?? 0 : 0, verdict: null, reviewCount: null });
  C.state.dirtyBy = req.id;
  saveState(C);
  say(C, `━━ 요건 ${req.id} 시작 · ${mode === 'new' ? '새로' : mode === 'revise' ? '수정' : '이어서'}`);

  const end = (st, stop = false, note = '') => {
    E.status = st; E.note = note; E.endedAt = nowIso();
    E.wallSec = Math.max(E.wallSec ?? 0, Math.round((Date.now() - t0) / 1000));
    // 끝나지 않았으면 색인에 남은 「넣을 예정」 표시를 걷는다
    if (st !== '완료') gitAt(C.root, 'reset', '-q', ...spec(C));
    // 완료가 아닌데 작업 트리에 변경이 남으면 사람이 본다 — 묶음을 멈추고 누구 변경인지 적는다
    const dirty = st !== '완료' && dirtyOutside(C);
    C.state.dirtyBy = dirty ? req.id : null;
    saveState(C);
    say(C, `━ 요건 ${req.id} → ${st}${note ? ` · ${cut(note, 120)}` : ''} · 수정 ${E.rounds}번 · $${((E.cost ?? 0) - startCost).toFixed(2)}`);
    return { status: st, stop: stop || !!dirty, spent: (E.cost ?? 0) - startCost };
  };

  if (!resume && !runVerify(C, req, label()).ok) return end('막힘(시작 verify 빨강)', true);
  let impl = await session(C, E, req, 'impl', { prompt: resume ? P.interrupted(K, req.id) : revision ? P.revise(K, req.id) : P.impl(K, req.id),
    ...role('impl'), mode: 'acceptEdits', schema: IMPL, deny: ['Skill'], impl: true, resume: resume ? E.sessions.impl : undefined, budget: C.cfg.budgets.impl, minutes: C.cfg.minutes.impl });
  let review = null;
  for (let n = 1; ; n++) {
    if (!impl.ok) return end(`끊김(구현 · ${impl.subtype ?? `exit ${impl.exit}`})`, true);
    E.sessions.impl = impl.session;
    E.impl = impl.structured;
    saveState(C);
    if (!impl.structured) return end('끊김(구현 · 정해진 꼴 없음)', true);
    if (impl.structured.status === 'question') return end('질문', false, (impl.structured.questions ?? []).join(' / '));
    if (impl.structured.status === 'blocked') return end('막힘(구현 쪽 보고)', false, impl.structured.summary);
    if (fpNow() !== fp0) return end('막힘(요건 문서가 바뀜)');
    const v = runVerify(C, req, label());
    let fix;
    if (!v.ok) fix = P.verifyFail(v.file, K);
    else {
      if (over()) return end('멈춤(비용 상한 · 사용량 창)', true);
      // 새 파일도 diff 에 보이게(커밋이 아니다 — 색인에 「넣을 예정」 표시만)
      gitAt(C.root, 'add', '-N', ...spec(C));
      const common = { ...role('review'), mode: 'default', deny: DENY, minutes: C.cfg.minutes.review };
      const ids = Object.keys(E.criteria);
      if (!review) {
        const files = changedFiles(C);
        const list = files.join(' ');
        const useList = files.length && list.length <= 6000 && !files.some((f) => /\s/.test(f)); // 긴 목록 · 공백 경로는 넘기지 않는다
        const a = await session(C, E, req, 'review-a', { ...common, prompt: `/code-review ${C.cfg.reviewLevel} --include-nits${useList ? ` ${list}` : ''}`, budget: C.cfg.budgets.reviewA });
        if (!a.ok) return end(`끊김(리뷰 · ${a.subtype ?? `exit ${a.exit}`})`, true);
        E.reviewCount = findingCount(a.text);
        review = await session(C, E, req, 'review-b', { ...common, prompt: P.judge(K, req.id, ids), resume: a.session, schema: VERDICT, budget: C.cfg.budgets.reviewB });
      } else {
        review = await session(C, E, req, `review-re${E.rounds}`, { ...common, prompt: P.rejudge(), resume: review.session, schema: VERDICT, budget: C.cfg.budgets.reviewB });
      }
      if (!review.ok || !review.structured) return end(`끊김(판정 · ${review.ok ? '정해진 꼴 없음' : review.subtype ?? `exit ${review.exit}`})`, true);
      E.sessions.review = review.session;
      const lack = (x) => ids.filter((id) => !(x.criteria ?? []).some((c) => c.id === id));
      // 리뷰가 낸 지적 수보다 적게 옮긴 판정 — [리뷰, 판정]
      const short = (x) => (E.reviewCount != null && (x.findings ?? []).length < E.reviewCount ? [E.reviewCount, (x.findings ?? []).length] : null);
      let verdict = review.structured;
      if (lack(verdict).length || short(verdict)) {
        review = await session(C, E, req, `review-miss${n}`, { ...common, prompt: P.missing(lack(verdict), short(verdict)), resume: review.session, schema: VERDICT, budget: C.cfg.budgets.reviewB });
        if (!review.ok || !review.structured) return end(`끊김(판정 · ${review.ok ? '정해진 꼴 없음' : review.subtype ?? `exit ${review.exit}`})`, true);
        verdict = review.structured;
      }
      E.verdict = { ...verdict, findings: verdict.findings ?? [] };
      saveState(C);
      if (lack(verdict).length) return end('검토 필요(판정 누락)', false, `빠진 기준: ${lack(verdict).join(' · ')}`);
      if (short(verdict)) return end('검토 필요(지적 누락)', false, `리뷰 지적 ${short(verdict)[0]}건 중 ${short(verdict)[1]}건만 판정에 옮겼다`);
      const unmet = verdict.criteria.filter((c) => c.verdict === 'unmet');
      const of = (d) => E.verdict.findings.filter((f) => f.disposition === d);
      const fixes = of('fix');
      say(C, `  판정: 충족 ${verdict.criteria.filter((c) => c.verdict === 'met').length} · 미충족 ${unmet.length} · 판정 못 함 ${verdict.criteria.filter((c) => c.verdict === 'unknown').length} · 리뷰 지적 ${E.reviewCount ?? '?'} → 고칠 것 ${fixes.length} · 고쳐진 것 ${of('fixed').length} · 남길 것 ${of('keep').length}${verdict.overall === 'fail' ? ' · 전체 fail' : ''}`);
      if (!unmet.length && !fixes.length && verdict.overall !== 'fail') {
        const c = commitDone(C, req, revision);
        if (!c.ok) return end('막힘(커밋 실패)', true, c.note);
        E.commit = c.commit ?? E.commit ?? null;
        E.changed = c.changed ?? 0;
        return end('완료', false, c.note ?? '');
      }
      const rf = `${C.rel}/runs/${req.id}-review-${label()}.json`;
      writeJson(join(C.root, rf), verdict);
      fix = P.fix(rf, K);
    }
    if (E.rounds >= 2) return end(v.ok ? '검토 필요(지적 남음)' : '막힘(verify)');
    if (over()) return end('멈춤(비용 상한 · 사용량 창)', true);
    E.rounds++;
    saveState(C);
    impl = await session(C, E, req, `fix${E.rounds}`, { prompt: fix, ...role('impl'), mode: 'acceptEdits', schema: IMPL, deny: ['Skill'], impl: true, resume: impl.session, budget: C.cfg.budgets.fix, minutes: C.cfg.minutes.impl });
  }
}

const HUMAN = ['질문', '막힘', '검토 필요'];

async function run(C, opt) {
  const part = opt.part;
  if (!part) fail('--part N 이 필요하다');
  const b = readBundle(C.B);
  // 1 승인
  const ap = readJson(join(C.B, 'approved.json'), null);
  if (!ap) fail('승인 기록이 없다 — check · approve 를 먼저');
  if (ap.hash !== hashBundle(C.B).hash) fail('승인 뒤 바뀜 — check · approve 를 다시');
  if (!Array.isArray(b.reqs?.reqs)) fail('reqs.json 을 읽지 못했다');
  const reqs = b.reqs.reqs;
  const list = orderPart(reqs, part);
  if (!list.length) fail(`${part}번 묶음에 요건이 없다`);
  if (opt.retry && !list.some((r) => r.id === opt.retry)) fail(`--retry ${opt.retry}: ${part}번 묶음에 없는 요건이다`);
  const errs = analysisErrors(b, list.map((r) => r.id), true);
  if (errs.length) {
    for (const e of errs) out(`⛔ ${e}`);
    fail(`현행 분석 · 질문이 정리돼야 돈다 — ⛔ ${errs.length}건`);
  }
  C.state = loadState(C);
  await guarded(C, () => runPart(C, opt, b, reqs, list));
}

// 동시에 둘이 돌지 않게 — runner(이 실행기) · child(띄운 세션). run · analyze 가 같이 쓴다
async function guarded(C, fn) {
  const S = C.state;
  if (S.runner && S.runner !== process.pid && alive(S.runner)) fail(`이미 돌고 있다(pid ${S.runner}) — 그 프로세스가 build-run 이 아니면 state.json 의 runner 를 지운다`);
  if (S.child && alive(S.child)) fail(`앞 실행이 띄운 세션이 아직 돈다(pid ${S.child}) — 끝나기를 기다리거나 사용자가 끈다. 그 프로세스가 claude 가 아니면 state.json 의 child 를 지운다`);
  delete S.child;
  S.runner = process.pid;
  saveState(C);
  try { await fn(); } finally { delete C.state.runner; delete C.state.child; saveState(C); }
}

const openBefore = (C, reqs, part) => {
  const open = reqs.filter((r) => r.part < part && C.state.reqs[r.id]?.status !== '완료');
  if (open.length) fail(`${Math.min(...open.map((r) => r.part))}번 묶음이 끝나지 않았다: ${open.map((r) => `${r.id}(${C.state.reqs[r.id]?.status ?? '대기'})`).join(' · ')}`);
};
const onBranch = (C) => {
  const branch = gitOut(C.root, 'rev-parse', '--abbrev-ref', 'HEAD').trim();
  if (branch === 'main' || branch === 'master') fail(`기본 브랜치(${branch})에서는 돌지 않는다 — ${C.cfg.branch} 에서`);
  if (branch !== C.cfg.branch) fail(`현재 브랜치 ${branch} 가 build.json 의 branch(${C.cfg.branch})와 다르다`);
};
const needClaude = (C) => {
  C.claude = findClaude(C.cfg);
  if (!C.claude) fail('claude 실행 파일을 못 찾았다 — build.json 의 claude 에 경로를 적거나(Windows 는 claude.exe) HARNESS_BUILD_CLAUDE 를 둔다');
};

async function runPart(C, opt, b, reqs, list) {
  const { part } = opt;
  C.spent0 = totalCost(C);
  const st = (id) => C.state.reqs[id]?.status;
  // 2 브랜치
  onBranch(C);
  // 3 작업 트리 — 남은 변경은 그 변경을 낸 요건(dirtyBy)만 이어받는다
  let resumeId = null;
  if (dirtyOutside(C)) {
    const by = C.state.dirtyBy;
    if (!by || !list.some((r) => r.id === by)) fail(`작업 트리가 깨끗하지 않다 — 변경을 커밋하거나 치운 뒤 다시${by && reqs.some((r) => r.id === by) ? ` (남은 변경은 ${by} 의 것 — ${reqs.find((r) => r.id === by).part}번 묶음에서)` : ''}`);
    if (opt.retry && opt.retry !== by) fail(`작업 트리에 ${by} 의 변경이 남아 있다 — 먼저 --retry ${by} 로 마무리하거나 사용자가 변경을 치운다`);
    if (HUMAN.some((h) => (st(by) ?? '').startsWith(h)) && opt.retry !== by) fail(`${by}: ${st(by)} — 사용자가 푼 뒤 --retry ${by}(남은 변경에서 이어 간다), 버리려면 변경을 치우고 --retry ${by}`);
    if (!C.state.reqs[by]?.sessions?.impl) fail(`${by}: 이어받을 구현 세션 기록이 없다 — 사용자가 변경을 치운 뒤 --retry ${by}`);
    resumeId = by;
  } else C.state.dirtyBy = null;
  // 4 앞 묶음 전부
  if (part > 1) {
    openBefore(C, reqs, part);
    if (!C.cfg.enhance && !/^-\s/m.test(b.rules ?? '')) fail('rules.md 에 규칙 줄이 없다 — 1번 묶음 인터뷰로 규칙을 먼저 굳힌다');
  }
  // 5 도구
  const vc = verifyCmd();
  if (!process.env.HARNESS_BUILD_VERIFY && !existsSync(vc[1])) fail(`verify 도구가 없다: ${vc[1]}`);
  needClaude(C);

  mkdirSync(join(C.B, 'runs'), { recursive: true });
  C.log = join(C.B, 'runs', `part-${part}.log`);
  // 사람이 다시 해 보라고 한 요건 — 수정 횟수를 새로 센다
  if (opt.retry) C.state.reqs[opt.retry] = { ...C.state.reqs[opt.retry], status: '대기', note: '', rounds: 0 };
  saveState(C);
  say(C, `━━━━ ${C.cfg.name} · ${part}번 묶음 · ${list.length}개 요건 · 누적 $${totalCost(C).toFixed(2)}`);

  const ordered = resumeId ? [list.find((r) => r.id === resumeId), ...list.filter((r) => r.id !== resumeId)] : list;
  let halt = null;
  for (const req of ordered) {
    const e = C.state.reqs[req.id];
    const s = e?.status;
    const doc = readFileSync(join(C.B, 'reqs', `${req.id}.md`), 'utf8');
    let mode = 'new';
    if (req.id === resumeId) mode = 'resume';
    else if (s === '완료') {
      if (e.fingerprint === fingerprintOf(doc, req)) { say(C, `= ${req.id} 완료 — 안 바뀌어 건너뛴다`); continue; }
      mode = 'revise';
    } else if (s && HUMAN.some((h) => s.startsWith(h))) { say(C, `· ${req.id} ${s} — 사람이 풀 때까지 건너뛴다(풀면 --retry ${req.id})`); continue; }
    else if (e?.commit) mode = 'revise'; // 이미 커밋된 요건을 다시 돈다 — 처음 구현이 아니라 문서와 다른 곳만
    const waiting = req.id === resumeId ? [] : (req.after ?? []).filter((a) => st(a) !== '완료');
    if (waiting.length) {
      C.state.reqs[req.id] = { ...e, status: '대기(선행)', note: `선행 미완: ${waiting.join(' · ')}` };
      saveState(C);
      say(C, `· ${req.id} 대기(선행) — ${waiting.join(' · ')}`);
      continue;
    }
    if (readJson(join(C.B, 'approved.json'), {}).hash !== hashBundle(C.B).hash) {
      say(C, `■ 승인 뒤 바뀜 — ${req.id} 를 시작하지 않는다(check · approve 를 다시)`);
      halt = '승인 뒤 바뀜';
      break;
    }
    if (ranCost(C) >= C.cfg.cap || tight(C)) {
      C.state.reqs[req.id] = { ...e, status: '멈춤(비용 상한 · 사용량 창)', note: `이번 실행 $${ranCost(C).toFixed(2)} · 사용량 창 ${windowsText(C)}` };
      saveState(C);
      say(C, `■ 이번 실행 비용 상한 $${C.cfg.cap} 또는 사용량 창 ${windowsText(C)} — 남은 요건을 돌리지 않는다`);
      halt = '멈춤';
      break;
    }
    const r = await runReq(C, req, mode);
    if (r.stop) { say(C, `묶음을 멈춘다 — ${req.id}: ${r.status}`); halt = r.status; break; }
    if (r.spent > C.cfg.perReq) {
      say(C, `요건 하나가 $${C.cfg.perReq} 를 넘었다 — 남은 요건을 돌리지 않는다`);
      const next = ordered.slice(ordered.indexOf(req) + 1).find((x) => st(x.id) !== '완료');
      if (next) { C.state.reqs[next.id] = { ...C.state.reqs[next.id], status: '멈춤(비용 상한 · 사용량 창)', note: `${req.id} 가 요건당 상한 $${C.cfg.perReq} 를 넘음` }; saveState(C); }
      halt = '멈춤';
      break;
    }
  }
  say(C, `━━━━ 끝 · ${list.map((r) => `${r.id}:${st(r.id) ?? '대기'}`).join(' · ')} · 누적 $${totalCost(C).toFixed(2)}${halt ? ` · 멈춤: ${halt}` : ''}`);
  writeReport(C, part);
  if (halt) process.exitCode = 1;
}

// ── analyze — 고도화 갈래: 요건마다 읽기 전용 세션이 기존 코드를 읽고 analysis/<id>.md 를 쓴다 ──
// 분석 글의 근거(파일:줄)가 실제로 있는지 — 걸린 것 [{ raw, why }]
function citeCheck(C, cites, files) {
  const lines = new Map();
  const count = (f) => {
    if (!lines.has(f)) {
      let n = -1; // 추적 중이지만 작업 트리에 없는 파일(스파스 체크아웃 등)은 없는 파일로 친다
      try { const t = readFileSync(join(C.root, f), 'utf8').split('\n'); if (t[t.length - 1] === '') t.pop(); n = t.length; } catch { /* n = -1 */ }
      lines.set(f, n);
    }
    return lines.get(f);
  };
  const bad = [];
  for (const c of cites) {
    const p = c.path.replace(/^\.\//, '');
    const direct = !p.includes('..') && existsSync(join(C.root, p)) && statSync(join(C.root, p)).isFile();
    const found = (direct ? [p] : files().filter((f) => f === p || f.endsWith(`/${p}`))).filter((f) => count(f) >= 0);
    if (!found.length) bad.push({ raw: c.raw, why: '파일 없음' });
    else { const max = Math.max(...found.map(count)); if (c.line > max) bad.push({ raw: c.raw, why: `줄 수 ${max}` }); }
  }
  return bad;
}

async function analyze(C, opt) {
  if (C.cfg.enhance !== true) fail('analyze 는 고도화 갈래에서만 — build.json 의 enhance');
  const part = opt.part;
  if (!part) fail('--part N 이 필요하다');
  // 분석은 구현이 딛고 설 코드를 읽는다 — 작업 브랜치 · 커밋된 상태에서만
  onBranch(C);
  if (dirtyOutside(C)) fail('작업 트리가 깨끗하지 않다 — 현행 분석은 커밋된 코드를 읽는다. 변경을 커밋하거나 치운 뒤 다시');
  const b = readBundle(C.B);
  const r = check(b);
  if (r.errors.length) {
    for (const e of r.errors) out(`⛔ ${e}`);
    fail(`검사가 통과해야 분석한다 — ⛔ ${r.errors.length}건`);
  }
  const reqs = b.reqs.reqs;
  const list = orderPart(reqs, part);
  if (!list.length) fail(`${part}번 묶음에 요건이 없다`);
  if (opt.retry && !list.some((x) => x.id === opt.retry)) fail(`--retry ${opt.retry}: ${part}번 묶음에 없는 요건이다`);
  C.state = loadState(C);
  openBefore(C, reqs, part); // 분석은 그때의 코드를 읽는다
  await guarded(C, () => analyzePart(C, opt, list));
}

async function analyzePart(C, opt, list) {
  const { part } = opt;
  needClaude(C);
  mkdirSync(join(C.B, 'runs'), { recursive: true });
  mkdirSync(join(C.B, 'analysis'), { recursive: true });
  C.log = join(C.B, 'runs', `analyze-part-${part}.log`);
  C.spent0 = totalCost(C);
  const K = { rel: C.rel };
  let tracked = null; // git ls-files 는 한 번만
  const files = () => (tracked ??= gitOut(C.root, 'ls-files', '-z').split('\0').filter(Boolean));
  say(C, `━━━━ ${C.cfg.name} · ${part}번 묶음 현행 분석 · ${list.length}개 요건 · 누적 $${totalCost(C).toFixed(2)}`);
  let halt = null;
  for (const req of list) {
    if (opt.retry && req.id !== opt.retry) continue;
    const file = join(C.B, 'analysis', `${req.id}.md`);
    if (!opt.retry && existsSync(file)) { say(C, `= ${req.id} 분석 있음 — 건너뛴다(다시 받으려면 --retry ${req.id})`); continue; }
    if (ranCost(C) >= C.cfg.cap || tight(C)) {
      say(C, `■ 이번 실행 비용 상한 $${C.cfg.cap} 또는 사용량 창 ${windowsText(C)} — 남은 요건을 돌리지 않는다`);
      halt = '멈춤';
      break;
    }
    const A = C.state.analysis[req.id] ??= {};
    const common = { ...C.cfg.roles.analyze, mode: 'default', deny: [...DENY, 'Skill'], schema: ANALYSIS, minutes: C.cfg.minutes.analyze, budget: C.cfg.budgets.analyze };
    const shape = (x) => (x.ok && typeof x.structured?.body === 'string' ? null : `끊김(분석 · ${x.ok ? '정해진 꼴 없음' : x.subtype ?? `exit ${x.exit}`})`);
    // 질문에 적힌 근거도 본다 — 사람이 그것을 보고 정한다
    const inspect = (x) => { const cites = citesOf([x.structured.body, ...(Array.isArray(x.structured.questions) ? x.structured.questions : [])].join('\n')); return { cites, bad: citeCheck(C, cites, files) }; };
    say(C, `━━ 분석 ${req.id} 시작`);
    let a = await session(C, A, req, 'analyze', { ...common, prompt: P.analyze(K, req) });
    let stop = shape(a);
    let res = stop ? null : inspect(a);
    if (!stop && (!res.cites.length || res.bad.length)) {
      a = await session(C, A, req, 'analyze-fix', { ...common, prompt: P.analyzeFix(res.bad, res.cites.length), resume: a.session });
      stop = shape(a);
      if (!stop) res = inspect(a);
    }
    if (stop) { A.status = stop; saveState(C); halt = `${req.id}: ${stop}`; break; }
    const bad = res.cites.length ? res.bad : [{ raw: '(근거 없음)', why: '파일:줄 근거가 하나도 없다' }];
    const body = a.structured.body;
    const questions = (Array.isArray(a.structured.questions) ? a.structured.questions : []).map(String).filter((q) => q.trim());
    const commit = gitOut(C.root, 'rev-parse', 'HEAD').trim();
    // 다시 받은 질문은 이미 답한 번호 뒤부터 — 옛 답이 새 질문의 답으로 읽히지 않게
    const from = Math.max(0, ...itemsOf(readFileSync(join(C.B, 'reqs', `${req.id}.md`), 'utf8'), '결정').map((x) => Number(/^Q(\d+)$/.exec(x.id)?.[1] ?? 0)));
    writeFileSync(file, analysisText({ req, commit, body, questions, bad, from }));
    Object.assign(A, { status: bad.length ? '검토 필요(없는 근거)' : '완료', cites: res.cites.length, bad: bad.length, guesses: (body.match(/추정/g) ?? []).length, questions: questions.length, commit, at: nowIso() });
    saveState(C);
    say(C, `━ 분석 ${req.id} → ${A.status} · 근거 ${A.cites}곳 · 없는 근거 ${A.bad} · 추정 ${A.guesses} · 질문 ${A.questions}`);
  }
  const nb = readBundle(C.B);
  say(C, `━━━━ 끝 · ${list.map((r) => `${r.id}:${C.state.analysis[r.id]?.status ?? '대기'}`).join(' · ')} · 누적 $${totalCost(C).toFixed(2)}${halt ? ` · 멈춤: ${halt}` : ''}`);
  const qs = list.flatMap((r) => itemsOf(nb.analysis[r.id], '질문').map((q) => `${r.id} ${q.id}: ${q.text}`));
  if (qs.length) { say(C, '질문 모음 — 사람이 요건 문서 `## 결정` 에 답한다'); for (const q of qs) say(C, q); }
  if (halt || analysisErrors(nb, list.map((r) => r.id), false).some((e) => e.includes('없는 근거'))) process.exitCode = 1;
}

function parseArgs(argv) {
  const [cmd, B, ...rest] = argv;
  const opt = {};
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--part') opt.part = Number(rest[++i]);
    else if (rest[i] === '--retry') opt.retry = rest[++i];
    else if (rest[i] === '--enhance') opt.enhance = true;
    else fail(`모르는 옵션: ${rest[i]}`);
  }
  if (opt.part != null && !(Number.isInteger(opt.part) && opt.part >= 1)) fail('--part 는 1 이상 정수');
  return { cmd, B, opt };
}

cli(import.meta.url, async () => {
  const { cmd, B, opt } = parseArgs(process.argv.slice(2));
  if (!['init', 'check', 'approve', 'analyze', 'run', 'report', 'status'].includes(cmd)) fail(USAGE);
  const C = context(B, ['analyze', 'run', 'report', 'status'].includes(cmd));
  if (cmd === 'init') return init(C, opt);
  if (cmd === 'check') return runCheck(C);
  if (cmd === 'approve') return approve(C);
  if (cmd === 'status') return status(C);
  if (cmd === 'report') { if (!opt.part) fail('--part N 이 필요하다'); C.state = loadState(C); return writeReport(C, opt.part); }
  if (cmd === 'analyze') return analyze(C, opt);
  return run(C, opt);
});

