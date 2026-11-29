// v0.2 mock 模式测试：AC-23（zip）、AC-24（60 篇、分批、合并综合）及多批下回归 AC-09/10/11/15/16（另含 AC-05~08、13 的接口级抽查）
// 用法：TEST_PORT=3919 node tests/mvp/run_v02_mock.mjs
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as L from './lib.mjs';

const R = [];
const log = (k, ok, msg) => { R.push({ k, ok, msg }); console.log(`${ok ? 'PASS' : 'FAIL'} ${k} ${msg}`); };
const FAKE = '本研究通过对全国三千家建筑企业的问卷调查证明';
const F = (n) => path.join(L.FIX, n);
const SAMPLE = (p) => path.join(L.SAMPLE_DIR, fs.readdirSync(L.SAMPLE_DIR).find((n) => n.startsWith(p)));
const BIGZIP = path.join(L.ROOT, 'ziliao', 'AI就业文献PDF.zip');
const BIGDIR = path.join(L.ROOT, 'ziliao', 'AI就业文献PDF');
const nfc = (s) => s.normalize('NFC');
const bigNames = new Map(fs.readdirSync(BIGDIR).filter((n) => /\.pdf$/i.test(n)).map((n) => [nfc(n), path.join(BIGDIR, n)]));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const isZh = (s) => /[一-鿿]/.test(s);

function formNamed(list) { // list: [[path, uploadName]]
  const fd = new FormData();
  for (const [p, n] of list) fd.append('files', new Blob([fs.readFileSync(p)]), n || path.basename(p));
  return fd;
}
async function alive() { try { return (await fetch(L.BASE + '/')).status === 200; } catch (_) { return false; } }
async function servedSha(bid, fid) { const r = await fetch(`${L.BASE}/api/batches/${bid}/files/${fid}/pdf`); return sha(Buffer.from(await r.arrayBuffer())); }

const srv = await L.startServer({ LLM_PROVIDER: 'mock', MOCK_FAIL_DOC: 'N06' });
const extraMap = {};
try {
  // ================= AC-23 =================
  { // 混合 zip：子目录、__MACOSX、.DS_Store、._*、非 PDF、伪 PDF、大写扩展名、stored+deflate、UTF-8 名未设标志
    const r = await L.api('POST', '/api/batches', formNamed([[F('zip_mixed.zip')]]));
    const files = r.data.batch?.files || []; const names = files.map((f) => f.name).sort();
    const rej = (r.data.rejected || []).map((x) => `${x.name}：${x.error}`);
    const expect = ['Canaries.PDF', '工业机器人与就业.pdf', '根目录劳动时长.pdf'].sort();
    const junkLeak = files.some((f) => /DS_Store|^\._|MACOSX|\.txt|\.png|伪装/.test(f.name));
    const shaOk = [];
    const orig = { '工业机器人与就业.pdf': SAMPLE('N10'), 'Canaries.PDF': SAMPLE('W01'), '根目录劳动时长.pdf': SAMPLE('N28') };
    for (const f of files) shaOk.push((await servedSha(r.data.batch.id, f.id)) === sha(fs.readFileSync(orig[f.name])));
    Object.assign(extraMap, orig);
    const rejOk = rej.some((x) => x.includes('说明.txt') && isZh(x)) && rej.some((x) => x.includes('图片.png')) && rej.some((x) => x.includes('伪装成PDF.pdf'));
    log('AC-23', r.status === 200 && JSON.stringify(names) === JSON.stringify(expect) && !junkLeak && shaOk.every(Boolean) && rejOk,
      `混合 zip → ${r.status}；解出 ${names.join('、')}（应为 3 篇：子目录、大写 .PDF、未设标志的 UTF-8 名）；系统文件未混入=${!junkLeak}；解出内容与原文件 SHA-256 一致=${shaOk.join('/')}；可解析=${files.map((f) => f.parseable).join('/')}；提示：${rej.join('；')}`);
    // 追加第二个 zip（GBK 名、未设标志）到同一任务
    const r2 = await L.api('POST', `/api/batches/${r.data.batch.id}/files`, formNamed([[F('zip_gbk.zip')]]));
    const n2 = (r2.data.batch?.files || []).map((f) => f.name);
    const gbkOk = n2.includes('大语言模型对劳动力需求的影响.pdf') && n2.includes('工业机器人的应用如何影响劳动时长.pdf');
    log('AC-23', r2.status === 200 && gbkOk && n2.length === 5, `向同一任务追加 GBK 文件名 zip → ${r2.status}；清单共 ${n2.length} 篇；GBK 名正确解码=${gbkOk}（${n2.slice(3).join('、')}）`);
  }
  { // 损坏 zip ×3
    for (const n of ['zip_corrupt_truncated.zip', 'zip_corrupt_random.zip', 'zip_corrupt_crc.zip']) {
      const r = await L.api('POST', '/api/batches', formNamed([[F(n)]]));
      const msgs = (r.data.rejected || []).map((x) => `${x.name}：${x.error}`).concat(r.data.error ? [r.data.error] : []);
      const ok = r.status < 500 && msgs.length && msgs.every(isZh) && await alive();
      log('AC-23', ok, `损坏 ${n} → HTTP ${r.status}；入单 ${(r.data.batch?.files || []).map((f) => f.name).join('、') || '0 篇'}；提示：${msgs.join('；')}；服务仍存活=${await alive()}`);
    }
  }
  { // 路径穿越
    const r = await L.api('POST', '/api/batches', formNamed([[F('zip_traversal.zip')]]));
    const names = (r.data.batch?.files || []).map((f) => f.name);
    const rej = (r.data.rejected || []).map((x) => `${x.name}：${x.error}`);
    const fnd = (args) => { try { return execFileSync('/usr/bin/find', args, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim(); } catch (e) { return (e.stdout || '').toString().trim(); } };
    const found = [fnd([L.ROOT, '-name', 'evil_*']), fnd([path.dirname(L.ROOT), '-maxdepth', '1', '-name', 'evil_*']), fnd(['/tmp/', '-maxdepth', '1', '-name', 'evil_*'])].filter(Boolean).join(' ');
    log('AC-23', r.status === 200 && names.length === 1 && names[0] === '安全文献.pdf' && rej.length === 4 && !found,
      `路径穿越 zip → ${r.status}；入单：${names.join('、')}；拒绝 ${rej.length} 条：${rej.join('；')}；磁盘上搜索 evil_* 结果=${found || '无'}`);
  }
  { // 单个 PDF >30MB、解压总量 >500MB、zip 本身 >300MB
    const r1 = await L.api('POST', '/api/batches', formNamed([[F('zip_entry_31mb.zip')]]));
    const m1 = (r1.data.rejected || []).map((x) => `${x.name}：${x.error}`);
    const n1 = (r1.data.batch?.files || []).map((f) => f.name);
    log('AC-23', r1.status === 200 && n1.length === 1 && n1[0] === '正常.pdf' && m1.some((x) => x.includes('big31.pdf') && x.includes('30MB')),
      `zip 内单个 PDF 解压后 31MB → ${r1.status}；入单 ${n1.join('、')}；提示：${m1.join('；')}`);
    const r2 = await L.api('POST', '/api/batches', formNamed([[F('zip_total_522mb.zip')]]));
    const m2 = (r2.data.rejected || []).map((x) => `${x.name}：${x.error}`).concat(r2.data.error ? [r2.data.error] : []);
    log('AC-23', (r2.data.batch?.files || []).length === 0 && m2.some((x) => x.includes('500MB') && isZh(x)) && await alive(),
      `解压总量 522MB（18×29MB）→ ${r2.status}；入单 ${(r2.data.batch?.files || []).length} 篇；提示：${m2.join('；')}`);
    const big = Buffer.alloc(301 * 1024 * 1024); big.write('PK\x03\x04', 0, 'latin1');
    const fd = new FormData(); fd.append('files', new Blob([big]), 'too_big_301mb.zip');
    const r3 = await L.api('POST', '/api/batches', fd);
    log('AC-23', r3.status >= 400 && r3.status < 500 && isZh(r3.data.error || '') && /300MB/.test(r3.data.error || '') && await alive(),
      `zip 本身 301MB（内存生成，不落盘）→ HTTP ${r3.status}，提示：${r3.data.error}；服务仍存活=${await alive()}`);
  }
  // 58 篇大样例 zip
  let big58;
  {
    const t0 = Date.now();
    const r = await L.api('POST', '/api/batches', formNamed([[BIGZIP]]));
    const files = r.data.batch?.files || [];
    big58 = r.data.batch;
    const nameOk = files.filter((f) => bigNames.has(nfc(f.name))).length;
    let shaOk = 0;
    for (const f of files) if (bigNames.has(nfc(f.name)) && (await servedSha(big58.id, f.id)) === sha(fs.readFileSync(bigNames.get(nfc(f.name))))) shaOk++;
    const junk = files.filter((f) => f.name.startsWith('._'));
    const unp = files.filter((f) => !f.parseable).map((f) => f.name);
    for (const f of files) extraMap[f.name] = bigNames.get(nfc(f.name));
    log('AC-23', r.status === 200 && files.length === 58 && nameOk === 58 && shaOk === 58 && !junk.length,
      `ziliao/AI就业文献PDF.zip（155MB，120 个条目，UTF-8 名未设标志，含 __MACOSX/._*）→ ${r.status}，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s；解出 ${files.length} 篇；文件名与解压目录一致 ${nameOk}/58；内容 SHA-256 一致 ${shaOk}/58；._* 混入 ${junk.length}；无法解析 ${unp.length} 篇：${unp.join('、')}；rejected=${(r.data.rejected || []).length}`);
  }
  // ================= AC-24：60 篇上限 =================
  {
    const add2 = await L.api('POST', `/api/batches/${big58.id}/files`, formNamed([[SAMPLE('N28'), '追加_N28副本.pdf'], [F('scanned_noText.pdf')]]));
    extraMap['追加_N28副本.pdf'] = SAMPLE('N28');
    const n = add2.data.batch?.files.length;
    const add1 = await L.api('POST', `/api/batches/${big58.id}/files`, formNamed([[SAMPLE('N10'), '第61篇.pdf']]));
    log('AC-24', add2.status === 200 && n === 60 && add1.status === 400 && (add1.data.error || '').includes('本次最多 60 篇') && add1.data.batch.files.length === 60,
      `58 篇 zip 后追加 2 篇 → ${add2.status}，共 ${n} 篇；再追加 1 篇 → ${add1.status}「${add1.data.error}」，清单仍 ${add1.data.batch?.files.length} 篇`);
    const r3 = await L.api('POST', '/api/batches', formNamed([[BIGZIP], [SAMPLE('N10'), 'x1.pdf'], [SAMPLE('N28'), 'x2.pdf'], [SAMPLE('B2'), 'x3.pdf']]));
    log('AC-24', r3.status === 400 && (r3.data.error || '').includes('本次最多 60 篇') && (r3.data.batch?.files.length ?? 0) === 0,
      `一次上传 58 篇 zip + 3 个 PDF（61 篇）→ ${r3.status}「${r3.data.error}」，新任务入单 ${r3.data.batch?.files.length} 篇`);
    const many = Array.from({ length: 61 }, (_, i) => [SAMPLE('N28'), `p${i + 1}.pdf`]);
    const r4 = await L.api('POST', '/api/batches', formNamed(many));
    log('AC-24', r4.status === 400 && (r4.data.error || '').includes('本次最多 60 篇'), `一次上传 61 个 PDF → ${r4.status}「${r4.data.error}」`);
  }
  // ================= AC-24：分批处理（60 篇，含 9 篇无法解析） =================
  const resolve = L.pathResolver(extraMap);
  let main;
  {
    const bid = big58.id;
    const pre = (await L.api('GET', `/api/batches/${bid}`)).data;
    const parseable = pre.files.filter((f) => f.parseable);
    const expChunks = Math.ceil(parseable.length / 10);
    const st = await L.api('POST', `/api/batches/${bid}/start`);
    const seenIdx = new Set(); const seenStatus = new Set(); let violations = []; let maxConc = 0; let lastP = -1; let pMono = true; let polls = 0;
    main = await L.waitDone(bid, (b) => {
      polls++;
      if (b.stage === 'running' && b.chunk?.index) seenIdx.add(b.chunk.index);
      b.files.forEach((f) => seenStatus.add(f.statusText));
      const ext = b.files.filter((f) => f.status === 'extracting');
      maxConc = Math.max(maxConc, ext.length);
      if (b.stage === 'running') {
        b.files.forEach((f) => {
          if (f.chunk > b.chunk.index && ['extracting', 'done'].includes(f.status)) violations.push(`${f.id} 属第 ${f.chunk} 批，在第 ${b.chunk.index} 批时状态 ${f.status}`);
          if (f.chunk && f.chunk < b.chunk.index && ['queued', 'extracting'].includes(f.status)) violations.push(`${f.id} 属第 ${f.chunk} 批，在第 ${b.chunk.index} 批时仍 ${f.status}`);
        });
      }
      if (b.progress < lastP) pMono = false; lastP = b.progress;
    }, 10 * 60 * 1000, 30);
    const chunkSizes = {}; main.files.filter((f) => f.parseable).forEach((f) => { chunkSizes[f.chunk] = (chunkSizes[f.chunk] || 0) + 1; });
    const sizesOk = Object.values(chunkSizes).every((v) => v <= 10) && Object.keys(chunkSizes).length === expChunks;
    log('AC-24', st.status === 200 && main.chunk.total === expChunks && [...Array(expChunks)].every((_, i) => seenIdx.has(i + 1)) && sizesOk && !violations.length,
      `60 篇（可解析 ${parseable.length}）开始 → ${st.status}；chunk.total=${main.chunk.total}（应 ${expChunks}）；轮询 ${polls} 次观察到第 ${[...seenIdx].sort((a, b) => a - b).join('、')} 批；每批篇数 ${JSON.stringify(chunkSizes)}；批次顺序违例 ${violations.length} 条${violations.length ? '：' + violations.slice(0, 3).join('；') : ''}；同时抽取最多 ${maxConc} 篇`);
    const appJs = fs.readFileSync(path.join(L.MVP, 'public/js/app.js'), 'utf8');
    log('AC-24', /第 \$\{ck\.index\}\/\$\{ck\.total\} 批/.test(appJs) && /（第 \$\{f\.chunk\} 批）/.test(appJs),
      `进度页文案（静态检查 public/js/app.js）：整体「正在逐篇抽取证据（第 k/n 批）……」、逐篇「（第 k 批）」；接口 view 提供 chunk.index/total 与每篇 chunk`);
    // AC-05 / AC-06 / AC-07（多批下）
    const unp = main.files.filter((f) => !f.parseable);
    log('AC-24/AC-05', unp.length && unp.every((f) => f.status === 'unparseable' && f.chunk === 0) && main.files.filter((f) => f.parseable).every((f) => ['done', 'failed'].includes(f.status)),
      `${unp.length} 篇无法解析，均保持「${unp[0]?.statusText}」且不分配批次；其余可解析文献全部处理结束`);
    log('AC-24/AC-06', ['排队', '抽取中', '完成'].every((s) => seenStatus.has(s)) && pMono && main.progress === 100,
      `轮询中出现的状态：${[...seenStatus].join('、')}；进度单调=${pMono}，完成时 ${main.progress}%`);
    const failed = main.files.filter((f) => f.status === 'failed');
    const before = main.results.evidence.length;
    let retryMsg = '无失败篇';
    if (failed.length) {
      const fr = failed[0];
      const rr = await L.api('POST', `/api/batches/${bid}/files/${fr.id}/retry`);
      await L.sleep(200);
      main = await L.waitDone(bid, null, 60000, 50);
      const after = main.files.find((f) => f.id === fr.id);
      retryMsg = `失败篇 ${fr.name}（第 ${fr.chunk} 批）原因「${fr.error}」，其它 ${main.files.filter((f) => f.status === 'done').length - 1} 篇完成；单独重试 → ${rr.status}，之后状态「${after.statusText}」，证据 ${before} → ${main.results.evidence.length} 条，并重新综合`;
      log('AC-24/AC-07', failed.length === 1 && rr.status === 200 && after.status === 'done' && main.results.evidence.some((e) => e.docId === fr.id), retryMsg);
    } else log('AC-24/AC-07', false, 'MOCK_FAIL_DOC=N06 未命中任何文献');
    // 合并为一次综合、一份结果
    const done = main.files.filter((f) => f.status === 'done');
    const evDocs = new Set(main.results.evidence.map((e) => e.docId));
    const chunksInEv = new Set(main.results.evidence.map((e) => main.files.find((f) => f.id === e.docId).chunk));
    const ids = main.results.evidence.map((e) => e.id); const uniq = new Set(ids).size === ids.length;
    const themeDocs = new Set(main.results.themes.flatMap((t) => t.doc_ids));
    log('AC-24', main.results.docCount === done.length && done.every((f) => evDocs.has(f.id) || !f.verified) && chunksInEv.size === expChunks && uniq && themeDocs.size === done.length,
      `一份结果：docCount=${main.results.docCount}（完成 ${done.length} 篇）；证据 ${ids.length} 条覆盖 ${evDocs.size} 篇、来自第 ${[...chunksInEv].sort((a, b) => a - b).join('/')} 批；证据编号唯一=${uniq}；主题覆盖文献 ${themeDocs.size} 篇；缺口 ${main.results.gaps.length}、选题 ${main.results.topics.length}`);
    fs.writeFileSync(path.join(L.OUT, 'v02_mock_batch60.json'), JSON.stringify(main, null, 1));
    // AC-08 / AC-13
    const FIELDS5 = ['research_question', 'data_sample', 'method', 'findings', 'limitations'];
    const cardOk = done.every((f) => FIELDS5.every((k) => Array.isArray(f.card.fields[k])) && Object.values(f.card.fields).flat().every((it) => it.quote && Number.isInteger(it.page)));
    log('AC-24/AC-08', cardOk, `完成的 ${done.length} 篇均有证据卡片 5 个必需字段，每条带原句和页码`);
    const en = done.filter((f) => f.lang === 'en');
    const enOk = en.length && en.every((f) => Object.values(f.card.fields).flat().every((it) => it.quote_zh));
    log('AC-24/AC-13', !!enOk && done.some((f) => f.lang === 'zh'), `中英混合：中文 ${done.filter((f) => f.lang === 'zh').length} 篇、英文 ${en.length} 篇（${en.map((f) => f.name.slice(0, 12)).join('、')}），英文证据均附中文释义字段（mock 占位文字）`);
  }
  // ================= 回归 AC-09 / AC-10 =================
  {
    const issues = L.checkGapsTopics(main);
    const allTitles = JSON.stringify(main.results);
    log('AC-09', !issues.length && main.results.gaps.length > 0 && !allTitles.includes('不合格'),
      `多批结果：缺口 ${main.results.gaps.length} 条，类型 ${[...new Set(main.results.gaps.map((g) => g.type))].join('/')}；每条证据来自 ≥2 篇且编号存在；mock 混入的「单篇证据」「不存在证据」两条不合格缺口已被过滤=${!allTitles.includes('不合格')}；问题：${issues.join('；') || '无'}`);
    log('AC-10', !issues.length && main.results.topics.length >= 3 && main.results.topics.length <= 5,
      `选题 ${main.results.topics.length} 个，五个字段齐全、均关联有效缺口；只关联不合格缺口的选题已过滤`);
    // 单篇：不出选题、notice=single_doc
    const r = await L.api('POST', '/api/batches', formNamed([[F('zip_gbk.zip')]]));
    const one = r.data.batch.files[0];
    const s1 = await L.api('POST', '/api/batches', formNamed([[SAMPLE('N28'), '单篇.pdf']]));
    await L.api('POST', `/api/batches/${s1.data.batch.id}/start`);
    const b1 = await L.waitDone(s1.data.batch.id, null, 60000, 50);
    const appJs = fs.readFileSync(path.join(L.MVP, 'public/js/app.js'), 'utf8');
    log('AC-10', b1.results.notice === 'single_doc' && !b1.results.gaps.length && !b1.results.topics.length && appJs.includes('至少需要 2 篇文献，才能找出有跨篇证据的缺口') && appJs.includes('未找到证据充分的缺口'),
      `单篇任务：notice=${b1.results.notice}，缺口 ${b1.results.gaps.length}、选题 ${b1.results.topics.length}；页面两句提示文案存在（GBK zip 首篇 ${one.name} 仅用于确认上传，未开始）`);
  }
  // ================= 回归 AC-11 / AC-16 =================
  const exportsTxt = {};
  {
    const shown = L.shownQuotes(main);
    const c = await L.checkQuotes(shown, resolve);
    const fakeLeak = JSON.stringify(main).includes(FAKE);
    const dropped = main.files.reduce((s, f) => s + (f.dropped || 0), 0);
    log('AC-11', c.bad.length === 0 && !fakeLeak && c.total > 0,
      `多批结果接口展示原句 ${c.total} 条（证据表 + results.evidence），独立解析逐字（规范化后）找到且页码一致 ${c.ok} 条；不符 ${c.bad.length}${c.bad.length ? '：' + JSON.stringify(c.bad.slice(0, 2)) : ''}；mock 假原句出现在结果中=${fakeLeak}；被服务端丢弃的原句 ${dropped} 条`);
    for (const fmt of ['md', 'docx']) {
      const r = await L.api('GET', `/api/batches/${main.id}/export?format=${fmt}`);
      const file = path.join(L.OUT, `v02_mock_export60.${fmt}`);
      fs.writeFileSync(file, fmt === 'md' ? r.data.toString('utf8') : r.data);
      const text = fmt === 'md' ? r.data.toString('utf8') : L.docxText(file);
      exportsTxt[fmt] = text;
      const qs = L.exportQuotes(text).map((q) => ({ doc: q.doc, quote: q.quote, page: q.page }));
      const cq = await L.checkQuotes(qs, resolve);
      log('AC-11', cq.bad.length === 0 && !text.includes(FAKE) && qs.length > 0,
        `${fmt} 导出原句 ${qs.length} 条，独立核对通过 ${cq.ok}，不符 ${cq.bad.length}${cq.bad.length ? '：' + JSON.stringify(cq.bad.slice(0, 2)) : ''}；含假原句=${text.includes(FAKE)}`);
    }
    const done = main.files.filter((f) => f.status === 'done');
    for (const fmt of ['md', 'docx']) {
      const t = exportsTxt[fmt];
      const qs = L.exportQuotes(t);
      const evLines = t.split('\n').filter((l) => l.includes('「') && l.includes('」——《'));
      const allHave = evLines.every((l) => /「.+」——《[^》]+》第 \d+ 页/.test(l));
      const expected = main.results.gaps.reduce((s, g) => s + g.evidence_ids.length, 0) + done.reduce((s, f) => s + Object.values(f.card.fields).flat().length, 0);
      const docsIn = new Set(qs.map((q) => q.doc));
      const secs = ['候选选题', '研究缺口', '逐篇证据表'].every((s) => t.includes(s));
      const withEv = done.filter((f) => f.verified > 0).length;
      const tableSec = t.slice(t.indexOf('逐篇证据表'));
      const headed = done.filter((f) => tableSec.includes(f.name)).length;
      log('AC-16', secs && allHave && qs.length === expected && docsIn.size === withEv && headed === done.length && main.results.topics.every((tp) => t.includes(tp.title)) && main.results.gaps.every((g) => t.includes(g.title)),
        `${fmt}（多批 ${done.length} 篇合并为一份）：三部分齐全=${secs}；原句 ${qs.length} 条 / 应有 ${expected} 条；每行均有原句+《文献名》+第 N 页=${allHave}；证据表列出文献 ${headed}/${done.length} 篇，带原句的文献 ${docsIn.size} 篇（= 有通过校验原句的 ${withEv} 篇，另 ${done.length - withEv} 篇显示「（无可核实的原句）」）；全部缺口和选题标题在内`);
    }
  }
  // ================= 回归 AC-15 =================
  {
    const g = main.results.gaps; const t = main.results.topics;
    const gD = g[1]; const tD = t[0]; const tA = t[1]; const gA = g[0];
    const m = [];
    m.push(await L.api('POST', `/api/batches/${main.id}/marks`, { id: gD.id, mark: 'doubt' }));
    m.push(await L.api('POST', `/api/batches/${main.id}/marks`, { id: tD.id, mark: 'doubt' }));
    m.push(await L.api('POST', `/api/batches/${main.id}/marks`, { id: tA.id, mark: 'adopt' }));
    m.push(await L.api('POST', `/api/batches/${main.id}/marks`, { id: gA.id, mark: 'adopt' }));
    const md = (await L.api('GET', `/api/batches/${main.id}/export?format=md`)).data.toString('utf8');
    const dxBuf = (await L.api('GET', `/api/batches/${main.id}/export?format=docx`)).data;
    const dxFile = path.join(L.OUT, 'v02_mock_marked60.docx'); fs.writeFileSync(dxFile, dxBuf); fs.writeFileSync(path.join(L.OUT, 'v02_mock_marked60.md'), md);
    const dx = L.docxText(dxFile);
    const gHead = (x) => `${x.id}【`; // 缺口标题行以「G<n>【」开头
    const chk = (txt) => !txt.includes(`### 选题`) ? !txt.includes(tD.title) && !txt.includes(gHead(gD) + '') : (!txt.includes(tD.title) && !txt.split('\n').some((l) => l.includes(gD.title) && l.includes(gHead(gD))));
    const okMd = !md.includes(tD.title) && !md.split('\n').some((l) => l.startsWith('### ' + gHead(gD))) && md.includes(tA.title) && md.includes(gA.title);
    const okDx = !dx.includes(tD.title) && !dx.split('\n').some((l) => l.startsWith(gHead(gD))) && dx.includes(tA.title) && dx.includes(gA.title);
    const view = (await L.api('GET', `/api/batches/${main.id}`)).data;
    log('AC-15', m.every((x) => x.status === 200) && okMd && okDx && view.marks[gD.id] === 'doubt' && view.marks[tA.id] === 'adopt',
      `多批结果：存疑 ${gD.id}、${tD.id}，采纳 ${gA.id}、${tA.id} → ${m.map((x) => x.status).join('/')}；md 中存疑项缺席且采纳项保留=${okMd}；docx=${okDx}；接口 marks=${JSON.stringify(view.marks)}`);
    void chk;
  }
  // 服务存活、无 500
  log('服务', await alive() && srv.child.exitCode == null, `全部用例后服务仍存活；服务日志末行：${srv.log().trim().split('\n').slice(-1)[0]}`);
} catch (e) {
  log('异常', false, e.stack);
} finally {
  await L.stopServer(srv);
  fs.writeFileSync(path.join(L.OUT, 'v02_mock_summary.json'), JSON.stringify(R, null, 1));
  console.log(`\n合计 PASS ${R.filter((x) => x.ok).length}，FAIL ${R.filter((x) => !x.ok).length}`);
}
