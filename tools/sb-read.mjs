#!/usr/bin/env node
// 기획서(스토리보드 pptx)를 장마다 글로 풀어 쓴다(36차) — node 내장만 쓴다. 설계안.
//   node .harness/tools/sb-read.mjs <파일.pptx> <출력 폴더> [--notes]
// 쓰는 것: <출력>/slides/NNN.md · <출력>/index.tsv. 발표자 노트는 기본으로 뺀다(--notes 면 장 끝 「## 노트」 절)
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, posix } from 'node:path';
import { inflateRawSync } from 'node:zlib';

const fail = (msg) => { throw new Error(msg); };

// ── zip: 끝의 중앙 디렉터리 → 항목 이름 · 위치
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) fail('zip 이 아니다(끝 디렉터리를 못 찾았다) — 암호가 걸렸거나 pptx 가 아닌 파일');
  if (eocd >= 20 && buf.readUInt32LE(eocd - 20) === 0x07064b50) fail('zip64 는 읽지 않는다');
  const count = buf.readUInt16LE(eocd + 10);
  const size = buf.readUInt32LE(eocd + 12);
  const start = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff) fail('zip64 는 읽지 않는다');
  const entries = new Map();
  let p = start;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) fail('zip 중앙 디렉터리가 깨졌다');
    const flags = buf.readUInt16LE(p + 8);
    if (flags & 1) fail('암호가 걸린 파일이다 — 암호를 풀어 저장해 다시');
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    entries.set(name, { method: buf.readUInt16LE(p + 10), csize: buf.readUInt32LE(p + 20), off: buf.readUInt32LE(p + 42) });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  const read = (name) => {
    const e = entries.get(name);
    if (!e) return null;
    if (buf.readUInt32LE(e.off) !== 0x04034b50) fail(`zip 항목 머리가 깨졌다: ${name}`);
    const from = e.off + 30 + buf.readUInt16LE(e.off + 26) + buf.readUInt16LE(e.off + 28);
    const raw = buf.subarray(from, from + e.csize);
    if (e.method === 0) return raw.toString('utf8');
    if (e.method === 8) return inflateRawSync(raw).toString('utf8');
    return fail(`지원하지 않는 압축 방식(${e.method}): ${name}`);
  };
  return { read };
}

// ── xml 글 뽑기(정규식 — 스토리보드가 쓰는 모양만)
const decode = (s) => s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (m, e) => {
  if (e[0] === '#') {
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : m; // 범위를 넘는 참조는 그대로 둔다
  }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e];
});
const paraText = (xml) => {
  let t = '';
  for (const m of xml.matchAll(/<a:t(?:\s[^>]*)?>([\s\S]*?)<\/a:t>|<a:br\s*\/?>/g)) t += m[1] === undefined ? ' ' : m[1];
  return decode(t).trim();
};
const paras = (xml) => [...xml.matchAll(/<a:p[\s>][\s\S]*?<\/a:p>/g)].map((m) => paraText(m[0])).filter(Boolean);
const attr = (xml, tag, name) => xml.match(new RegExp(`<${tag}\\s[^>]*?${name}="([^"]*)"`))?.[1];
const relsOf = (xml) => [...(xml ?? '').matchAll(/<Relationship\s[^>]*>/g)].map((m) => ({ id: attr(m[0], 'Relationship', 'Id'), target: attr(m[0], 'Relationship', 'Target'), type: attr(m[0], 'Relationship', 'Type') ?? '' }));
const resolve = (base, target) => (target.startsWith('/') ? target.slice(1) : posix.normalize(posix.join(posix.dirname(base), target)));

// 장 하나 — 문서 순서로 도형 글 · 표 줄을 모은다
function readSlide(xml) {
  const lines = [];
  let shapes = 0, tables = 0, pics = 0;
  for (const m of xml.matchAll(/<p:sp[\s>][\s\S]*?<\/p:sp>|<a:tbl>[\s\S]*?<\/a:tbl>|<p:pic[\s>]/g)) {
    const s = m[0];
    if (s.startsWith('<p:pic')) pics++;
    else if (s.startsWith('<a:tbl')) {
      tables++;
      for (const tr of s.matchAll(/<a:tr[\s>][\s\S]*?<\/a:tr>/g)) {
        const cells = [...tr[0].matchAll(/<a:tc[\s>][\s\S]*?<\/a:tc>/g)].map((c) => paras(c[0]).join(' ').replace(/\|/g, '\\|'));
        lines.push(`| ${cells.join(' | ')} |`);
      }
    } else {
      shapes++;
      const ph = attr(s, 'p:ph', 'type');
      if (['sldImg', 'sldNum', 'hdr', 'ftr', 'dt'].includes(ph)) continue;
      lines.push(...paras(s));
    }
  }
  return { lines, shapes, tables, pics };
}

function run(argv) {
  const notes = argv.includes('--notes');
  const [file, outDir] = argv.filter((a) => a !== '--notes');
  if (!file || !outDir) fail('사용법: node sb-read.mjs <파일.pptx> <출력 폴더> [--notes]');
  if (/\.ppt$/i.test(file)) fail('옛 ppt 형식이다 — pptx 로 저장해 다시');
  let buf;
  try { buf = readFileSync(file); } catch { fail(`파일을 못 읽는다: ${file}`); }
  if (buf.length < 22 || buf.readUInt16LE(0) !== 0x4b50) fail('zip 이 아니다 — pptx 가 아니거나 암호가 걸린 파일');
  const zip = readZip(buf);
  const pres = zip.read('ppt/presentation.xml');
  if (pres === null) fail('ppt/presentation.xml 이 없다 — pptx 가 아니다');
  const rels = relsOf(zip.read('ppt/_rels/presentation.xml.rels'));
  const slides = [...pres.matchAll(/<p:sldId\s[^>]*>/g)].map((m) => {
    const id = attr(m[0], 'p:sldId', 'r:id');
    const rel = rels.find((r) => r.id === id);
    if (!rel) fail(`장 연결을 못 찾았다: ${id}`);
    return resolve('ppt/presentation.xml', rel.target);
  });
  if (!slides.length) fail('장이 없다');

  const pad = Math.max(3, String(slides.length).length);
  mkdirSync(join(outDir, 'slides'), { recursive: true });
  const index = ['slide\tchars\tshapes\ttables\tpics\tnotes_chars\thead'];
  let bodyTotal = 0, noteTotal = 0;
  slides.forEach((path, i) => {
    const xml = zip.read(path);
    if (xml === null) fail(`장 파일이 없다: ${path}`);
    const s = readSlide(xml);
    const dir = posix.dirname(path);
    const relPath = `${dir}/_rels/${posix.basename(path)}.rels`;
    const noteRel = relsOf(zip.read(relPath)).find((r) => /notesSlide$/.test(r.type));
    const noteXml = noteRel ? zip.read(resolve(path, noteRel.target)) : null;
    const noteLines = noteXml ? readSlide(noteXml).lines : [];
    const chars = s.lines.reduce((n, l) => n + l.length, 0);
    const noteChars = noteLines.reduce((n, l) => n + l.length, 0);
    bodyTotal += chars;
    noteTotal += noteChars;
    let md = `# ${i + 1}장\n\n${s.lines.join('\n')}\n`;
    if (notes && noteLines.length) md += `\n## 노트\n\n${noteLines.join('\n')}\n`;
    writeFileSync(join(outDir, 'slides', `${String(i + 1).padStart(pad, '0')}.md`), md);
    const head = s.lines.slice(0, 6).join(' ¦ ').replace(/[\t\r\n]+/g, ' ').slice(0, 200);
    index.push([i + 1, chars, s.shapes, s.tables, s.pics, noteChars, head].join('\t'));
  });
  writeFileSync(join(outDir, 'index.tsv'), `${index.join('\n')}\n`);
  process.stdout.write(`장 ${slides.length} · 본문 ${bodyTotal}자 · 노트 ${noteTotal}자(${notes ? '넣음' : '뺌'})\n`);
  if (noteTotal > bodyTotal * 2) process.stdout.write('노트가 본문보다 훨씬 길다 — 변경 이력이면 빼고 읽는다\n');
}

try { run(process.argv.slice(2)); } catch (e) {
  process.stderr.write(`${e.message}\n`);
  process.exit(1);
}
