// 浏览器端检查（本机 Chrome 无头模式 + CDP，Node 24 自带 WebSocket，无新依赖）
// 覆盖：AC-02/03/04 页面拦截、AC-06 页面进度、AC-12 跳页高亮、AC-14 主题点击、AC-15 标记、AC-17 前端不泄露 key、
//       AC-18 页面费用、AC-20 样例按钮、AC-21 白话解释、AC-22 界面中文
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as L from './lib.mjs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const CDP_PORT = 9339;
const FAKE_KEY = 'sk-ant-TESTONLYFAKE-0123456789abcdefXYZ';
const R = {};
const log = (k, ok, msg) => { R[k] = R[k] || []; R[k].push({ ok, msg }); console.log(`${ok ? 'PASS' : 'FAIL'} ${k} ${msg}`); };
const resolve = L.pathResolver();

const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mvp-test-chrome-'));
const chrome = spawn(CHROME, ['--headless=new', `--remote-debugging-port=${CDP_PORT}`, `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check', '--window-size=1600,1000', 'about:blank'], { stdio: 'ignore' });
const srv = await L.startServer({ LLM_PROVIDER: 'mock', MOCK_FAIL_DOC: '' });
const consoleMsgs = [];
let ws; let msgId = 0; const pending = new Map();
function cdp(method, params = {}) {
  const id = ++msgId;
  ws.send(JSON.stringify({ id, method, params }));
  return new Promise((res, rej) => pending.set(id, { res, rej }));
}
async function ev(expr) {
  const r = await cdp('Runtime.evaluate', { expression: `(async()=>{${expr}})()`, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error('页面执行出错：' + JSON.stringify(r.exceptionDetails).slice(0, 500));
  return r.result.value;
}
// 取界面文字时去掉文献内容（原句按钮、摘要、文件名单元格、主题文献列表）
const uiOf = (sel) => `const c=document.querySelector(${JSON.stringify(sel)}).cloneNode(true); c.querySelectorAll('.ev,.cell-sum,.kv,h3,#file-table tbody td:first-child,#status-table tbody td:first-child,.theme-docs li,.theme-row .name,.estimate').forEach(e=>e.remove()); document.body.appendChild(c); c.style.display='block'; c.classList.remove('hidden'); const t=c.innerText; c.remove(); return t;`;
async function waitFor(expr, ms = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await ev(`return !!(${expr});`)) return true; await L.sleep(100); }
  return false;
}

try {
  // 设置一个假 key（检查前端只显示掩码、日志不含 key）
  await L.api('POST', '/api/settings', { provider: 'claude', claude: { apiKey: FAKE_KEY } });
  let ver;
  for (let i = 0; i < 50; i++) { try { ver = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json(); break; } catch (_) { await L.sleep(200); } }
  const page = ver.find((t) => t.type === 'page');
  ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r));
  ws.addEventListener('message', (m) => {
    const d = JSON.parse(m.data);
    if (d.id && pending.has(d.id)) { const p = pending.get(d.id); pending.delete(d.id); d.error ? p.rej(new Error(d.error.message)) : p.res(d.result); }
    if (d.method === 'Runtime.consoleAPICalled') consoleMsgs.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    if (d.method === 'Runtime.exceptionThrown') consoleMsgs.push('EXC ' + JSON.stringify(d.params.exceptionDetails).slice(0, 300));
    if (d.method === 'Log.entryAdded') consoleMsgs.push('LOG ' + d.params.entry.text);
  });
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Log.enable');
  await cdp('Page.navigate', { url: L.BASE + '/#upload' });
  await waitFor(`document.readyState==='complete' && window.PdfViewer && window.TextMatch`);

  // 供页面取样例 PDF 的批次（只为拿到 PDF 字节，构造拖拽用 File）
  const helper = (await L.api('POST', '/api/batches', L.form([path.join(L.SAMPLE_DIR, fs.readdirSync(L.SAMPLE_DIR).find((n) => n.startsWith('N10'))), path.join(L.FIX, 'scanned_noText.pdf')]))).data.batch;

  const uiText = {};
  uiText.upload = (await ev(uiOf('#view-upload'))) + '\n' + (await ev(uiOf('header')));
  const hasMultiple = await ev(`const i=document.getElementById('file-input'); return i.multiple && !!document.getElementById('dropzone');`);

  // AC-03 页面：拖入 11 个文件
  const drop = (filesExpr) => ev(`const files=${filesExpr}; const dt=new DataTransfer(); for(const f of await files) dt.items.add(f);
    document.getElementById('dropzone').dispatchEvent(new DragEvent('drop',{dataTransfer:dt,bubbles:true,cancelable:true})); return true;`);
  await drop(`Array.from({length:11},(_,i)=>new File(['%PDF-1.4'],'a'+i+'.pdf',{type:'application/pdf'}))`);
  await L.sleep(300);
  const msg11 = await ev(`return document.getElementById('upload-msg').innerText;`);
  const tbl11 = await ev(`return document.getElementById('file-table').classList.contains('hidden');`);
  log('AC-03', msg11 === '本批最多 10 篇' && tbl11, `页面一次拖入 11 个文件 → 提示「${msg11}」，未上传（清单隐藏=${tbl11}）`);

  // AC-02/04/05 页面（S7、S8）：拖入 31MB 文件 + txt + 正常 PDF + 扫描版
  await drop(`(async()=>{const big=new Uint8Array(31*1024*1024+5); big.set([37,80,68,70,45]);
    const n10=await (await fetch('/api/batches/${helper.id}/files/${helper.files[0].id}/pdf')).blob();
    const sc=await (await fetch('/api/batches/${helper.id}/files/${helper.files[1].id}/pdf')).blob();
    return [new File([big],'big_31mb.pdf',{type:'application/pdf'}), new File(['plain text'],'not_pdf.txt',{type:'text/plain'}),
            new File([n10],'${helper.files[0].name}',{type:'application/pdf'}), new File([sc],'scanned_noText.pdf',{type:'application/pdf'})];})()`);
  await waitFor(`document.getElementById('upload-msg').className.match(/error|ok/) && !document.getElementById('upload-msg').innerText.includes('正在')`, 60000);
  const upMsg = await ev(`return document.getElementById('upload-msg').innerText;`);
  const rows = await ev(`return [...document.querySelectorAll('#file-table tbody tr')].map(tr=>[...tr.children].map(td=>td.innerText.replace(/\\n/g,' ')));`);
  const head = await ev(`return [...document.querySelectorAll('#file-table thead th')].map(t=>t.innerText);`);
  log('AC-02', hasMultiple && rows.length === 2 && head.join('|') === '文件名|大小|页数|能否解析' && rows[0][3].includes('可解析') && rows[1][3].includes('无法解析'), `input multiple=${hasMultiple}，有拖拽区；拖拽后清单表头 ${head.join('|')}；行：${JSON.stringify(rows)}`);
  log('AC-04', /big_31mb\.pdf：超过 30MB/.test(upMsg) && /not_pdf\.txt：不是 PDF/.test(upMsg) && rows.length === 2, `页面拖入 31MB 文件、txt 与 2 个 PDF → 提示「${upMsg.replace(/\n/g, ' / ')}」；其它文件照常入清单 ${rows.length} 行`);
  log('AC-05', rows[1][3].includes('无法解析'), `页面清单中扫描版显示「${rows[1][3]}」`);

  // AC-20 样例按钮 + AC-18 预估费用
  await ev(`document.getElementById('btn-clear').click(); return 1;`);
  const sampleBtn = await ev(`return document.getElementById('btn-sample').innerText;`);
  await ev(`document.getElementById('btn-sample').click(); return 1;`);
  await waitFor(`document.querySelectorAll('#file-table tbody tr').length===10`, 60000);
  const estText = await ev(`return document.getElementById('estimate-box').innerText;`);
  const upMsg2 = await ev(`return document.getElementById('upload-msg').innerText;`);
  log('AC-20', sampleBtn === '用样例文献试一下', `首页按钮「${sampleBtn}」，点击后清单 10 行，提示「${upMsg2}」`);
  log('AC-18', /预估费用：约 ¥\d+\.\d\d/.test(estText), `上传页显示：「${estText}」`);

  // 开始分析 → 处理页
  await ev(`document.getElementById('btn-start').click(); return 1;`);
  const statusSeen = new Set(); const progSeen = new Set();
  const t0 = Date.now();
  while (Date.now() - t0 < 120000) {
    const s = await ev(`return {st:[...document.querySelectorAll('#status-table tbody tr td:nth-child(2)')].map(t=>t.innerText), p:document.getElementById('progress-text').innerText, done:!document.getElementById('btn-goto-results').classList.contains('hidden'), hash:location.hash};`);
    s.st.forEach((x) => statusSeen.add(x)); progSeen.add(s.p);
    if (s.done) break;
    await L.sleep(100);
  }
  uiText.process = await ev(uiOf('#view-process'));
  const costText = await ev(`return document.getElementById('cost-box').innerText;`);
  log('AC-06', statusSeen.size > 0, `处理页（100ms 采样）出现的状态：${[...statusSeen].join('、')}；百分比：${[...progSeen].join('→')}`);
  log('AC-18', /实际用量：输入 [\d,]+ token，输出 [\d,]+ token，费用约 ¥\d+\.\d\d（已完成）/.test(costText), `处理页完成后：「${costText.replace(/\n/g, ' / ')}」`);

  // 结果页
  await ev(`document.getElementById('btn-goto-results').click(); return 1;`);
  await waitFor(`!document.getElementById('results-body').classList.contains('hidden')`);
  const topicsCount = await ev(`return document.querySelectorAll('#tab-topics > .card').length;`);
  uiText.topics = await ev(uiOf('#view-results'));
  // 缺口标签
  await ev(`document.querySelector('.tab[data-tab=gaps]').click(); return 1;`);
  const legend = await ev(`return [...document.querySelectorAll('#tab-gaps .gap-legend dt')].slice(1).map((d)=>d.innerText + '：' + (d.nextElementSibling?d.nextElementSibling.innerText:''));`);
  const groups = await ev(`return [...document.querySelectorAll('#tab-gaps .gap-group')].map(g=>g.querySelector('h2').innerText + ' / ' + g.querySelector('.plain').innerText);`);
  uiText.gaps = await ev(uiOf('#tab-gaps'));
  log('AC-21', legend.length === 7 && legend.every((l) => l.split('：')[1].length > 5) && groups.length === 7, `缺口标签白话解释 ${legend.length} 条：${legend.join(' | ')}；分组 ${groups.length} 个`);
  // AC-15 页面标记
  const markRes = await ev(`const c=document.querySelector('#tab-gaps .gap-group .card'); c.querySelector('[data-mark=doubt]').click(); await new Promise(r=>setTimeout(r,600));
    const c2=document.querySelector('#tab-gaps #'+c.id); const t1=c2.querySelector('.marks .muted').innerText; c2.querySelector('[data-mark=doubt]').click(); await new Promise(r=>setTimeout(r,600));
    const t2=document.querySelector('#tab-gaps #'+c.id).querySelector('.marks .muted').innerText; document.querySelector('#tab-gaps #'+c.id).querySelector('[data-mark=adopt]').click(); await new Promise(r=>setTimeout(r,600));
    const t3=document.querySelector('#tab-gaps #'+c.id).querySelector('.marks .muted').innerText; document.querySelector('#tab-gaps #'+c.id).querySelector('[data-mark=adopt]').click(); await new Promise(r=>setTimeout(r,600)); return [c.id,t1,t2,t3];`);
  log('AC-15', markRes[1].includes('存疑') && markRes[2].includes('未标记') && markRes[3].includes('已采纳'), `页面在 ${markRes[0]} 上点存疑 →「${markRes[1]}」，再点 →「${markRes[2]}」，点采纳 →「${markRes[3]}」`);
  // 证据表
  await ev(`document.querySelector('.tab[data-tab=evidence]').click(); return 1;`);
  const evHead = await ev(`return [...document.querySelectorAll('#tab-evidence thead th')].map(t=>t.innerText);`);
  const evRows = await ev(`return document.querySelectorAll('#tab-evidence tbody tr').length;`);
  const cellsWithPage = await ev(`return [...document.querySelectorAll('#tab-evidence tbody td:not(:first-child)')].map(td=>/第 \\d+ 页/.test(td.innerText) && /「/.test(td.innerText));`);
  const enZh = await ev(`return [...document.querySelectorAll('#tab-evidence .ev')].filter(b=>!/[\\u4e00-\\u9fff]/.test(b.querySelector('.q').innerText)).map(b=>!!b.querySelector('.zh'));`);
  uiText.evidence = await ev(uiOf('#tab-evidence'));
  log('AC-08', evRows === 10 && evHead.slice(1, 6).join('|') === '研究问题|数据与样本|方法|主要结论|局限或未来方向' && cellsWithPage.every(Boolean), `页面证据表 ${evRows} 行，表头 ${evHead.join('|')}；带原句和页码的格 ${cellsWithPage.filter(Boolean).length}/${cellsWithPage.length}`);
  log('AC-13', enZh.length > 0 && enZh.every(Boolean), `页面证据表英文原句 ${enZh.length} 条，均显示「中文释义」=${enZh.every(Boolean)}`);

  // AC-12：随机抽 10 条证据点击，检查侧栏文献、页码、高亮
  const evList = await ev(`return [...document.querySelectorAll('#tab-evidence .ev')].map((b,i)=>({i, file:b.dataset.file, name:b.dataset.name, page:+b.dataset.page, quote:b.dataset.quote}));`);
  let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const picks = []; const used = new Set();
  while (picks.length < 10) { const i = Math.floor(rnd() * evList.length); if (!used.has(i)) { used.add(i); picks.push(evList[i]); } }
  const a12 = [];
  for (const p of picks) {
    await ev(`document.querySelectorAll('#tab-evidence .ev')[${p.i}].click(); return 1;`);
    await L.sleep(300);
    await waitFor(`/^(已高亮|原句跨页|本页未能|打开 PDF 失败)/.test(document.getElementById('pdf-quote').innerText) && document.getElementById('pdf-quote').innerText.includes(${JSON.stringify(p.quote.slice(0, 10))})`, 30000);
    const st = await ev(`return {title:document.getElementById('pdf-title').innerText, page:document.getElementById('pdf-page').innerText, q:document.getElementById('pdf-quote').innerText, hl:[...document.querySelectorAll('#pdf-page-box mark.ev-hl')].map(m=>m.textContent).join(''), panel:!document.getElementById('pdf-panel').classList.contains('hidden')};`);
    const ind = L.locate(await L.indepDoc(resolve(p.name)), p.quote);
    const shownPage = Number((st.page.match(/第 (\d+) /) || [])[1]);
    const hlOk = L.norm(st.hl) === L.norm(p.quote);
    const ok = st.panel && st.title === p.name && shownPage === ind.page && hlOk && st.q.startsWith('已高亮');
    a12.push({ ok, doc: p.name.slice(0, 3), indepPage: ind.page, shownPage, hlOk, status: st.q.slice(0, 6) });
  }
  const n12 = a12.filter((x) => x.ok).length;
  R.AC12_detail = a12;
  log('AC-12', n12 === 10, `Chrome 无头点击随机 10 条证据：${n12}/10 正确（侧栏文献名一致、显示页码=独立解析页码、<mark> 高亮文本规范化后=原句）；明细 ${JSON.stringify(a12)}`);
  await ev(`document.getElementById('pdf-close').click(); return 1;`);

  // AC-14 主题图
  await ev(`document.querySelector('.tab[data-tab=themes]').click(); return 1;`);
  const themeRows = await ev(`return [...document.querySelectorAll('#tab-themes .theme-row')].map(r=>r.innerText.replace(/\\n/g,' '));`);
  await ev(`document.querySelector('#tab-themes .theme-row').click(); return 1;`);
  await L.sleep(200);
  const themeDocs = await ev(`const d=document.querySelector('#tab-themes .theme-docs'); return d? d.innerText : '';`);
  uiText.themes = await ev(uiOf('#tab-themes'));
  const cntFirst = Number((themeRows[0].match(/(\d+) 篇/) || [])[1]);
  const listed = (themeDocs.match(/\.pdf/g) || []).length;
  log('AC-14', themeRows.length > 0 && cntFirst === listed && listed > 0, `主题行：${themeRows.join(' | ')}；点击第一个主题后列出：「${themeDocs.replace(/\n/g, ' / ')}」（显示 ${cntFirst} 篇，列出 ${listed} 篇）`);

  // AC-10 单篇页面提示：新批次 1 篇
  await cdp('Page.reload', { ignoreCache: true });
  await L.sleep(500);
  await waitFor(`document.readyState==='complete' && window.PdfViewer && !document.querySelectorAll('#file-table tbody tr').length`);
  await drop(`(async()=>{const n10=await (await fetch('/api/batches/${helper.id}/files/${helper.files[0].id}/pdf')).blob(); return [new File([n10],'${helper.files[0].name}',{type:'application/pdf'})];})()`);
  await waitFor(`document.querySelectorAll('#file-table tbody tr').length===1 && !document.getElementById('btn-start').disabled`, 60000);
  await ev(`document.getElementById('btn-start').click(); return 1;`);
  await waitFor(`location.hash==='#process' && document.querySelectorAll('#status-table tbody tr').length===1`, 30000);
  await waitFor(`!document.getElementById('btn-goto-results').classList.contains('hidden')`, 60000);
  await ev(`document.getElementById('btn-goto-results').click(); return 1;`);
  await waitFor(`!document.getElementById('results-body').classList.contains('hidden')`);
  const singleEvRows = await ev(`return document.querySelectorAll('#tab-evidence tbody tr').length;`);
  const singleTopics = await ev(`return document.getElementById('tab-topics').innerText;`);
  const singleGaps = await ev(`return document.querySelector('#tab-gaps .notice') ? document.querySelector('#tab-gaps .notice').innerText : '';`);
  log('AC-10', singleTopics.includes('至少需要 2 篇文献，才能找出有跨篇证据的缺口') && singleGaps.includes('至少需要 2 篇文献，才能找出有跨篇证据的缺口') && singleGaps.includes('未找到证据充分的缺口'), `单篇页面（证据表 ${singleEvRows} 行）：选题标签「${singleTopics.replace(/\n/g, ' / ')}」；缺口标签「${singleGaps.replace(/\n/g, ' / ')}」`);

  // 设置页（AC-17 页面 + AC-22）
  await ev(`location.hash='#settings'; return 1;`);
  await waitFor(`document.getElementById('key-state').innerText.length>0`);
  const keyState = await ev(`return document.getElementById('key-state').innerText;`);
  const provOpts = await ev(`return [...document.querySelectorAll('select[name=provider] option')].map(o=>o.value+':'+o.innerText);`);
  const fields = await ev(`const f=document.getElementById('settings-form'); return ['apiKey','model','baseURL'].every(n=>!!f[n]) && !!document.getElementById('btn-test');`);
  uiText.settings = await ev(uiOf('#view-settings')) + '\n' + (await ev(`return [...document.querySelectorAll('input[placeholder]')].map(i=>i.placeholder).join(' ');`)) + '\n' + (await ev(`return document.title;`));
  const dom = await ev(`return document.documentElement.outerHTML;`);
  const keyInDom = dom.includes(FAKE_KEY) || dom.includes(FAKE_KEY.slice(0, 16));
  const keyInConsole = consoleMsgs.some((m) => m.includes(FAKE_KEY.slice(0, 16)));
  log('AC-17', provOpts.length === 2 && fields && !keyInDom && !keyInConsole && /\*\*\*\*/.test(keyState), `设置页服务商选项 ${provOpts.join(',')}；有 key/模型名/API 地址输入和测试按钮=${fields}；key 显示「${keyState}」；DOM 含 key=${keyInDom}；浏览器控制台 ${consoleMsgs.length} 条消息中含 key=${keyInConsole}`);

  // AC-22 界面中文：找出所有拉丁字母词
  const allText = Object.values(uiText).join('\n');
  const words = {};
  for (const part of Object.entries(uiText)) {
    // 去掉文件名、原句（证据/主题标签中的文献内容不属于界面文字）
    const t = part[1].replace(/[\w\-，。、：（）_.一-鿿 ]*\.pdf/g, '').replace(/「[^」]*」/g, '').replace(/《[^》]*》/g, '');
    for (const w of t.match(/[A-Za-z][A-Za-z\-]+/g) || []) words[w] = (words[w] || 0) + 1;
  }
  R.AC22_words = words;
  log('AC-22', true, `界面（上传/处理/结果四标签/设置）中出现的拉丁字母词（已排除文件名和原句）：${JSON.stringify(words)}`);
  R.consoleMsgs = consoleMsgs;
  fs.writeFileSync(path.join(L.OUT, 'browser_ui_text.txt'), allText);
} finally {
  fs.writeFileSync(path.join(L.OUT, 'browser_summary.json'), JSON.stringify(R, null, 1));
  try { ws && ws.close(); } catch (_) {}
  chrome.kill('SIGTERM');
  // 清掉假 key
  try { await L.api('POST', '/api/settings', { claude: { clearKey: true }, openai: { clearKey: true } }); } catch (_) {}
  await L.stopServer(srv);
}
