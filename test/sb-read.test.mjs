// 36차 — sb-read: pptx(zip)를 장마다 글로 푼다 · 장 순서는 sldIdLst · 표 · 묶음 도형 · 엔티티 · 노트
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { tmp } from './scene.mjs';

const TOOL = fileURLToPath(new URL('../tools/sb-read.mjs', import.meta.url));
const run = (...a) => spawnSync(process.execPath, [TOOL, ...a], { encoding: 'utf8' });

// zip 쓰기 도우미 — files: [이름, 내용, 방식(0 저장 · 8 deflate)]
const CRC = (() => { const t = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function zip(files) {
  const parts = [], cd = [];
  let off = 0;
  for (const [name, text, method] of files) {
    const nm = Buffer.from(name), raw = Buffer.from(text);
    const data = method === 8 ? deflateRawSync(raw) : raw;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc32(raw), 14); lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(nm.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(method, 10);
    ch.writeUInt32LE(crc32(raw), 16); ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(nm.length, 28); ch.writeUInt32LE(off, 42);
    parts.push(lh, nm, data);
    cd.push(ch, nm);
    off += 30 + nm.length + data.length;
  }
  const cdBuf = Buffer.concat(cd);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}

const NOTE = '변경 이력 메모';
const NS = 'xmlns:a="a" xmlns:p="p" xmlns:r="r"';
const para = (t) => `<a:p><a:r><a:t>${t}</a:t></a:r></a:p>`;
const sp = (...ps) => `<p:sp><p:txBody>${ps.map(para).join('')}</p:txBody></p:sp>`;
const slide = (body) => `<p:sld ${NS}><p:cSld><p:spTree>${body}</p:spTree></p:cSld></p:sld>`;
const notesOf = (t) => `<p:notes ${NS}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr></p:sp>${sp(t)}<p:sp><p:nvSpPr><p:nvPr><p:ph type="sldNum"/></p:nvPr></p:nvSpPr><p:txBody>${para('9')}</p:txBody></p:sp></p:spTree></p:cSld></p:notes>`;
const rel = (id, type, target) => `<Relationship Id="${id}" Type="http://x/${type}" Target="${target}"/>`;
const rels = (...r) => `<Relationships>${r.join('')}</Relationships>`;

// 파일 번호와 장 순서가 다르다 — sldIdLst 순서: slide3(rId1) → slide1(rId2) → slide2(rId3)
const table = '<p:graphicFrame><a:tbl><a:tr><a:tc><a:txBody>' + para('항목') + '</a:txBody></a:tc><a:tc><a:txBody>' + para('값') + '</a:txBody></a:tc></a:tr>'
  + '<a:tr><a:tc><a:txBody>' + para('이름') + '</a:txBody></a:tc><a:tc><a:txBody>' + para('A') + para('B') + '</a:txBody></a:tc></a:tr></a:tbl></p:graphicFrame>';
const grouped = `<p:grpSp><p:grpSpPr/>${sp('묶음 안 글')}</p:grpSp><p:pic><p:nvPicPr/></p:pic>`;
const brPara = '<p:sp><p:txBody><a:p><a:r><a:t>줄</a:t></a:r><a:br/><a:r><a:t>바꿈</a:t></a:r></a:p></p:txBody></p:sp>';
const FILES = [
  ['[Content_Types].xml', '<Types/>', 8],
  ['ppt/presentation.xml', `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/><p:sldId id="258" r:id="rId3"/></p:sldIdLst></p:presentation>`, 8],
  ['ppt/_rels/presentation.xml.rels', rels(rel('rId1', 'slide', 'slides/slide3.xml'), rel('rId2', 'slide', 'slides/slide1.xml'), rel('rId3', 'slide', 'slides/slide2.xml')), 0],
  ['ppt/slides/slide1.xml', slide(sp('둘째 장 제목', '본문 R&amp;D') + brPara + grouped), 8],
  ['ppt/slides/_rels/slide1.xml.rels', rels(rel('rId1', 'notesSlide', '../notesSlides/notesSlide1.xml')), 0],
  ['ppt/notesSlides/notesSlide1.xml', notesOf('변경 이력 메모'), 8],
  ['ppt/slides/slide2.xml', slide(sp('셋째 장')), 0],
  ['ppt/slides/slide3.xml', slide(sp('첫 장') + table), 8],
];
const make = () => { const dir = tmp('sbread-'); const f = join(dir, 'a.pptx'); writeFileSync(f, zip(FILES)); return { dir, f }; };
const rd = (dir, rel) => readFileSync(join(dir, rel), 'utf8');

test('⭐ 장 순서는 sldIdLst · 글 · 표 줄 · 묶음 도형 · 엔티티 · index 칸 — 노트는 기본으로 뺀다', () => {
  const { dir, f } = make();
  const out = join(dir, 'out');
  const r = run(f, out);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(rd(out, 'slides/001.md'), '# 1장\n\n첫 장\n| 항목 | 값 |\n| 이름 | A B |\n');
  const s2 = rd(out, 'slides/002.md');
  assert.match(s2, /^# 2장\n\n둘째 장 제목\n본문 R&D\n줄 바꿈\n묶음 안 글\n$/);
  assert.ok(!s2.includes('노트') && !s2.includes('변경 이력'));
  assert.equal(rd(out, 'slides/003.md'), '# 3장\n\n셋째 장\n');
  const rows = rd(out, 'index.tsv').trimEnd().split('\n').map((l) => l.split('\t'));
  assert.deepEqual(rows[0], ['slide', 'chars', 'shapes', 'tables', 'pics', 'notes_chars', 'head']);
  assert.equal(rows[1][0], '1'); assert.equal(rows[1][2], '1'); assert.equal(rows[1][3], '1'); assert.equal(rows[1][4], '0'); assert.equal(rows[1][5], '0');
  assert.equal(rows[1][6], '첫 장 ¦ | 항목 | 값 | ¦ | 이름 | A B |');
  assert.equal(rows[2][4], '1'); assert.equal(rows[2][5], String(NOTE.length));
  assert.match(r.stdout, new RegExp(`장 3 · 본문 \\d+자 · 노트 ${NOTE.length}자\\(뺌\\)\\n`));
});

test('⭐ --notes 면 장 파일 끝에 「## 노트」 절이 들어간다 · 노트가 본문의 2배를 넘으면 경고 한 줄', () => {
  const { dir, f } = make();
  const out = join(dir, 'out');
  const r = run(f, out, '--notes');
  assert.equal(r.status, 0, r.stderr);
  assert.match(rd(out, 'slides/002.md'), /\n## 노트\n\n변경 이력 메모\n$/);
  assert.ok(!rd(out, 'slides/002.md').includes('\n9\n'));
  assert.match(r.stdout, new RegExp(`노트 ${NOTE.length}자\\(넣음\\)`));
  assert.ok(!r.stdout.includes('훨씬 길다'));

  const long = [...FILES.filter((x) => !x[0].includes('notesSlide1')), ['ppt/notesSlides/notesSlide1.xml', notesOf('가'.repeat(500)), 8]];
  const g = join(dir, 'long.pptx');
  writeFileSync(g, zip(long));
  assert.match(run(g, join(dir, 'o2')).stdout, /노트가 본문보다 훨씬 길다 — 변경 이력이면 빼고 읽는다/);
});

test('⭐ 두 번 돌려도 같은 결과 · 출력 폴더의 다른 파일은 지우지 않는다', () => {
  const { dir, f } = make();
  const out = join(dir, 'out');
  run(f, out);
  writeFileSync(join(out, 'mine.txt'), 'x');
  const a = [rd(out, 'index.tsv'), rd(out, 'slides/001.md')];
  const r = run(f, out);
  assert.equal(r.status, 0);
  assert.deepEqual([rd(out, 'index.tsv'), rd(out, 'slides/001.md')], a);
  assert.equal(rd(out, 'mine.txt'), 'x');
});

test('⛔ zip 아닌 파일 · presentation.xml 없는 zip · .ppt · 암호 · 없는 파일은 이유 한 줄과 exit 1', () => {
  const dir = tmp('sbread-bad-');
  const txt = join(dir, 'a.pptx');
  writeFileSync(txt, 'plain text, not a zip file at all');
  const r = run(txt, join(dir, 'o'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /zip/);

  const none = join(dir, 'none.pptx');
  writeFileSync(none, zip([['hello.txt', 'x', 0]]));
  const n = run(none, join(dir, 'o'));
  assert.equal(n.status, 1);
  assert.match(n.stderr, /presentation\.xml/);

  const old = join(dir, 'old.ppt');
  writeFileSync(old, 'x');
  const o = run(old, join(dir, 'o'));
  assert.equal(o.status, 1);
  assert.match(o.stderr, /pptx 로 저장해 다시/);

  const enc = Buffer.from(zip([['ppt/presentation.xml', '<x/>', 0]]));
  enc.writeUInt16LE(1, enc.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 8);
  const e = join(dir, 'enc.pptx');
  writeFileSync(e, enc);
  assert.match(run(e, join(dir, 'o')).stderr, /암호/);

  assert.equal(run(join(dir, 'missing.pptx'), join(dir, 'o')).status, 1);
  assert.equal(run(join(dir, 'a.pptx')).status, 1);
});

test('범위를 넘는 숫자 문자 참조는 그대로 두고 · 표 칸 글의 | 는 \\| 로 쓴다', () => {
  const t = tmp('sb-edge-');
  const cell = (s) => `<a:tc><a:txBody>${para(s)}</a:txBody></a:tc>`;
  const body = `${sp('범위 밖 &#99999999; 끝')}<p:graphicFrame><a:tbl><a:tr>${cell('가|나')}${cell('값')}</a:tr></a:tbl></p:graphicFrame>`;
  const files = [
    ['ppt/presentation.xml', `<p:presentation ${NS}><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst></p:presentation>`, 8],
    ['ppt/_rels/presentation.xml.rels', rels(rel('rId1', 'slide', 'slides/slide1.xml')), 0],
    ['ppt/slides/slide1.xml', slide(body), 8],
  ];
  writeFileSync(join(t, 'a.pptx'), zip(files));
  const r = run(join(t, 'a.pptx'), join(t, 'out'));
  assert.equal(r.status, 0, r.stderr);
  const md = readFileSync(join(t, 'out', 'slides', '001.md'), 'utf8');
  assert.match(md, /&#99999999;/);
  assert.match(md, /\| 가\\\|나 \| 값 \|/);
});
