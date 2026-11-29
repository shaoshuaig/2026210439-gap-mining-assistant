// zip 解压（AC-23）：只用 Node 自带 zlib，自行解析 central directory，只支持 stored(0) 与 deflate(8)
// - 跳过 __MACOSX/、._*、.DS_Store、目录和非 PDF 文件
// - 文件名：带 UTF-8 标志（bit 11）按 UTF-8；否则先按 UTF-8 严格解码，失败再按 GBK
// - 防路径穿越：解出的文件从不按 zip 内路径落盘（由 pipeline 以 D<n>.pdf 保存），含 ../ 或绝对路径的条目直接拒绝
// - 防 zip 炸弹：zip 本身 ≤ 300MB（上传层限制），声明的解压总量 ≤ 500MB，单个 PDF ≤ 30MB，
//   且实际解压长度必须等于声明长度（maxOutputLength 限死），CRC 必须一致
const zlib = require('zlib');

const MAX_ZIP_SIZE = 300 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED = 500 * 1024 * 1024;

class ZipError extends Error {}

const utf8Strict = new TextDecoder('utf-8', { fatal: true });
const gbk = new TextDecoder('gbk');

function decodeName(bytes, utf8Flag) {
  if (utf8Flag) return Buffer.from(bytes).toString('utf8');
  try { return utf8Strict.decode(bytes); } catch (_) { return gbk.decode(bytes); }
}

function isZipBuffer(buf) {
  return !!buf && buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && (buf[2] === 3 || buf[2] === 5) && (buf[3] === 4 || buf[3] === 6);
}

function findEOCD(buf) {
  const min = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= min; i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) return i;
  }
  return -1;
}

// 读取 central directory，返回条目列表
function readEntries(buf) {
  const eocd = findEOCD(buf);
  if (eocd < 0) throw new ZipError('zip 文件已损坏（找不到目录结构），无法解压');
  let count = buf.readUInt16LE(eocd + 10);
  let cdSize = buf.readUInt32LE(eocd + 12);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // ZIP64：通过 locator 找到 ZIP64 EOCD
    const loc = eocd - 20;
    if (loc < 0 || buf.readUInt32LE(loc) !== 0x07064b50) throw new ZipError('zip 文件已损坏（ZIP64 目录缺失），无法解压');
    const z64 = Number(buf.readBigUInt64LE(loc + 8));
    if (z64 < 0 || z64 + 56 > buf.length || buf.readUInt32LE(z64) !== 0x06064b50) throw new ZipError('zip 文件已损坏（ZIP64 目录无效），无法解压');
    count = Number(buf.readBigUInt64LE(z64 + 32));
    cdSize = Number(buf.readBigUInt64LE(z64 + 40));
    cdOffset = Number(buf.readBigUInt64LE(z64 + 48));
  }
  if (cdOffset + cdSize > buf.length) throw new ZipError('zip 文件已损坏或不完整，无法解压');
  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError('zip 文件已损坏（目录条目无效），无法解压');
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16);
    let compSize = buf.readUInt32LE(p + 20);
    let size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    let localOffset = buf.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > buf.length) throw new ZipError('zip 文件已损坏（目录条目越界），无法解压');
    const name = decodeName(buf.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    // ZIP64 扩展字段
    let e = p + 46 + nameLen;
    const eEnd = e + extraLen;
    while (e + 4 <= eEnd) {
      const id = buf.readUInt16LE(e);
      const len = buf.readUInt16LE(e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff && q + 8 <= e + 4 + len) { size = Number(buf.readBigUInt64LE(q)); q += 8; }
        if (compSize === 0xffffffff && q + 8 <= e + 4 + len) { compSize = Number(buf.readBigUInt64LE(q)); q += 8; }
        if (localOffset === 0xffffffff && q + 8 <= e + 4 + len) { localOffset = Number(buf.readBigUInt64LE(q)); q += 8; }
      }
      e += 4 + len;
    }
    entries.push({ name, flags, method, crc, compSize, size, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function baseName(name) {
  const parts = name.split('/').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : '';
}

// 是否应静默跳过（系统附带文件、目录）
function isJunk(name) {
  const n = name.replace(/\\/g, '/');
  if (n.endsWith('/')) return true;
  if (n.split('/').includes('__MACOSX')) return true;
  const b = baseName(n);
  return b.startsWith('._') || b === '.DS_Store';
}

function isUnsafePath(name) {
  const n = name.replace(/\\/g, '/');
  return n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').includes('..');
}

function readData(buf, en) {
  const lh = en.localOffset;
  if (lh + 30 > buf.length || buf.readUInt32LE(lh) !== 0x04034b50) throw new ZipError('条目头损坏');
  const start = lh + 30 + buf.readUInt16LE(lh + 26) + buf.readUInt16LE(lh + 28);
  if (start + en.compSize > buf.length) throw new ZipError('条目数据不完整');
  const raw = buf.subarray(start, start + en.compSize);
  let out;
  if (en.method === 0) out = raw;
  else if (en.method === 8) {
    try { out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, en.size + 1) }); }
    catch (_) { throw new ZipError('解压失败'); }
  } else throw new ZipError('不支持的压缩方式');
  if (out.length !== en.size) throw new ZipError('解压后大小与记录不符');
  if (typeof zlib.crc32 === 'function' && (zlib.crc32(out) >>> 0) !== (en.crc >>> 0)) throw new ZipError('校验和不符');
  return out;
}

/**
 * 从 zip 中取出全部 PDF。
 * opts: { maxPdfSize, isPdf(buf) }
 * 返回 { pdfs: [{ name, path, buffer, size }], rejected: [{ name, error }] }
 * zip 整体有问题（损坏、超限）时抛出 ZipError（message 为中文提示）
 */
function extractPdfs(buf, opts) {
  const maxPdf = opts.maxPdfSize;
  if (buf.length > MAX_ZIP_SIZE) throw new ZipError('zip 文件超过 300MB，已拒绝');
  let entries;
  try { entries = readEntries(buf); }
  catch (e) { if (e instanceof ZipError) throw e; throw new ZipError('zip 文件已损坏，无法解压'); }
  const cands = [];
  const rejected = [];
  let total = 0;
  for (const en of entries) {
    if (isJunk(en.name)) continue;
    const b = baseName(en.name.replace(/\\/g, '/'));
    if (!/\.pdf$/i.test(b)) { rejected.push({ name: en.name, error: '不是 PDF 文件，已跳过' }); continue; }
    if (isUnsafePath(en.name)) { rejected.push({ name: en.name, error: '路径不安全（含 .. 或绝对路径），已拒绝' }); continue; }
    if (en.flags & 0x1) { rejected.push({ name: b, error: '该文件在 zip 中已加密，无法解压' }); continue; }
    if (en.size > maxPdf) { rejected.push({ name: b, error: '超过 30MB，已拒绝' }); continue; }
    total += en.size;
    cands.push(en);
  }
  if (total > MAX_TOTAL_UNCOMPRESSED) throw new ZipError('zip 解压后总大小超过 500MB，已拒绝');
  const pdfs = [];
  for (const en of cands) {
    const b = baseName(en.name.replace(/\\/g, '/'));
    let data;
    try { data = readData(buf, en); }
    catch (e) { rejected.push({ name: b, error: 'zip 中该文件已损坏，无法解压（' + (e instanceof ZipError ? e.message : '未知错误') + '）' }); continue; }
    if (opts.isPdf && !opts.isPdf(data)) { rejected.push({ name: b, error: '不是 PDF 文件，已拒绝' }); continue; }
    pdfs.push({ name: b, path: en.name, buffer: data, size: data.length });
  }
  return { pdfs, rejected };
}

module.exports = { extractPdfs, isZipBuffer, decodeName, ZipError, MAX_ZIP_SIZE, MAX_TOTAL_UNCOMPRESSED };
