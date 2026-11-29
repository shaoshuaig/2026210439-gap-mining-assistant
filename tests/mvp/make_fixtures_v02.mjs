// v0.2 测试用 zip fixtures（Test 自写 zip 编码器，不调用 06-MVP/src/zip.js）。用法：node tests/mvp/make_fixtures_v02.mjs
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const ROOT = '/Users/shaoshuai/Documents/paper';
const FIX = path.join(ROOT, 'tests', 'mvp', 'fixtures');
const SAMPLE = path.join(ROOT, 'ziliao', '样例PDF');
const S = (prefix) => fs.readFileSync(path.join(SAMPLE, fs.readdirSync(SAMPLE).find((n) => n.startsWith(prefix))));

const gbk = (s) => execFileSync('iconv', ['-f', 'UTF-8', '-t', 'GBK'], { input: Buffer.from(s, 'utf8') });

// entries: [{ name: string|Buffer, data: Buffer, method: 0|8, utf8Flag: bool, declSize?: number }]
export function makeZip(entries) {
  const locals = []; const cds = []; let off = 0;
  for (const e of entries) {
    const nameB = Buffer.isBuffer(e.name) ? e.name : Buffer.from(e.name, 'utf8');
    const data = e.data || Buffer.alloc(0);
    const method = e.method ?? 8;
    const comp = method === 8 ? zlib.deflateRawSync(data) : data;
    const crc = zlib.crc32(data) >>> 0;
    const flags = e.utf8Flag ? 0x800 : 0;
    const size = e.declSize ?? data.length;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(size, 22);
    lh.writeUInt16LE(nameB.length, 26); lh.writeUInt16LE(0, 28);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6); cd.writeUInt16LE(flags, 8); cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(crc, 16); cd.writeUInt32LE(comp.length, 20); cd.writeUInt32LE(size, 24); cd.writeUInt16LE(nameB.length, 28);
    cd.writeUInt32LE(off, 42);
    locals.push(lh, nameB, comp); cds.push(cd, nameB);
    off += 30 + nameB.length + comp.length;
  }
  const cdBuf = Buffer.concat(cds);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12); eocd.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const n10 = S('N10'); const w01 = S('W01'); const n28 = S('N28'); const b2 = S('B2');
  const out = {};
  // 1) 含子目录、__MACOSX、.DS_Store、._*、非 PDF、伪 PDF、大写扩展名、stored 与 deflate 混合
  out['zip_mixed.zip'] = makeZip([
    { name: '资料/', data: Buffer.alloc(0), method: 0, utf8Flag: true },
    { name: '资料/子目录/', data: Buffer.alloc(0), method: 0, utf8Flag: true },
    { name: '资料/子目录/工业机器人与就业.pdf', data: n10, method: 8, utf8Flag: true },
    { name: '资料/Canaries.PDF', data: w01, method: 0, utf8Flag: true },
    { name: '根目录劳动时长.pdf', data: n28, method: 8, utf8Flag: false }, // UTF-8 名但未设标志
    { name: '__MACOSX/资料/子目录/._工业机器人与就业.pdf', data: Buffer.from('mac resource fork'), method: 0, utf8Flag: true },
    { name: '资料/.DS_Store', data: Buffer.from('ds store junk'), method: 0, utf8Flag: true },
    { name: '资料/._隐藏资源.pdf', data: Buffer.from('apple double'), method: 0, utf8Flag: true },
    { name: '资料/说明.txt', data: Buffer.from('这是说明文字'), method: 8, utf8Flag: true },
    { name: '资料/图片.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]), method: 0, utf8Flag: true },
    { name: '资料/伪装成PDF.pdf', data: Buffer.from('this is not a pdf at all'), method: 8, utf8Flag: true }
  ]);
  // 2) GBK 文件名、未设 UTF-8 标志
  out['zip_gbk.zip'] = makeZip([
    { name: gbk('中文目录/大语言模型对劳动力需求的影响.pdf'), data: b2, method: 8, utf8Flag: false },
    { name: gbk('工业机器人的应用如何影响劳动时长.pdf'), data: n28, method: 0, utf8Flag: false }
  ]);
  // 3) 损坏的 zip：a 截断（无目录结构）；b 有 PK 头的随机字节；c 目录完好但一个条目数据被篡改（CRC 不符）
  const good = makeZip([{ name: 'a.pdf', data: n28, method: 8, utf8Flag: true }, { name: 'b.pdf', data: n10, method: 8, utf8Flag: true }]);
  out['zip_corrupt_truncated.zip'] = good.subarray(0, Math.floor(good.length / 2));
  const rnd = Buffer.alloc(4096); for (let i = 0; i < rnd.length; i++) rnd[i] = (i * 2654435761) >>> 24; rnd.write('PK\x03\x04', 0, 'latin1');
  out['zip_corrupt_random.zip'] = rnd;
  const tampered = Buffer.from(good); const mid = 30 + 5 + 2000; for (let i = mid; i < mid + 64; i++) tampered[i] ^= 0xff;
  out['zip_corrupt_crc.zip'] = tampered;
  // 4) 路径穿越
  out['zip_traversal.zip'] = makeZip([
    { name: '../evil_traversal.pdf', data: n28, method: 8, utf8Flag: true },
    { name: 'ok/../../evil_traversal2.pdf', data: n28, method: 8, utf8Flag: true },
    { name: '/tmp/evil_abs.pdf', data: n28, method: 8, utf8Flag: true },
    { name: '..\\evil_backslash.pdf', data: n28, method: 8, utf8Flag: true },
    { name: '正常/安全文献.pdf', data: n10, method: 8, utf8Flag: true }
  ]);
  // 5) 超限：单个条目解压后 31MB；解压总量 18×29MB = 522MB（全是零，压缩后很小）
  const pdfHead = Buffer.from('%PDF-1.4\n');
  const big31 = Buffer.concat([pdfHead, Buffer.alloc(31 * 1024 * 1024)]);
  out['zip_entry_31mb.zip'] = makeZip([{ name: 'big31.pdf', data: big31, method: 8, utf8Flag: true }, { name: '正常.pdf', data: n28, method: 8, utf8Flag: true }]);
  const p29 = Buffer.concat([pdfHead, Buffer.alloc(29 * 1024 * 1024)]);
  out['zip_total_522mb.zip'] = makeZip(Array.from({ length: 18 }, (_, i) => ({ name: `part${i + 1}.pdf`, data: p29, method: 8, utf8Flag: true })));
  for (const [n, b] of Object.entries(out)) { fs.writeFileSync(path.join(FIX, n), b); console.log(n, b.length, 'bytes'); }
  // 自检：系统 unzip 能列出 GBK / mixed 条目
  console.log(execFileSync('unzip', ['-l', path.join(FIX, 'zip_mixed.zip')]).toString().split('\n').slice(-3).join(' | '));
}
