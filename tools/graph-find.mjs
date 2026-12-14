#!/usr/bin/env node
// 새 요구가 오면 과거 유사 요구와 그때 만진 파일을 찾는다 — 시작점을 공짜로 얻는 것이 목적이다. 설계안.
//   node .harness/tools/graph-find.mjs <용어…>          # 어근을 짧게, 여러 개 (--all: 대체된 기록 포함)
//   node .harness/tools/graph-find.mjs --files <경로조각> # 파일 → 그 파일을 만진 요구 (1홉)
//   node .harness/tools/graph-find.mjs --with <경로조각>  # 파일 → 같이 움직이는 파일 (2홉)
//   node .harness/tools/graph-find.mjs --source <req 앞부분> [--transcripts <폴더>]   # 그 기록을 쓴 대화의 코드 블록 (세션 기록에서)
//   node .harness/tools/graph-find.mjs --open | --check | --promote [정본문서] | --gaps [YYYY-MM-DD]   # --gaps: 그 날짜 뒤 커밋 중 바꾼 파일을 가리키는 살아있는 기록이 없는 것
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 설치에서는 .harness/tools/ 에 있다 — 설정은 ../harness.json, 저장소 루트는 ../../
const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const GRAPH = (() => {
  try { return JSON.parse(readFileSync(new URL('../harness.json', import.meta.url), 'utf8')).graph ?? {}; } catch { return {}; }
})();
// 기록 위치는 graph.store(저장소 루트 기준), 없으면 도구 기준 ../graph — cwd 기준이 아니다(훅은 어느 cwd 에서 돌지 보장이 없다)
export const STORE = process.env.HARNESS_GRAPH_STORE
  || (GRAPH.store ? resolve(ROOT, GRAPH.store) : fileURLToPath(new URL('../graph/requests.jsonl', import.meta.url)));

// 깨진 줄(JSON 이 아니거나 req 가 없다)은 어느 도구도 못 읽는다 — 건너뛰고 줄 번호를 --check 에 넘긴다. BOM · NFD(다른 OS 에서 온 파일)는 읽을 때 맞춘다
export function read(store = STORE) {
  const recs = [];
  const broken = [];
  if (!existsSync(store)) return { recs, broken };
  readFileSync(store, 'utf8').replace(/^\uFEFF/, '').normalize('NFC').split('\n').forEach((l, i) => {
    if (!l.trim()) return;
    try {
      const r = JSON.parse(l);
      if (typeof r?.req === 'string' && r.req.trim()) return void recs.push(r);
    } catch { /* 아래에서 깨진 줄로 */ }
    broken.push(i + 1);
  });
  return { recs, broken };
}
export const load = (store = STORE) => read(store).recs;

// 질의에서 걷어낼 흔한 말. ⛔ 도메인 명사는 넣지 않는다 — 그것들이 신호다
export const STOP = new Set(['수정', '변경', '추가', '관련', '기능', '코드', '부분', '처리', '개선',
  '오류', '문제', '누락', '적용', '반영', '생성', '분리', '확인', '제거', '정리', '개발', '수정사항',
  '작업', '어떻게', '무엇', '어디', '언제', '해줘', '알려줘', '하는', '해야', '지금', '다시', '좀']);

// terms 는 객체({현업어: 시스템어}) 또는 배열(구 기록)이다
const termKeys = (r) => (Array.isArray(r.terms) ? r.terms : Object.keys(r.terms || {}));
const termPairs = (r) => (Array.isArray(r.terms) ? [] : Object.entries(r.terms || {}));
// supersedes 는 문자열 1개 또는 배열(조각 여러 건을 정본 1건으로 통합할 때)
export const sup = (r) => [].concat(r.supersedes || []).filter(Boolean);
// 자기 대체 — 쓰는 때(graph-append)와 --check 가 같은 판정을 쓴다
export const selfSupersedes = (r, s) => (s === undefined ? sup(r).includes(r.req) : s === r.req);

// 훅과 CLI 가 같은 토크나이저를 쓴다. 조사를 떼야 용어 정확일치가 걸리고, 원형도 남겨 잘못 떼도 손해가 없다
const JOSA = ['으로서의', '으로서도', '으로써만', '로서만', '으로서', '으로써', '이라고', '에서는', '에서도', '으로는', '으로도', '에게서', '에게도', '에게는', '부터는', '까지는', '만으로', '로서', '로써', '한테서', '께서', '에서', '에는', '에도', '으로', '부터', '까지', '에게', '한테', '이나', '라도', '이란', '이라', '라고', '처럼', '만큼', '같이', '보다', '마다', '조차', '마저', '밖에', '대로', '더러', '뿐', '께', '는', '은', '를', '을', '가', '이', '의', '에', '도', '만', '과', '와', '랑', '로', '나', '란'];
// 맞는 조사를 모두 하나씩 뗀 어간 — 긴 조사 하나만 떼면 「확대로」가 「대로」에 걸려 「확대」를 잃는다. 「이란」의 「란」(정산사전이)처럼 앞이 이 · 으인 짧은 조사 떼기는 건너뛴다 · 「그대로」는 부사라 「대로」를 떼지 않는다
const stems = (t) => JOSA.filter((j) => t.endsWith(j) && !(j === '대로' && t.endsWith('그대로'))).map((j) => t.slice(0, -j.length)).filter((s, _, a) => !/[이으]$/.test(s) || !a.some((o) => o.length < s.length && s.startsWith(o)));
// 「명사 + 중 + 조사」(…중에 · 중인)는 명사도 — 조사 한 번 떼기로는 「…중」에서 멈춘다. 「중」 앞이 1글자면 집중 · 비중 같은 낱말이다
// 낱말에만 건다 — 이어 붙인 형에 걸면 「기록을 나중에」가 「기록을나」를 만든다
const DURING = /^([가-힣]{2,})중(?:에는|에도|에서|에|엔|인|이|일)$/;
function addTok(set, t) {
  if (t.length >= 2 && !STOP.has(t)) set.add(t);
  for (const bare of stems(t)) if (bare.length >= 2 && !STOP.has(bare)) set.add(bare);
}
export function tokenizeKo(prompt) {
  const ko = new Set();
  // 숫자·영문이 섞인 말을 먼저, 순수 한글을 따로 — [가-힣]{2,} 만 쓰면 섞인 말이 통째로 사라진다
  for (const raw of prompt.match(/[0-9A-Za-z]+[가-힣]+|[가-힣]+[0-9A-Za-z]+[가-힣]*/g) || []) addTok(ko, raw);
  for (const raw of prompt.match(/[가-힣]{2,}/g) || []) {
    addTok(ko, raw);
    const noun = raw.match(DURING)?.[1];
    if (noun && !STOP.has(noun)) ko.add(noun);
  }
  // 공백만 다른 형태(「목표 수립」=「목표수립」)를 질의에서 만든다 — 저장 쪽을 늘리지 않는다
  for (const phrase of prompt.split(/[^가-힣\s]+/)) {
    // 1글자 어절도 조합에는 넣는다 — 빼면 「기준 월」이 「기준월」이 안 된다
    const parts = phrase.trim().split(/\s+/).filter((w) => /^[가-힣]+$/.test(w));
    for (let i = 0; i < parts.length; i++) {
      for (let n = 2; n <= 3 && i + n <= parts.length; n++) {
        const joined = parts.slice(i, i + n).join('');
        if (joined.length <= 12) addTok(ko, joined);
      }
    }
  }
  // 2글자 어근 — 부분일치라 접미사가 붙으면 놓친다
  for (const t of [...ko]) if (t.length >= 3 && !STOP.has(t.slice(0, 2))) ko.add(t.slice(0, 2));
  return ko;
}
// 프로젝트 이름은 식별자로 치지 않는다 — 티켓 머리말의 이름이 경로 · 값에 두루 걸려 무관한 정본이 확신 1위가 됐다(원천 실측: 광역 정본 확신 1위 24 → 6 · 자기검색 그대로). 워크트리 폴더(이름-브랜치)는 앞부분만
const NAMES = new Set((GRAPH.names ?? [basename(ROOT).split(/[-_]/)[0]]).map((n) => String(n).toLowerCase()));
// 파일명·식별자는 따로 — 대문자 약어는 2자부터, 소문자 섞인 낱말은 5자부터(흔한 영어 낱말이 노이즈가 된다)
export function tokenizeIds(prompt) {
  return [...new Set([
    ...(prompt.match(/\b[A-Z][A-Z0-9]{1,}\b/g) || []),
    ...(prompt.match(/[A-Za-z_][A-Za-z0-9_.\-]{3,}/g) || []).filter((t) => t.length >= 5),
  ])].filter((t) => !NAMES.has(t.toLowerCase()));
}

// 참조 기록의 머리말 — 제목 머리 채점 · 저장소 밖 판정(append 거부 · --check) · 훅 종류 「원문」이 같은 조각을 쓴다. 따로 두면 「원문으로 보이는데 쓰기는 거부」가 생긴다
export const ORIGIN = '(?:\\S+ )?원문';
export const TITLE_PREFIX = new RegExp(`^(정본|용어 사전|용어 학습|공백 채움|공백 목록|정정|${ORIGIN})\\s*:\\s*`);
// 저장소 밖 주제 — 이 저장소의 파일도 테이블도 안 가리키는 기록은 다른 저장소 얘기일 수 있다(원천 실측: 옆 저장소 이식 조사가 5일 살아남았다). 참조 기록 · scope:meta(무엇을 들이고 뺐나)는 정상으로 빈다
export const offRepo = (r) => r.scope !== 'meta' && !TITLE_PREFIX.test(r.req) && !(r.files || []).length && !(r.tables || []).length;
// 제목 머리(접두어를 떼고 첫 구분자 앞)를 용어 키처럼 친다. ⛔ 5자 미만 n-gram 은 흔한 조각이 엉뚱한 기록에 걸린다
const TITLE_CACHE = new WeakMap();
export function titleKeys(rec) {
  let v = TITLE_CACHE.get(rec);
  if (v) return v;
  const head = String(rec.req || '').replace(TITLE_PREFIX, '').split(/[—(\[:]/)[0].trim();
  v = [];
  if (head.length >= 4) {
    v.push(head.toLowerCase().replace(/\s+/g, ''));
    // 토크나이저와 같은 규칙으로 쪼갠다 — 구두점으로 한 번 더, 순수 한글 어절만으로도
    for (const seg of head.split(/[·,/]+/)) {
      const raw = seg.trim().split(/\s+/).filter((w) => /^[가-힣A-Za-z0-9]{2,}$/.test(w));
      const koOnly = seg.trim().split(/\s+/).filter((w) => /^[가-힣]{2,}$/.test(w));
      for (const parts of [raw, koOnly])
        for (let i = 0; i < parts.length; i++)
          for (let n = 1; n <= 3 && i + n <= parts.length; n++) {
            const j = parts.slice(i, i + n).join('').toLowerCase();
            if (j.length >= 5 && j.length <= 16) v.push(j);
          }
    }
    v = [...new Set(v)];
  }
  TITLE_CACHE.set(rec, v);
  return v;
}

// 점수와 함께 신호의 종류를 돌려준다 — 「정확일치 1건」과 「흔한 말 세 군데 스침」이 같은 3점이라 판정은 부르는 쪽이 한다
export function scoreDetail(rec, queries) {
  const keys = termKeys(rec);
  // 용어 값은 식별자 질의에만 — 값까지 넣으면 1위가 정확일치 0 인 비율 56%(본문 질의 75건). 빼서 잃은 확신 52건은 전부 정확일치 0 · 식별자 조회 6/6 유지. 바꾸려면 다시 잰다
  const vals = termPairs(rec).map(([, v]) => v).join(' ').toLowerCase();
  const base = [rec.req, keys.join(' '), (rec.tables || []).join(' ')].join(' ').toLowerCase();
  const hayId = base + ' ' + vals;
  // 경로는 2점(1건만 맞아도 확실), note 스침은 1점 — 같은 가중이면 낱말이 스친 기록이 정본을 누른다
  const paths = (rec.files || []).join(' ').toLowerCase();
  const noteTxt = (rec.note || '').toLowerCase();
  let s = 0, exact = 0, body = 0, near = 0;
  for (const q of queries) {
    const t = q.toLowerCase();
    // 공백을 무시하고 비교한다 — 토크나이저는 공백 든 토큰을 만들지 못한다
    const tn = t.replace(/\s+/g, '');
    if (keys.some((x) => x.toLowerCase().replace(/\s+/g, '') === tn)) { s += 3; exact++; }   // 용어 정확 일치
    else if (titleKeys(rec).includes(tn)) { s += 3; exact++; }          // 제목 머리 일치
    else if (paths.includes(t)) { s += 2; near++; }                     // 경로가 직접 지목
    else if ((/[가-힣]/.test(t) ? base : hayId).includes(t)) { s += 1; body++; }  // 용어 값은 식별자 조회에만
    else if (noteTxt.includes(t)) { s += 1; body++; }                   // 함정 본문에 스침
  }
  return { s, exact, body, near };
}

export const score = (rec, queries) => scoreDetail(rec, queries).s;

export function findByFile(recs, needle) {
  const n = needle.toLowerCase();
  return recs.filter((r) => (r.files || []).some((f) => f.toLowerCase().includes(n)));
}

// 파생 색인 — 저장은 평평한 줄 목록이고 대체 관계는 읽을 때 만든다. 기록 순서는 줄 순서다
export function index(recs) {
  const out = recs.map((r, i) => ({ ...r, seq: i + 1 }));
  for (const r of out) {
    const heirs = out.filter((x) => sup(x).includes(r.req));
    if (heirs.length) {
      r.supersededBy = heirs[0];
      r.validTo = heirs[0].recorded || heirs[0].date;  // 이 기록이 낡은 시점
    }
  }
  return out;
}

// 2홉: 파일 → 그 파일을 만진 요구 → 그 요구가 같이 만진 파일
export function coChange(recs, needle) {
  const n = needle.toLowerCase();
  const hits = findByFile(recs, n);
  const co = new Map();
  for (const r of hits) {
    for (const f of new Set(r.files || [])) {
      if (f.toLowerCase().includes(n)) continue;
      if (!co.has(f)) co.set(f, { n: 0, reqs: [] });
      const e = co.get(f);
      e.n++;
      e.reqs.push(r);
    }
  }
  return { hits, co: [...co.entries()].sort((a, b) => b[1].n - a[1].n || a[0].localeCompare(b[0])) };
}

// Claude Code 가 세션 기록 폴더 이름을 만드는 규칙 — 영숫자가 아니면 전부 '-'
export const slug = (path) => path.replace(/[\\/]+$/, '').replace(/[^A-Za-z0-9]/g, '-');
const CLAUDE_HOME = () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
const transcriptDir = () => join(CLAUDE_HOME(), 'projects', slug(ROOT));
// 세션 파일과 그 세션의 서브에이전트 파일(<세션>/subagents/)
function transcripts(dir) {
  const jsonl = (d) => readdirSync(d).filter((n) => n.endsWith('.jsonl')).map((n) => join(d, n));
  const subs = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => join(dir, e.name, 'subagents')).filter((d) => existsSync(d));
  return [...jsonl(dir), ...subs.flatMap(jsonl)];
}
const SOURCE_BLOCKS = 6, SOURCE_CHARS = 4000;
// 쓴 자리 = req 가 든 도구 호출 중 가장 이른 것(원천 실측: 두 달 기록 76건 중 67건이 기록 날짜 ±2일 대화). 그 앞 사람 입력부터 거기까지의 답에서 코드 블록을 꺼낸다
export function source(req, files) {
  const esc = (t) => JSON.stringify(t).slice(1, -1);
  // 도구 입력을 JSON 문자열로 놓고 본다 — req 는 그대로(인자 · 파일 내용)거나 한 번 더 감싸여(heredoc 안 JSON) 들어 있다
  const forms = [esc(req), esc(esc(req))];
  const probe = req.split(/["\\]/).sort((a, b) => b.length - a.length)[0];
  let hit = null;
  for (const file of files) {
    const buf = readFileSync(file);
    if (!buf.includes(probe)) continue;
    const lines = buf.toString('utf8').split('\n');
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes(probe)) continue;
      let o;
      try { o = JSON.parse(lines[i]); } catch { continue; }
      if (o.type !== 'assistant' || !Array.isArray(o.message?.content)) continue;
      const uses = o.message.content.filter((c) => c.type === 'tool_use').map((c) => JSON.stringify(c.input ?? ''));
      if (!uses.some((u) => forms.some((f) => u.includes(f)))) continue;
      const ts = String(o.timestamp ?? '');
      if (!hit || ts < hit.ts) hit = { file, line: i + 1, ts, lines };
      break;  // 파일 안은 시간순 — 첫 줄이 그 파일에서 가장 이르다
    }
  }
  if (!hit) return null;
  const texts = [];
  for (let i = hit.line - 1; i >= 0; i--) {
    let o;
    try { o = JSON.parse(hit.lines[i]); } catch { continue; }
    const c = o.message?.content;
    if (o.type === 'assistant' && Array.isArray(c)) texts.unshift(...c.filter((x) => x.type === 'text').map((x) => x.text));
    // 도구 결과도 user 줄이다 — 사람 입력은 글이 있는 것
    if (o.type === 'user' && !o.isMeta && (typeof c === 'string' || (Array.isArray(c) && c.some((x) => x.type === 'text')))) break;
  }
  const blocks = [...texts.join('\n').matchAll(/```([^\n`]*)\n([\s\S]*?)```/g)].map((m) => ({ lang: m[1].trim(), body: m[2].trimEnd() }));
  return { file: hit.file, line: hit.line, ts: hit.ts, blocks };
}

// 무결성 — 문자열로 잇는 구조라 오타 한 글자로 사슬이 끊긴다
export function check(recs, { fileExists } = {}) {
  const byReq = new Map();
  for (const r of recs) byReq.set(r.req, r);
  const problems = [];

  for (const r of recs) {
    for (const s of sup(r)) {
      const old = byReq.get(s);
      if (!old) { problems.push(['고아 대체', `줄${r.seq} ${r.req.slice(0, 40)} → 「${s.slice(0, 40)}」 (그런 기록 없음)`]); continue; }
      if (old.seq >= r.seq) problems.push(['기록순 역행', `줄${r.seq} 가 줄${old.seq} 을 대체 — 나중 것이 먼저 기록될 수 없다`]);
      if (selfSupersedes(r, s)) problems.push(['자기 대체', `줄${r.seq} ${r.req.slice(0, 40)}`]);
      // 소급 기록이 최신을 대체하면 기록순은 정상이어도 세상시간으로는 과거가 최신을 무효화한다
      if (r.date && old.date && r.date < old.date) {
        problems.push(['세상시간 역행', `${r.date} 기록이 더 최신인 ${old.date} 을 대체 — 소급 기록에는 supersedes 를 붙이지 않는다`]);
      }
    }
  }
  // 공유 모드에서 둘이 같은 기록을 따로 대체하면 병합 뒤 이 꼴이 된다 — 늦게 쓴 쪽이 앞 정본을 대체하면 사슬이 한 줄로 돌아온다
  const at = (seqs) => seqs.map((n) => `줄${n}`).join(' · ');
  const dupes = new Map();
  for (const r of recs) for (const s of sup(r)) dupes.set(s, [...(dupes.get(s) || []), r.seq]);
  for (const [req, seqs] of dupes) {
    if (seqs.length > 1) problems.push(['중복 대체', `「${req.slice(0, 40)}」 를 ${seqs.length}개 기록(${at(seqs)})이 대체한다 — 사슬이 갈라진다\n       ⇒ 맨 앞 줄(줄${seqs[0]})은 그대로 두고, 뒤 줄(${at(seqs.slice(1))})은 supersedes 를 바로 앞 줄의 req 로 바꾼다`]);
  }
  // 경고만 — merge=union 은 제자리 수정의 옛 줄 · 새 줄을 다 남긴다
  const lines = new Map();
  for (const r of recs) lines.set(r.req, [...(lines.get(r.req) || []), r.seq]);
  const sameReq = [...lines].filter(([, seqs]) => seqs.length > 1);

  // 경로가 사라졌으면 그래프가 코드보다 낡았다. ⛔ 대체된 기록은 뺀다 — 경로 소멸이 대체의 이유인 경우가 많아 영구 오탐이 된다
  const superseded = new Set(recs.flatMap(sup));
  const gone = [];
  if (fileExists) {
    for (const r of recs) {
      if (superseded.has(r.req)) continue;
      for (const f of r.files || []) if (!fileExists(f.replace(/:\d+(-\d+)?$/, ''))) gone.push([r, f]);
    }
  }
  const noRecorded = recs.filter((r) => !r.recorded);
  const retro = recs.filter((r) => r.recorded && r.date && r.date < r.recorded);

  // 같은 용어를 여러 기록이 가질 때 과거가 1위면 새 세션이 낡은 값을 답한다 — 「최신이 1위인가」까지만 본다
  const owners = new Map();
  for (const r of recs) for (const k of termKeys(r)) {
    const nk = k.toLowerCase().replace(/\s+/g, '');
    if (!owners.has(nk)) owners.set(nk, []);
    owners.get(nk).push(r);
  }
  const stale = [];
  for (const [k, v] of owners) {
    if (v.length < 2) continue;
    const top = v.map((r) => ({ r, s: scoreDetail(r, [k]).s }))
      .sort((a, b) => b.s - a.s || String(b.r.date).localeCompare(String(a.r.date)))[0].r;
    const newest = [...v].sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    if (String(top.date) < String(newest.date)) stale.push({ k, top, newest, n: v.length });
  }
  // ⏸ 표식 누락 후보 — 「하다 말았다」는 기계가 못 정해 낱말로 후보만 올린다. 표식은 note 맨 앞에서만 인정한다
  const OPEN_WORD = /미구현|구현 보류|「일단 대기」|중단됨/;
  const unmarked = recs.filter((r) => !superseded.has(r.req) && !(r.note || '').startsWith('⏸') &&
    OPEN_WORD.test([r.req, r.note || '', ...Object.values(Array.isArray(r.terms) ? {} : r.terms || {})].join(' ')));

  // 경고만 — 새 기록은 append 가 막는다. 남은 것은 지우거나 scope:meta 를 넣는다
  const offTopic = recs.filter((r) => !superseded.has(r.req) && offRepo(r));

  return { problems, sameReq, gone, noRecorded, retro, stale, unmarked, offTopic, dupTerms: [...owners.values()].filter((v) => v.length > 1).length };
}

// 정렬: 정확일치 유무 → 점수 → 살아있는 기록 → 최신
// 정확일치 먼저 — 합만으로 세우면 1위가 정확일치 0 인 비율 39%, 첫 키로 바꾼 뒤 11%(본문 질의 75건). 바꾸려면 다시 잰다
export const rank = (pool, qs) => pool.map((r) => ({ r, ...scoreDetail(r, qs) })).filter((x) => x.s > 0)
  .sort((a, b) => (b.exact > 0 ? 1 : 0) - (a.exact > 0 ? 1 : 0) || b.s - a.s
    || (a.r.validTo ? 1 : 0) - (b.r.validTo ? 1 : 0)
    || String(b.r.date).localeCompare(String(a.r.date)));

// 1위 독점 — 살아있는 기록마다 그 req 로 묻되 자기는 빼고 1위를 센다. 광역 기록이 다른 질문을 가로채면 훅 카드가 한 장으로 쏠린다(설치 실측: note 1,102자 기록이 상위3 점유 81%)
// 자기를 넣으면 제목 정확일치로 늘 자기가 1위라 독점이 안 보인다(이 PC 그래프 4곳 174/180 · 10/10 · 29/29 · 11/11)
// 질의만 최근 200건 — 경쟁 풀은 살아있는 전체라야 오래된 광역 기록의 가로채기가 보인다(원천 실측). 질의까지 전부면 기록 수의 제곱 — 181건에서 --check 0.7 → 3.1초
const MONOPOLY_QUERIES = 200;
export function monopoly(recs) {
  const dead = new Set(recs.flatMap(sup));
  const live = recs.filter((r) => !dead.has(r.req));
  const wins = new Map();
  let n = 0;
  for (const q of live.slice(-MONOPOLY_QUERIES)) {
    const qs = [...tokenizeKo(q.req), ...tokenizeIds(q.req)];
    const top = rank(live.filter((r) => r !== q), qs)[0];
    if (!top) continue;
    n++;
    wins.set(top.r, (wins.get(top.r) || 0) + 1);
  }
  const top = [...wins].sort((a, b) => b[1] - a[1]).slice(0, 3);
  return { live: live.length, n, top, share: n ? Math.round((top.reduce((a, [, v]) => a + v, 0) / n) * 100) : 0 };
}

if (process.argv[1] && process.argv[1].endsWith('graph-find.mjs')) {
  let args = process.argv.slice(2);
  const { recs: raw, broken } = read();
  const recs = index(raw);

  if (!recs.length) { console.log('기록이 없다. .harness/tools/graph-append.mjs 로 먼저 쌓는다.'); process.exit(0); }
  if (!args.length) {
    console.error('사용법: node .harness/tools/graph-find.mjs <용어…>  |  --files <경로조각>  |  --with <경로조각>  |  --open  |  --check  |  --gaps [날짜]  |  --source <req 앞부분>  |  --promote [정본문서]');
    console.error(`현재 누적 ${recs.length}건`);
    process.exit(1);
  }
  const stale = (r) => (r.validTo ? `   ⚠️ 낡음 — ${r.validTo} 에 대체됨` : '');

  // 승격 후보 — 반복 등장하는 용어는 정본 문서로 올린다
  if (args[0] === '--promote') {
    const doc = args[1];
    const docText = doc && existsSync(doc) ? readFileSync(doc, 'utf8') : null;
    const freq = new Map();
    for (const r of recs) {
      for (const k of termKeys(r)) {
        if (!freq.has(k)) freq.set(k, { n: 0, means: new Set() });
        const e = freq.get(k);
        e.n++;
        for (const [kk, v] of termPairs(r)) if (kk === k) e.means.add(v);
      }
    }
    const ranked = [...freq.entries()].sort((a, b) => b[1].n - a[1].n);
    const THRESHOLD = 3;
    const cand = ranked.filter(([k, e]) => e.n >= THRESHOLD && (!docText || !docText.includes(k)));

    console.log(`용어 ${ranked.length}종 (기록 ${recs.length}건)`);
    if (doc && !docText) console.log(`⚠️ 정본 문서를 못 찾았다: ${doc} — 중복 검사를 건너뛴다`);
    console.log(`\n── 승격 후보 (${THRESHOLD}회 이상${docText ? ' · 정본에 아직 없음' : ''}) ──`);
    if (!cand.length) console.log('  없다.');
    for (const [k, e] of cand) {
      console.log(`  ${e.n}회  ${k}${e.means.size ? `  → ${[...e.means][0]}` : '  ⚠️ 의미 미기록'}`);
    }
    console.log(`\n── 전체 빈도 (상위 12) ──`);
    for (const [k, e] of ranked.slice(0, 12)) {
      const inDoc = docText ? (docText.includes(k) ? '✅정본' : '  ') : '  ';
      console.log(`  ${String(e.n).padStart(2)}회 ${inDoc}  ${k}`);
    }
    process.exit(0);
  }

  if (args[0] === '--files') {
    const hits = findByFile(recs, args.slice(1).join(' '));
    if (!hits.length) { console.log(`「${args.slice(1).join(' ')}」를 만진 기록이 없다.`); process.exit(0); }
    console.log(`이 파일을 만진 요구 ${hits.length}건\n`);
    for (const r of hits) console.log(`  ${r.date}  ${r.req}${stale(r)}`);
    console.log(`\n⇒ 같이 움직이는 파일: node .harness/tools/graph-find.mjs --with ${args.slice(1).join(' ')}`);
    process.exit(0);
  }

  // 2홉 — 「이 파일을 고치면 무엇이 같이 움직이나」
  if (args[0] === '--with') {
    const needle = args.slice(1).join(' ');
    if (!needle) { console.error('사용법: --with <경로조각>'); process.exit(1); }
    const { hits, co } = coChange(recs, needle);
    if (!hits.length) { console.log(`「${needle}」를 만진 기록이 없다.`); process.exit(0); }
    console.log(`「${needle}」를 만진 요구 ${hits.length}건에서 같이 움직인 파일\n`);
    if (!co.length) { console.log('  단독으로만 등장한다.'); process.exit(0); }
    // 1회뿐인 동반은 우연이다 — 반복된 것만 보여준다. 전부 보려면 --all
    const all = args.includes('--all');
    const shown = all ? co : co.filter(([, e]) => e.n > 1);
    for (const [f, e] of (shown.length ? shown : co)) {
      const rate = Math.round((e.n / hits.length) * 100);
      console.log(`  ${String(e.n).padStart(2)}/${hits.length}  ${rate === 100 ? '⛔항상' : rate >= 60 ? '⭐자주' : '     '}  ${f}`);
    }
    const hidden = co.length - shown.length;
    if (!all && shown.length && hidden > 0) console.log(`  … 1회만 동반한 파일 ${hidden}개 생략 (--all 로 전부)`);
    const always = co.filter(([, e]) => e.n === hits.length);
    if (always.length) console.log(`\n⛔ 위 ⛔항상 표시는 예외 없이 같이 바뀐 파일이다 — 한쪽만 고치면 조용히 어긋난다.`);
    process.exit(0);
  }

  // 커밋 빈틈 — 여럿이 쓰는 로컬 설치에서 동료가 한 일은 내 그래프에 없다. 목록만 낸다 — 무엇을 왜 바꿨는지는 도구가 뽑지 않는다
  if (args[0] === '--gaps') {
    const { spawnSync } = await import('node:child_process');
    const git = (...a) => spawnSync('git', a, { encoding: 'utf8', maxBuffer: 1 << 28 });
    const top = git('rev-parse', '--show-toplevel');
    if (top.status !== 0) { console.error('⛔ git 저장소가 아니다 — 저장소 루트에서 돌린다'); process.exit(1); }
    const since = args[1] ?? recs.map((r) => r.recorded || r.date).filter(Boolean).sort()[0];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(since ?? '')) { console.error(`⛔ 날짜는 YYYY-MM-DD 다: ${since}`); process.exit(1); }
    const key = (f) => f.replace(/\\/g, '/').replace(/:\d+(-\d+)?$/, '').toLowerCase();
    const gone = new Set(recs.flatMap(sup));
    const known = new Set(recs.filter((r) => !gone.has(r.req)).flatMap((r) => r.files || []).map(key));
    // 지금 없는 파일 · 기록 파일 자체는 채울 거리가 아니다
    const root = top.stdout.trim();
    const real = (p) => (existsSync(p) ? realpathSync.native(p) : resolve(p)).toLowerCase();  // 짧은 이름(8.3) · 대소문자가 달라도 같은 파일
    const left = (f) => existsSync(resolve(root, f)) && real(resolve(root, f)) !== real(STORE);
    const commits = git('log', '--no-merges', '--date=short', '--format=%x1e%h%x09%ad%x09%s', '--name-only').stdout.split('\x1e').filter((c) => c.trim()).map((c) => {
      const [head, ...files] = c.split('\n').map((l) => l.trim()).filter(Boolean);
      const [hash, date, subject] = head.split('\t');
      return { hash, date, subject, files: files.filter(left) };
    }).filter((c) => c.date >= since);
    const gaps = commits.filter((c) => c.files.length && !c.files.some((f) => known.has(key(f))));
    console.log(`커밋 빈틈 ${gaps.length}건 — ${since} 뒤 커밋 ${commits.length}건 가운데 바꾼 파일을 가리키는 살아있는 기록이 하나도 없는 것`);
    for (const c of gaps) console.log(`\n${c.hash} ${c.date} ${c.subject}\n   ${c.files.slice(0, 5).join(' · ')}${c.files.length > 5 ? ` … 외 ${c.files.length - 5}개` : ''}`);
    if (gaps.length) console.log('\n⇒ 요구 단위로 묶어 node .harness/tools/graph-append.mjs 로 적는다(date 는 그 커밋 날짜) — 무엇을 왜 바꿨는지는 사람 · 세션이 읽고 쓴다');
    process.exit(0);
  }

  // 기록에는 요약만 있다 — 그때 주고받은 원문(쿼리 · 명령)은 세션 기록에서 되찾는다. 조회라 못 찾아도 exit 0 · 아무것도 쓰지 않는다
  if (args[0] === '--source') {
    const rest = args.slice(1);
    const t = rest.indexOf('--transcripts');
    const custom = t >= 0 ? rest.splice(t, 2)[1] : null;
    const q = rest.join(' ');
    if (!q) { console.error('사용법: --source <req 또는 앞부분> [--transcripts <세션 기록 폴더>]'); process.exit(1); }
    const exact = recs.filter((r) => r.req === q);
    const found = exact.length ? exact.slice(-1) : recs.filter((r) => r.req.startsWith(q));
    if (!found.length) { console.log(`「${q}」로 시작하는 기록이 없다 — req 의 앞부분을 그대로 적는다.`); process.exit(0); }
    if (found.length > 1) {
      console.log(`「${q}」로 시작하는 기록 ${found.length}건 — 하나만 남게 더 길게 적는다\n`);
      for (const r of found) console.log(`  ${r.date}  ${r.req}`);
      process.exit(0);
    }
    const [rec] = found;
    const day = rec.recorded || rec.date;
    const dir = custom ? resolve(custom) : transcriptDir();
    if (!existsSync(dir)) {
      console.log(`세션 기록 폴더가 없다: ${dir}\n⇒ 다른 PC · 다른 경로에서 한 작업이면 --transcripts <폴더> 로 알려 준다`);
      process.exit(0);
    }
    const files = transcripts(dir);
    const src = source(rec.req, files);
    if (!src) {
      let keep = 30;  // Claude Code 기본값
      try { keep = JSON.parse(readFileSync(join(CLAUDE_HOME(), 'settings.json'), 'utf8')).cleanupPeriodDays ?? keep; } catch { /* 설정 없음 */ }
      console.log(`「${rec.req.slice(0, 60)}」(${day}) — 이 req 가 어느 도구 호출에도 없다 (세션 기록 ${files.length}개)`);
      if (Date.now() - Date.parse(day) > keep * 864e5) console.log(`⇒ 기록 날짜가 보관 기간(cleanupPeriodDays ${keep}일)보다 오래됐다 — ${keep}일 지나 지워졌을 수 있다`);
      else console.log('⇒ 이관 · 일괄 기록(대화가 아니라 스크립트가 쓴 것)이거나 다른 폴더의 세션일 수 있다');
      process.exit(0);
    }
    const when = new Date(src.ts).toLocaleString('sv');
    const gap = Math.round(Math.abs(Date.parse(when.slice(0, 10)) - Date.parse(day)) / 864e5);
    const rel = src.file.slice(dir.length + 1).replace(/\\/g, '/');
    console.log(`쓴 자리: ${rel}:${src.line} · ${when.slice(0, 16)} · 기록 날짜 ${day} 과 ${gap}일 차${gap > 2 ? ' ⚠️ 쓴 자리가 아니라 나중에 다시 언급한 자리일 수 있다' : ''}`);
    if (!src.blocks.length) console.log(`그 턴의 답에 코드 블록이 없다 — 세션 파일을 직접 본다: ${src.file}`);
    let shown = 0, chars = 0;
    for (const b of src.blocks) {
      if (shown === SOURCE_BLOCKS || (shown && chars + b.body.length > SOURCE_CHARS)) break;
      shown++;
      chars += b.body.length;
      console.log(`\n── 코드 블록 ${shown}/${src.blocks.length}${b.lang ? ` · ${b.lang}` : ''} ──\n${b.body.slice(0, SOURCE_CHARS)}`);
    }
    if (shown < src.blocks.length) console.log(`\n… 나머지 ${src.blocks.length - shown}개 — 세션 파일을 직접 본다: ${src.file}`);
    process.exit(0);
  }

  // 열린 작업 목록 — 훅은 주제가 겹칠 때만 붙여 주므로 「뭐 하다 말았나」는 여기서 본다
  if (args[0] === '--open') {
    const gone2 = new Set(recs.flatMap(sup));
    const open = recs.filter((r) => !gone2.has(r.req) && (r.note || '').startsWith('⏸'));
    console.log(open.length ? `⏸ 열린 작업 ${open.length}건` : '열린 작업 없음.');
    for (const r of open) console.log(`\n⏸ ${r.date} ${r.req}\n   ${r.note || ''}`);
    process.exit(0);
  }

  // 무결성 검증 — 문자열 참조로 잇는 구조의 유일한 약점을 시끄럽게 만든다
  if (args[0] === '--check') {
    // 기록 파일은 작업 트리끼리 함께 쓴다(worktree-link) — 여기 이력에 없던 파일이 다른 작업 트리에 있으면 아직 안 합쳐진 브랜치의 것이다. 이력에 있던 파일이면 지운 것이라 그대로 ⛔
    const { spawnSync } = await import('node:child_process');
    const git = (...a) => spawnSync('git', a, { encoding: 'utf8' }).stdout ?? '';
    let trees;
    const elsewhere = new Set();
    const inOtherTree = (f) => {
      if (!trees) {
        const top = resolve(git('rev-parse', '--show-toplevel').trim() || '.').toLowerCase();
        trees = git('worktree', 'list', '--porcelain').split('\n').filter((l) => l.startsWith('worktree ')).map((l) => resolve(l.slice(9).trim())).filter((t) => t.toLowerCase() !== top);
      }
      return trees.some((t) => existsSync(join(t, f))) && !git('log', '-1', '--format=%h', '--', f).trim() && Boolean(elsewhere.add(f));
    };
    const { problems, sameReq, gone, noRecorded, retro, stale, unmarked, offTopic, dupTerms } = check(recs, { fileExists: (f) => existsSync(f) || inOtherTree(f) });
    console.log(`기록 ${recs.length}건 · 대체 사슬 ${recs.filter((r) => r.supersedes).length}건\n`);
    console.log('── 줄 형식 ──');
    console.log(broken.length ? `  ⛔ 깨진 줄 ${broken.length}개 — 줄 ${broken.join(', ')} (JSON 이 아니거나 req 가 없다 — 어느 도구도 읽지 못한다)\n` : '  이상 없음.\n');
    console.log('── 사슬 무결성 ──');
    if (!problems.length) console.log('  이상 없음.');
    for (const [kind, msg] of problems) console.log(`  ⛔ ${kind}: ${msg}`);
    for (const [req, seqs] of sameReq) {
      console.log(`  ⚠️ 같은 req ${seqs.length}줄(${seqs.map((n) => `줄${n}`).join(' · ')}): 「${req.slice(0, 40)}」`);
      console.log('       ⇒ 병합이 제자리 수정의 옛 줄까지 남긴 것이면 옛 줄을 지운다. 여럿이 쓰는 기록은 제자리에서 고치지 말고 supersedes 로 새 줄을 쓴다');
    }
    console.log('\n── 경로 무결성 (그래프가 코드보다 낡았나) ──');
    if (!gone.length && !elsewhere.size) console.log(`  이상 없음 — 참조 경로 전부 존재.`);
    if (elsewhere.size) console.log(`  ⚠️ 다른 작업 트리에만 있는 경로 ${elsewhere.size}개 — 그 브랜치가 합쳐지기 전이다: ${[...elsewhere].slice(0, 5).join(', ')}`);
    for (const [r, f] of gone) console.log(`  ⛔ 없는 경로  ${f}\n              ← ${r.date} ${r.req.slice(0, 44)}`);
    console.log('\n── 용어 선점 (낡은 값이 최신을 밀어내나) ──');
    console.log(`  중복 용어 ${dupTerms}개 중 과거가 1위인 것 ${stale.length}개`);
    for (const x of stale) {
      console.log(`  ⛔ 「${x.k}」 1위=${x.top.date} < 최신=${x.newest.date} (${x.n}개 기록)`);
      console.log(`       1위 : ${x.top.req.slice(0, 60)}`);
      console.log(`       최신 : ${x.newest.req.slice(0, 60)}`);
      console.log(`       ⇒ 1위 기록의 값이 낡았으면 supersedes 로 무효화하거나 그 용어 키를 뺀다`);
    }
    console.log('\n── 열린 작업 표식 (하다 만 것이 훅에 잡히나) ──');
    if (!unmarked.length) console.log('  이상 없음 — 표식 누락 후보 없음.');
    for (const r of unmarked) {
      console.log(`  ⚠️ ${r.date} ${r.req.slice(0, 56)}`);
      console.log(`       ⇒ 아직 하다 만 것이면 note 앞에 ⏸ 를 붙인다 (훅이 순위 밖이어도 붙여 준다). 끝난 것이면 그냥 둔다`);
    }
    console.log('\n── 저장소 밖 주제 (이 저장소 지식이 맞나) ──');
    if (!offTopic.length) console.log('  이상 없음 — 전부 이 저장소의 파일·테이블을 가리킨다.');
    for (const r of offTopic) {
      console.log(`  ⚠️ ${r.date} ${r.req.slice(0, 56)}`);
      console.log('       ⇒ 이 저장소의 파일·테이블을 하나도 안 가리킨다. 다른 저장소 얘기면 지운다.');
      console.log('         들이고 뺀 결정이라 가리킬 것이 없으면 "scope":"meta" 를 넣는다');
    }
    // 훅을 켜는 조건과 같은 수 — 20건 · 상위3 점유 50%. 신호용이라 exit 에 넣지 않는다
    console.log('\n── 1위 독점 (자기를 뺀 1위 — 한 기록이 다른 질문을 가로채나) ──');
    const m = monopoly(recs);
    if (m.live < 20) console.log(`  살아있는 기록 ${m.live}건 — 20건부터 잰다`);
    else {
      console.log(`  질의 ${m.n} · 상위3 점유 ${m.share}%${m.share < 50 ? ' — 이상 없음' : ''}`);
      if (m.share >= 50) {
        for (const [r, v] of m.top) console.log(`  ⚠️ 1위 독점 — ${v}/${m.n}  ${r.req.slice(0, 50)} (note ${(r.note || '').length}자)`);
        console.log('       ⇒ 광역 기록을 주제별로 나누거나 note 를 줄인다 — 이대로 훅을 켜면 카드가 이 기록으로 쏠린다');
      }
    }
    console.log('\n── 시간 ──');
    console.log(`  recorded 없음 ${noRecorded.length}건 (구 기록 — 순서는 줄 번호로 판정한다)`);
    console.log(`  소급 기록 ${retro.length}건 (date < recorded — 정상이다, 과거를 나중에 적은 것)`);
    process.exit(problems.length || gone.length || stale.length || broken.length ? 1 : 0);
  }

  // ⛔ 대체된 기록은 기본 제외(--all 로 포함)
  const all = args.includes('--all');
  args = args.filter((a) => a !== '--all');
  const pool = all ? recs : recs.filter((r) => !r.validTo);
  let queries = args;
  let ranked = rank(pool, queries);
  // 문장을 통째로 주면 한 덩어리 부분일치라 0건이 난다 — 0건이고 공백이 있으면 훅과 같은 토크나이저로 다시 찾는다
  if (!ranked.length && args.some((a) => /\s/.test(a))) {
    const sentence = args.join(' ');
    queries = [...tokenizeKo(sentence), ...tokenizeIds(sentence)];
    ranked = rank(pool, queries);
    if (ranked.length) console.log(`(문장을 토큰 ${queries.length}개로 나눠 다시 찾았다)\n`);
  }
  if (!ranked.length) {
    console.log(`「${args.join(' ')}」로 걸리는 과거 요구가 없다 (누적 ${recs.length}건).`);
    console.log('⇒ 새 영역이다. 평소대로 코드를 탐색하고, 알아낸 뒤 사용자가 쓴 말을 graph-alias 로 등록한다.');
    process.exit(0);
  }

  console.log(`유사 요구 ${ranked.length}건 (누적 ${recs.length}건 중${all ? '' : ', 대체된 기록 제외 — 전부 보려면 --all'})\n`);
  for (const { r, s } of ranked.slice(0, 5)) {
    console.log(`[점수 ${s}] ${r.date}  ${r.req}${stale(r)}`);
    const pairs = termPairs(r);
    if (pairs.length) for (const [k, v] of pairs) console.log(`  용어  ${k} → ${v}`);
    else if (termKeys(r).length) console.log(`  용어  ${termKeys(r).join(' · ')}`);
    for (const t of r.tables || []) console.log(`  DB    ${t}`);
    for (const f of r.files || []) console.log(`  파일  ${f}`);
    if (r.note) console.log(`  ⚠️ ${r.note}`);
    console.log();
  }

  // 기능 이력 — 같은 용어가 여러 번 나오면 최신순으로. 「그 뒤에 바뀌었나」가 가장 자주 필요한 질문이다
  for (const q of args) {
    const hist = recs
      .filter((r) => termKeys(r).some((k) => k.toLowerCase() === q.toLowerCase()))
      .sort((a, b) => String(b.date).localeCompare(String(a.date)));
    if (hist.length < 2) continue;
    console.log(`── 「${q}」 이력 ${hist.length}건 (최신순) ──`);
    hist.forEach((r, i) => {
      console.log(`  ${r.date}  ${i === 0 ? '⭐최신' : r.validTo ? '⚠️낡음' : '     '}  ${r.req}`);
      if (r.validTo) console.log(`            ↓ ${r.validTo} 에 대체됨: ${r.supersededBy.req.slice(0, 46)}`);
      if (sup(r).length) console.log(`            ↑ 이전을 대체: ${sup(r).join(' · ')}`);
    });
    console.log('⚠️ 최신 것부터 본다 — 아래쪽은 그 뒤에 바뀌었을 수 있다.\n');
  }

  // 상위 결과의 파일 빈도 — 「이 주제는 늘 여기부터」
  const freq = new Map();
  for (const { r } of ranked.slice(0, 5)) for (const f of r.files || []) freq.set(f, (freq.get(f) || 0) + 1);
  const hot = [...freq.entries()].filter(([, n]) => n > 1).sort((a, b) => b[1] - a[1]);
  if (hot.length) {
    console.log('── 반복 등장 파일 ──');
    for (const [f, n] of hot) console.log(`  ${n}회  ${f}`);
  }
}
