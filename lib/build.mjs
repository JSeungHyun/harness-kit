// 기획서 기반 구축(build-run)의 순수 부분 — 작업 폴더 읽기 · 검사 · 해시 · 정리본 글. 세션 · git 을 부르지 않는다(36차). 고도화 갈래의 현행 분석 검사 · 근거 뽑기(37차). 설계안.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

export const SCOPES = ['만든다', '나중', '안 만든다'];
export const KINDS = ['생애', '반복', '다대다', '공통'];
const SCREEN_HEAD = ['id', 'slides', 'section', 'kind', 'scope', 'note'];
const TABLE_HEAD = ['테이블', '목적', '근거 화면', '종류', '따로 둔 이유', '없애면'];
// 「나중에 필요할지 몰라서」 꼴 — 확장자 · 전년 대비 같은 말은 걸리지 않게
const BAD_WHY = /확장성|확장 ?가능|확장[을에할될]|추후|향후|미래|대비[해하한용]|나중에 (필요|쓸|추가)|나중을/;

export const nl = (s) => String(s ?? '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
export const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_.-]+$/.test(id) && !id.includes('..');
export const sha = (s) => createHash('sha256').update(s).digest('hex').slice(0, 12);

export const defaults = (name) => ({
  name, db: '', branch: `build/${name}`, claude: '', reviewLevel: 'medium', enhance: false,
  roles: { impl: { model: 'sonnet', effort: 'medium' }, review: { model: 'opus', effort: 'high' }, analyze: { model: 'opus', effort: 'high' } },
  budgets: { impl: 10, reviewA: 6, reviewB: 3, fix: 4, analyze: 8 }, minutes: { impl: 45, review: 30, analyze: 30 },
  cap: 40, perReq: 14, limitStop: 0.9,
});

const lineOf = (text, needle) => {
  const i = nl(text).split('\n').findIndex((l) => l.includes(needle));
  return i < 0 ? 1 : i + 1;
};

// 작업 폴더의 글을 읽는다 — 없는 파일은 null
export function readBundle(B) {
  const rd = (rel) => (existsSync(join(B, rel)) ? nl(readFileSync(join(B, rel), 'utf8')) : null);
  const b = { screens: rd('screens.tsv'), tables: rd('tables.md'), reqsText: rd('reqs.json'), rules: rd('rules.md'), sbIndex: rd('sb/index.tsv'), reqs: null, parseError: null, docs: {}, analysis: {}, enhance: false };
  if (b.reqsText != null) {
    try { b.reqs = JSON.parse(b.reqsText); } catch (e) { b.parseError = e.message; }
  }
  try { b.enhance = JSON.parse(rd('build.json') ?? 'null')?.enhance === true; } catch { /* JSON 이 아니면 신규로 본다 */ }
  for (const r of Array.isArray(b.reqs?.reqs) ? b.reqs.reqs : []) if (validId(r?.id)) { b.docs[r.id] = rd(`reqs/${r.id}.md`); b.analysis[r.id] = rd(`analysis/${r.id}.md`); }
  return b;
}

export function parseScreens(text) {
  const errors = [];
  const rows = [];
  if (text == null) return { rows, errors: ['screens.tsv — 없다'] };
  const lines = nl(text).split('\n');
  const head = (lines[0] ?? '').split('\t').map((s) => s.trim());
  if (SCREEN_HEAD.some((h, i) => head[i] !== h)) errors.push(`screens.tsv:1 — 머리줄이 ${SCREEN_HEAD.join('\\t')} 이어야 한다`);
  const seen = new Set();
  lines.forEach((l, i) => {
    if (i === 0 || !l.trim()) return;
    const c = l.split('\t').map((s) => s.trim());
    const row = { id: c[0], slides: c[1] ?? '', section: c[2] ?? '', kind: c[3] ?? '', scope: c[4] ?? '', note: c[5] ?? '', line: i + 1 };
    if (!row.id) errors.push(`screens.tsv:${i + 1} — id 가 비었다`);
    else if (seen.has(row.id)) errors.push(`screens.tsv:${i + 1} — id 중복: ${row.id}`);
    seen.add(row.id);
    if (!SCOPES.includes(row.scope)) errors.push(`screens.tsv:${i + 1} — scope 는 ${SCOPES.join(' · ')} 중 하나여야 한다: '${row.scope}'`);
    rows.push(row);
  });
  return { rows, errors };
}

// 기획서를 sb-read 로 풀었으면(sb/index.tsv) 모든 장이 screens.tsv 어느 줄에든 있어야 한다 — 조용히 빠진 장을 막는다
function slideErrors(rows, index) {
  const total = index == null ? 0 : nl(index).split('\n').slice(1).filter((l) => l.trim()).length;
  if (!total) return [];
  const errors = [];
  const seen = new Set();
  for (const r of rows) for (const tok of r.slides.split(/[,\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:[-~](\d+))?$/.exec(tok);
    const from = +m?.[1];
    const to = +(m?.[2] ?? m?.[1]);
    if (!m || from < 1 || to < from || to > total) { errors.push(`screens.tsv:${r.line} — ${r.id}: slides '${tok}' 는 1~${total} 의 장 번호여야 한다(12 · 12-14 · 쉼표로 여럿)`); continue; }
    for (let n = from; n <= to; n++) seen.add(n);
  }
  const spans = [];
  for (let n = 1; n <= total; n++) {
    if (seen.has(n)) continue;
    const last = spans[spans.length - 1];
    if (last && last[1] === n - 1) last[1] = n; else spans.push([n, n]);
  }
  if (spans.length) errors.push(`screens.tsv:1 — 장 ${spans.map(([a, z]) => (a === z ? a : `${a}-${z}`)).join(', ')} 이 어느 줄에도 없다 — 화면이 아닌 장(표지 · 목차 · 변경 이력)도 범위 안 만든다 로 한 줄 적는다`);
  return errors;
}

const cells = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((s) => s.trim());
const ids = (s) => String(s ?? '').split(/[,，·/\s]+/).map((x) => x.trim()).filter(Boolean);

export function parseTables(text) {
  const rows = [];
  const errors = [];
  if (text == null) return { rows, errors: ['tables.md — 없다 (테이블 목록을 먼저 확정한다)'] };
  const lines = nl(text).split('\n');
  // 구역별로 나눈 목록도 받는다 — 머리줄이 같은 표는 다 읽는다
  let inTable = false;
  let found = false;
  lines.forEach((l, i) => {
    if (!l.trim().startsWith('|')) { inTable = false; return; }
    const c = cells(l);
    if (TABLE_HEAD.every((x, k) => c[k] === x)) { inTable = true; found = true; return; }
    if (!inTable || c.every((x) => /^:?-{2,}:?$/.test(x) || x === '')) return;
    rows.push({ name: c[0], purpose: c[1], screens: ids(c[2]), kind: c[3] ?? '', why: c[4] ?? '', remove: ids(c[5]), removeRaw: c[5] ?? '', line: i + 1 });
  });
  if (!found) errors.push(`tables.md:1 — 머리줄 | ${TABLE_HEAD.join(' | ')} | 인 표가 없다`);
  return { rows, errors };
}

// `## 제목` 절의 줄들 — 없으면 null
export function sectionOf(doc, title) {
  const lines = nl(doc).split('\n');
  const start = lines.findIndex((l) => new RegExp(`^##\\s+${title}\\s*$`).test(l));
  if (start < 0) return null;
  const out = [];
  for (let i = start + 1; i < lines.length && !/^##\s/.test(lines[i]); i++) out.push({ n: i + 1, text: lines[i] });
  return out;
}

// `## 제목` 절의 `- id: 글` 줄들
export function itemsOf(doc, title) {
  const out = [];
  for (const { n, text } of sectionOf(doc ?? '', title) ?? []) {
    const m = /^-\s+([A-Za-z0-9_.-]+):\s*(.+?)\s*$/.exec(text);
    if (m) out.push({ id: m[1], text: m[2], line: n });
  }
  return out;
}

export const criteriaOf = (doc) => itemsOf(doc, '수용 기준');

// 현행 분석(고도화) 검사 — need 면 분석 글이 없는 것도 오류
export function analysisErrors(b, ids, need) {
  if (!b.enhance) return [];
  const errors = [];
  for (const id of ids) {
    const at = `analysis/${id}.md`;
    const text = b.analysis?.[id];
    if (text == null) { if (need) errors.push(`${at} — 현행 분석이 없다 — build-run analyze 를 먼저`); continue; }
    const bad = (sectionOf(text, '없는 근거') ?? []).filter((l) => /^-\s/.test(l.text));
    if (bad.length) errors.push(`${at}:${bad[0].n} — 없는 근거 ${bad.length}곳 — 글을 확인해 고치거나 analyze --retry ${id} 로 다시 받는다`);
    if (!sectionOf(text, '질문')) { errors.push(`${at}:1 — ## 질문 절이 없다`); continue; }
    const answered = new Set(itemsOf(b.docs?.[id], '결정').map((x) => x.id));
    for (const q of itemsOf(text, '질문')) if (!answered.has(q.id)) errors.push(`reqs/${id}.md:1 — 질문 ${q.id} 에 답이 없다 — ## 결정 에 '- ${q.id}: 답' 으로 적는다 (${at}:${q.line})`);
  }
  return errors;
}

// 글에서 `경로.확장자:줄` 근거를 뽑는다 — 범위 · 나열은 가장 큰 줄 번호.
// 확장자는 글자로 시작(127.0.0.1:8080 · 0.5:1 은 근거가 아니다). 영문 경로만 본다 — 한글 경로의 근거는 검사 없이 지나간다
export function citesOf(text) {
  const out = [];
  for (const m of String(text ?? '').matchAll(/(?<![\w./@-])([\w@./-]*[\w-]\.[A-Za-z]\w*):(\d+(?:[,-]\d+)*)/g)) {
    if (m[1].startsWith('//')) continue; // 주소의 host.com:8080
    out.push({ path: m[1], line: Math.max(...m[2].split(/[,-]/).map(Number)), raw: m[0] });
  }
  return out;
}

// 분석 파일 글 — 실행기가 쓰는 절(질문 · 없는 근거)과 겹치는 제목은 본문에서 낮춘다. 질문 번호는 from 다음부터
export function analysisText({ req, commit, body, questions, bad, from = 0 }) {
  const qs = (questions ?? []).map((q) => String(q).replace(/\s*\n\s*/g, ' ').trim()).filter(Boolean);
  const out = [`# 현행 분석 — ${req.id} ${req.title}`, '', `기준 커밋 ${String(commit ?? '').slice(0, 7)}`, '',
    nl(body).trim().replace(/^##(\s+(?:질문|없는 근거)\s*)$/gm, '###$1'), '', '## 질문', ...(qs.length ? qs.map((q, i) => `- Q${from + i + 1}: ${q}`) : ['없음'])];
  if (bad?.length) out.push('', '## 없는 근거', ...bad.map((x) => `- ${x.raw} — ${x.why}`));
  return `${out.join('\n')}\n`;
}

// 검사 — errors 는 `파일:줄 — 이유` · info 는 끝 줄에 쓸 수
export function check(b) {
  const sc = parseScreens(b.screens);
  const tb = b.enhance && b.tables == null ? { rows: [], errors: [] } : parseTables(b.tables); // 고도화는 새 테이블이 있을 때만 tables.md
  const errors = [...sc.errors, ...slideErrors(sc.rows, b.sbIndex), ...tb.errors];
  const screens = new Map(sc.rows.map((r) => [r.id, r]));
  const made = (id) => screens.get(id)?.scope === '만든다';

  if (tb.rows.length && !sectionOf(b.tables, '자리 없는 것')) errors.push('tables.md:1 — ## 자리 없는 것 절이 없다 — 줄이기 검토에서 화면에 나오는데 담을 자리가 없는 항목을 받아 적는다(없으면 「없음」)');
  const names = new Set();
  for (const t of tb.rows) {
    const at = `tables.md:${t.line}`;
    if (names.has(t.name)) errors.push(`${at} — ${t.name}: 같은 테이블이 두 번 나온다`);
    names.add(t.name);
    if (!t.screens.length) errors.push(`${at} — ${t.name}: 근거 화면이 비었다`);
    for (const s of t.screens) {
      if (!screens.has(s)) errors.push(`${at} — ${t.name}: 근거 화면 ${s} 이 screens.tsv 에 없다`);
      else if (!made(s)) errors.push(`${at} — ${t.name}: 근거 화면 ${s} 의 범위가 만든다가 아니다`);
    }
    if (!KINDS.includes(t.kind)) errors.push(`${at} — ${t.name}: 종류는 ${KINDS.join(' · ')} 중 하나여야 한다: '${t.kind}'`);
    if (!t.why) errors.push(`${at} — ${t.name}: 따로 둔 이유가 비었다`);
    else if (BAD_WHY.test(t.why)) errors.push(`${at} — ${t.name}: 나중에 필요할지 몰라서는 이유가 못 된다(${BAD_WHY.exec(t.why)[0]})`);
    if (!t.removeRaw) errors.push(`${at} — ${t.name}: 없애면 칸이 비었다 — 줄이기 검토 전이거나 답이 없는 테이블이다. 검토를 받거나 뺀다`);
    for (const s of t.remove) if (!screens.has(s)) errors.push(`${at} — ${t.name}: 없애면 칸의 ${s} 이 screens.tsv 에 없다`);
  }

  const reqs = b.reqs?.reqs;
  let parts = 0;
  if (b.reqsText == null) errors.push('reqs.json — 없다');
  else if (b.parseError) errors.push(`reqs.json:1 — JSON 이 아니다: ${b.parseError}`);
  else if (!Array.isArray(reqs)) errors.push('reqs.json:1 — reqs 배열이 없다');
  else {
    const byId = new Map();
    const order = new Map();
    const covered = new Set();
    for (const r of reqs) {
      const at = `reqs.json:${lineOf(b.reqsText, `"${r?.id}"`)}`;
      if (!r || typeof r.id !== 'string' || !r.id) { errors.push(`${at} — id 가 없다`); continue; }
      if (!validId(r.id)) { errors.push(`${at} — id '${r.id}': 영문 · 숫자 · _ . - 만 쓴다(파일 이름으로 쓴다)`); continue; }
      if (byId.has(r.id)) errors.push(`${at} — id 중복: ${r.id}`);
      byId.set(r.id, r);
      order.set(r.id, order.size);
      if (typeof r.title !== 'string' || !r.title.trim()) errors.push(`${at} — ${r.id}: title 이 없다`);
      if (!Number.isInteger(r.part) || r.part < 1) errors.push(`${at} — ${r.id}: part 는 1 이상 정수여야 한다`);
    }
    const nums = new Set([...byId.values()].map((r) => r.part).filter((p) => Number.isInteger(p) && p >= 1));
    parts = nums.size ? Math.max(...nums) : 0;
    for (let p = 1; p <= parts; p++) if (!nums.has(p)) errors.push(`reqs.json:1 — 묶음 번호에 빈 자리가 있다: ${p}번이 없다`);
    for (const r of byId.values()) {
      const at = `reqs.json:${lineOf(b.reqsText, `"${r.id}"`)}`;
      const list = (k) => {
        if (r[k] == null) return [];
        if (Array.isArray(r[k])) return r[k];
        errors.push(`${at} — ${r.id}: ${k} 는 배열이어야 한다`);
        return [];
      };
      for (const s of list('screens')) {
        covered.add(s);
        if (!screens.has(s)) errors.push(`${at} — ${r.id}: 화면 ${s} 이 screens.tsv 에 없다`);
        else if (!made(s)) errors.push(`${at} — ${r.id}: 화면 ${s} 의 범위가 만든다가 아니다`);
      }
      for (const a of list('after')) {
        if (!byId.has(a)) errors.push(`${at} — ${r.id}: after ${a} 이 reqs.json 에 없다`);
        else if (order.get(a) >= order.get(r.id)) errors.push(`${at} — ${r.id}: after ${a} 은 reqs.json 에서 자기보다 앞에 적힌 요건이어야 한다`);
        else if (byId.get(a).part > r.part) errors.push(`${at} — ${r.id}: after ${a} 의 묶음(${byId.get(a).part})이 자기 묶음(${r.part})보다 뒤다`);
      }
      const doc = b.docs[r.id];
      const dat = `reqs/${r.id}.md`;
      if (doc == null) { errors.push(`${dat} — 요건 문서가 없다`); continue; }
      for (const sec of ['요구', '수용 기준']) if (!sectionOf(doc, sec)) errors.push(`${dat}:1 — ## ${sec} 절이 없다`);
      const cr = criteriaOf(doc);
      if (sectionOf(doc, '수용 기준') && !cr.length) errors.push(`${dat}:1 — 수용 기준에 '- C1: …' 줄이 없다`);
      for (const { n, text } of sectionOf(doc, '수용 기준') ?? []) {
        if (/^\s*(?:[-*]|\d+\.)\s/.test(text) && !/^-\s+[A-Za-z0-9_.-]+:\s*\S/.test(text)) errors.push(`${dat}:${n} — 수용 기준 줄은 '- C1: …' 꼴이어야 한다`);
      }
      const seen = new Set();
      for (const c of cr) {
        if (seen.has(c.id)) errors.push(`${dat}:${c.line} — 기준 id 중복: ${c.id}`);
        seen.add(c.id);
      }
    }
    const skip = b.reqs.skip ?? [];
    if (!Array.isArray(skip)) errors.push('reqs.json:1 — skip 은 배열이어야 한다');
    else for (const s of skip) {
      if (!s || typeof s !== 'object' || Array.isArray(s)) { errors.push('reqs.json:1 — skip 항목은 { "screen", "reason" } 객체여야 한다'); continue; }
      covered.add(s.screen);
      if (!String(s.reason ?? '').trim()) errors.push(`reqs.json:${lineOf(b.reqsText, `"${s.screen}"`)} — skip ${s.screen}: 이유가 비었다`);
    }
    for (const s of sc.rows) if (s.scope === '만든다' && !covered.has(s.id)) errors.push(`screens.tsv:${s.line} — 화면 ${s.id} 이 어느 요건의 screens 에도, skip 에도 없다`);
  }

  if (b.rules != null) {
    nl(b.rules).split('\n').forEach((l, i) => {
      if (/^-\s/.test(l) && !l.includes('(근거:')) errors.push(`rules.md:${i + 1} — 규칙 줄에 (근거: 화면 ID) 가 없다`);
    });
  }
  const info = { screens: sc.rows.length, made: sc.rows.filter((r) => r.scope === '만든다').length, tables: tb.rows.length, reqs: Array.isArray(reqs) ? reqs.length : 0, parts };
  return { errors, info };
}

export const summaryLine = ({ errors, info }) => (errors.length
  ? `⛔ ${errors.length}건`
  : `✅ 검사 통과 — 화면 ${info.screens}(만든다 ${info.made}) · 테이블 ${info.tables}개 · 요건 ${info.reqs}개(묶음 ${info.parts})`);

// 승인 해시 — 계획 파일의 내용(줄바꿈 정규화)을 이름순으로
export function hashBundle(B) {
  const names = ['screens.tsv', 'tables.md', 'reqs.json'];
  if (existsSync(join(B, 'reqs'))) names.push(...readdirSync(join(B, 'reqs')).filter((f) => f.endsWith('.md')).sort().map((f) => `reqs/${f}`));
  if (existsSync(join(B, 'analysis'))) names.push(...readdirSync(join(B, 'analysis')).filter((f) => f.endsWith('.md')).sort().map((f) => `analysis/${f}`));
  if (existsSync(join(B, 'rules.md'))) names.push('rules.md');
  const files = {};
  for (const n of names) files[n] = existsSync(join(B, n)) ? sha(nl(readFileSync(join(B, n), 'utf8'))) : null;
  return { hash: sha(JSON.stringify(files)), files };
}

export const fingerprintOf = (doc, entry) => `${sha(nl(doc))}-${sha(JSON.stringify(entry))}`;

// 묶음 안 요건 — reqs.json 순(after 는 앞에 적힌 요건만 받는다 — check 가 막는다)
export const orderPart = (reqs, part) => reqs.filter((r) => r.part === part);

export const commitMessage = (cfg, req, revision) => (revision
  ? `fix: ${req.title} 수정 반영 (build ${cfg.name} · ${req.id})`
  : `feat: ${req.title} (build ${cfg.name} · ${req.id})`);

const won = (n) => `$${(n ?? 0).toFixed(2)}`;
const secs = (n) => `${Math.round(n ?? 0)}초`;

// state · reqs · screens 만으로 만든다 — 같은 입력이면 같은 글
export function reportText({ cfg, part, state, reqs, screens }) {
  const list = orderPart(reqs, part);
  const scr = new Map(screens.map((s) => [s.id, s]));
  const tag = (id) => (scr.get(id)?.slides ? `${id}(${scr.get(id).slides}장)` : id);
  const E = (r) => state.reqs?.[r.id] ?? {};
  const st = (r) => E(r).status ?? '대기';
  const first = [];
  for (const r of list) {
    const e = E(r);
    if (st(r) !== '완료') {
      let why = e.note ? ` — ${e.note}` : '';
      if (st(r) === '질문') why = ` — ${(e.impl?.questions ?? []).join(' / ') || e.note || '질문 글 없음'}`;
      if (st(r).startsWith('검토 필요')) {
        const unmet = (e.verdict?.criteria ?? []).filter((c) => c.verdict === 'unmet').map((c) => `${c.id}: ${c.evidence}`);
        const fix = (e.verdict?.findings ?? []).filter((f) => f.disposition === 'fix').map((f) => `${f.file}${f.line ? `:${f.line}` : ''} ${f.summary}`);
        why = ` — 남은 unmet ${unmet.length ? unmet.join(' / ') : '없음'} · 남은 fix 지적 ${fix.length ? fix.join(' / ') : '없음'}${e.verdict?.overall === 'fail' ? ' · 판정 전체 fail' : ''}`;
      }
      first.push(`- ${r.id} ${r.title}: ${st(r)}${why}`);
    }
  }
  for (const r of list) {
    for (const c of (E(r).verdict?.criteria ?? []).filter((x) => x.verdict === 'unknown')) first.push(`- ${r.id} ${c.id} 판정 못 함 — 화면에서 직접 확인: ${E(r).criteria?.[c.id] ?? c.id}`);
  }
  for (const r of list) {
    if (E(r).verdict && E(r).reviewCount == null) first.push(`- ${r.id} 리뷰 지적 수를 못 읽었다 — 판정에 옮긴 ${(E(r).verdict.findings ?? []).length}건을 runs/${r.id}-review-a.jsonl 의 리뷰 답과 직접 견줄 것`);
  }
  for (const r of list) {
    for (const f of (E(r).verdict?.findings ?? []).filter((x) => x.disposition === 'keep')) first.push(`- ${r.id} 남긴 리뷰 지적: ${f.summary}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''} — 이유: ${f.reason}`);
  }

  const out = [`# ${cfg.name} — ${part}번 묶음 정리본`, '', '| 요건 | 화면 | 상태 | 수정 | 커밋 | 비용 | 시간 |', '|---|---|---|---|---|---|---|'];
  for (const r of list) {
    const e = E(r);
    out.push(`| ${r.id} ${r.title} | ${(r.screens ?? []).map(tag).join(', ')} | ${st(r)} | ${e.rounds ?? 0} | ${e.commit ? e.commit.slice(0, 7) : '-'} | ${won(e.cost)} | ${secs(e.wallSec)} |`);
  }
  out.push('', '## 먼저 볼 것', ...(first.length ? first : ['- 없음']), '', '## 요건별');
  for (const r of list) {
    const e = E(r);
    const unknown = (e.verdict?.criteria ?? []).filter((c) => c.verdict === 'unknown');
    const total = Object.keys(e.criteria ?? {}).length;
    out.push('', `### ${r.id} ${r.title} — ${st(r)}`, `- 화면: ${(r.screens ?? []).map(tag).join(', ') || '-'}`,
      `- 직접 눌러 볼 것: ${unknown.length ? unknown.map((c) => `${c.id} ${e.criteria?.[c.id] ?? ''}`.trim()).join(' / ') : `없음 — 기준 ${total}개 모두 코드로 확인`}`,
      `- 기획서가 비어 정한 것: ${(e.impl?.decisions ?? []).join(' / ') || '없음'}`,
      `- 요건 밖 변경: ${(e.verdict?.extra ?? []).join(' / ') || '없음'}`,
      `- 리뷰 지적 ${e.reviewCount ?? '수를 못 읽음'} → 판정에 옮긴 것 ${(e.verdict?.findings ?? []).length} · 고쳐짐 ${(e.verdict?.findings ?? []).filter((f) => f.disposition === 'fixed').length}`,
      `- 남긴 지적: ${(e.verdict?.findings ?? []).filter((f) => f.disposition === 'keep').map((f) => `${f.summary} — ${f.reason}`).join(' / ') || '없음'}`,
      `- 바꾼 파일 ${e.changed ?? 0}개 · 커밋 ${e.commit ? e.commit.slice(0, 7) : '-'}`);
    const an = state.analysis?.[r.id];
    if (an) out.push(`- 현행 분석: 근거 ${an.cites ?? 0}곳 · 추정 ${an.guesses ?? 0}곳 · 질문 ${an.questions ?? 0}개 · ${won(an.cost)}`);
  }
  const rs = list.map(E);
  const w = state.windows;
  const last = rs.map((e) => e.endedAt).filter(Boolean).sort().pop();
  out.push('', '## 숫자', `- 비용 합 ${won(rs.reduce((a, e) => a + (e.cost ?? 0), 0))} · 시간 합 ${secs(rs.reduce((a, e) => a + (e.wallSec ?? 0), 0))}${last ? ` · 마지막 기록 ${last}` : ''}`,
    ...(list.some((r) => state.analysis?.[r.id]) ? [`- 현행 분석 비용 합 ${won(list.reduce((a, r) => a + (state.analysis?.[r.id]?.cost ?? 0), 0))}`] : []),
    `- 마지막 사용량 창: ${w ? `5시간 ${w.five == null ? '?' : `${Math.round(w.five * 100)}%`} · 7일 ${w.seven == null ? '?' : `${Math.round(w.seven * 100)}%`}` : '기록 없음'}`);
  return `${out.join('\n')}\n`;
}
