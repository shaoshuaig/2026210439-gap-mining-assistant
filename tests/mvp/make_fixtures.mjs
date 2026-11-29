// Test 自建：生成测试用文件到 tests/mvp/fixtures/（不依赖 06-MVP 代码）
// - big_31mb.pdf     ：合法 PDF 结构，含一页文字，外加约 31MB 的随机字节流对象（> 30MB）
// - scanned_noText.pdf：3 页，每页只有一张位图，没有任何文字层（模拟扫描版）
// - not_pdf.txt       ：普通文本文件
// - fake_pdf.pdf      ：扩展名是 .pdf，但内容不是 PDF
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';

const DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'fixtures');
fs.mkdirSync(DIR, { recursive: true });

function buildPdf(objs) {
  // objs: array of Buffer bodies (object n = index+1)
  const parts = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
  let off = parts[0].length;
  const offsets = [];
  objs.forEach((body, i) => {
    offsets.push(off);
    const b = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from('\nendobj\n')]);
    parts.push(b); off += b.length;
  });
  let xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  offsets.forEach((o) => { xref += String(o).padStart(10, '0') + ' 00000 n \n'; });
  xref += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${off}\n%%EOF\n`;
  parts.push(Buffer.from(xref));
  return Buffer.concat(parts);
}
const S = (s) => Buffer.from(s, 'latin1');
const stream = (dict, data) => Buffer.concat([S(`<< ${dict} /Length ${data.length} >>\nstream\n`), data, S('\nendstream')]);

// 1) 大文件
{
  const text = S('BT /F1 18 Tf 72 720 Td (Large test file for the 30MB size limit.) Tj ET');
  const big = crypto.randomBytes(31 * 1024 * 1024 + 123);
  const objs = [
    S('<< /Type /Catalog /Pages 2 0 R >>'),
    S('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),
    S('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>'),
    stream('', text),
    S('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'),
    stream('', big) // 未被引用的大对象，只用来撑大体积
  ];
  fs.writeFileSync(path.join(DIR, 'big_31mb.pdf'), buildPdf(objs));
}

// 2) 扫描版（纯图片，无文字层）
{
  const W = 600, H = 800, N = 3;
  const objs = [S('<< /Type /Catalog /Pages 2 0 R >>'), null];
  const kids = [];
  for (let p = 0; p < N; p++) {
    const raw = Buffer.alloc((W * 3 + 1) * H);
    for (let y = 0; y < H; y++) {
      raw[y * (W * 3 + 1)] = 0;
      for (let x = 0; x < W; x++) {
        // 白底 + 若干“文字行”样的灰条，看起来像扫描页
        const line = (y % 40) < 14 && y > 60 && y < 740 && x > 60 && x < 540 && ((x * 7 + y + p * 13) % 23) > 4;
        const v = line ? 40 : 245;
        const i = y * (W * 3 + 1) + 1 + x * 3;
        raw[i] = raw[i + 1] = raw[i + 2] = v;
      }
    }
    const img = zlib.deflateSync(raw);
    const pageNo = objs.length + 1;
    const contNo = pageNo + 1;
    const imgNo = pageNo + 2;
    kids.push(`${pageNo} 0 R`);
    objs.push(S(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contNo} 0 R /Resources << /XObject << /Im0 ${imgNo} 0 R >> >> >>`));
    objs.push(stream('', S('q 612 0 0 792 0 0 cm /Im0 Do Q')));
    objs.push(stream(`/Type /XObject /Subtype /Image /Width ${W} /Height ${H} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns ${W} >>`, img));
  }
  objs[1] = S(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${N} >>`);
  fs.writeFileSync(path.join(DIR, 'scanned_noText.pdf'), buildPdf(objs));
}

// 3) 非 PDF
fs.writeFileSync(path.join(DIR, 'not_pdf.txt'), '这是一个普通文本文件，不是 PDF。\nplain text, not a PDF.\n');
fs.writeFileSync(path.join(DIR, 'fake_pdf.pdf'), '这个文件扩展名是 .pdf，但内容只是文本。\n');

for (const n of fs.readdirSync(DIR)) console.log(n, fs.statSync(path.join(DIR, n)).size);
