// mock 模式接口测试（AC-02~11、13、15~18、20 的接口部分）。用法：node tests/mvp/run_mock.mjs
import fs from 'node:fs';
import path from 'node:path';
import * as L from './lib.mjs';

const R = {}; // 结果汇总
const log = (k, ok, msg) => { R[k] = R[k] || []; R[k].push({ ok, msg }); console.log(`${ok ? 'PASS' : 'FAIL'} ${k} ${msg}`); };
const FAKE = '本研究通过对全国三千家建筑企业的问卷调查证明'; // mock 混入的假原句片段（取自 README 所述机制的测试数据）
const S = (n) => path.join(L.SAMPLE_DIR, n);
const SAMPLES = fs.readdirSync(L.SAMPLE_DIR).filter((n) => n.endsWith('.pdf')).sort();
const N06 = SAMPLES.find((n) => n.startsWith('N06'));
const N10 = SAMPLES.find((n) => n.startsWith('N10'));
const W01 = SAMPLES.find((n) => n.startsWith('W01'));
const resolve = L.pathResolver();

const srv = await L.startServer({ LLM_PROVIDER: 'mock', MOCK_FAIL_DOC: 'N06' });
try {
  // ---------- AC-01 ----------
  {
    const r = await fetch(L.BASE + '/'); const html = await r.text();
    log('AC-01', r.status === 200 && /lang="zh-CN"/.test(html) && html.includes('上传文献'), `GET / → ${r.status}，含「上传文献」=${html.includes('上传文献')}，日志：${srv.log().trim()}`);
  }
  // ---------- AC-02 多文件上传 + 清单 ----------
  {
    const r = await L.api('POST', '/api/batches', L.form([S(N10), S(W01), path.join(L.FIX, 'scanned_noText.pdf')]));
    const fs_ = r.data.batch?.files || [];
    const ok = r.status === 200 && fs_.length === 3 && fs_.every((f) => f.name && f.size > 0 && typeof f.parseable === 'boolean') && fs_[0].name === N10;
    log('AC-02', ok, `一次请求 3 个文件 → ${r.status}；清单：${fs_.map((f) => `${f.name}|${f.size}B|${f.numPages}页|${f.parseable ? '可解析' : '无法解析'}`).join('；')}`);
    const r2 = await L.api('POST', `/api/batches/${r.data.batch.id}/files`, L.form([S(N06)]));
    log('AC-02', r2.status === 200 && r2.data.batch.files.length === 4, `向同批追加 1 篇 → ${r2.status}，共 ${r2.data.batch?.files.length} 篇`);
  }
  // ---------- AC-03 超过 10 篇 ----------
  {
    const eleven = SAMPLES.map(S).concat([S(N06)]);
    const r = await L.api('POST', '/api/batches', L.form(eleven));
    log('AC-03', r.status === 400 && r.data.error === '本批最多 10 篇', `一次上传 11 篇 → ${r.status} ${JSON.stringify(r.data.error)}`);
    const s = await L.api('POST', '/api/batches/sample');
    const r2 = await L.api('POST', `/api/batches/${s.data.batch.id}/files`, L.form([S(N06)]));
    log('AC-03', r2.status === 400 && r2.data.error === '本批最多 10 篇' && r2.data.batch.files.length === 10, `已有 10 篇再追加 1 篇 → ${r2.status} ${JSON.stringify(r2.data.error)}，批内仍 ${r2.data.batch?.files.length} 篇`);
  }
  // ---------- AC-04 大文件 / 非 PDF ----------
  {
    const r = await L.api('POST', '/api/batches', L.form([path.join(L.FIX, 'big_31mb.pdf')]));
    log('AC-04', r.status === 413 && /30MB/.test(r.data.error), `big_31mb.pdf(32.5MB) → ${r.status} ${JSON.stringify(r.data.error)}`);
    const r2 = await L.api('POST', '/api/batches', L.form([path.join(L.FIX, 'not_pdf.txt')]));
    const rj2 = r2.data.rejected || [];
    log('AC-04', rj2.length === 1 && /不是 PDF/.test(rj2[0].error) && r2.data.batch.files.length === 0, `not_pdf.txt → ${r2.status} rejected=${JSON.stringify(rj2)}，入批 ${r2.data.batch?.files.length} 篇`);
    const r3 = await L.api('POST', '/api/batches', L.form([path.join(L.FIX, 'fake_pdf.pdf'), S(N10)]));
    const rj3 = r3.data.rejected || [];
    log('AC-04', rj3.length === 1 && rj3[0].name === 'fake_pdf.pdf' && r3.data.batch.files.length === 1, `fake_pdf.pdf(内容非 PDF)+N10 → rejected=${JSON.stringify(rj3)}，入批 ${r3.data.batch?.files.map((f) => f.name)}`);
    // S7：同一请求里大文件 + 正常文件（接口层面）
    const r4 = await L.api('POST', '/api/batches', L.form([S(N10), path.join(L.FIX, 'big_31mb.pdf')]));
    R.S7_api = `同一请求 N10 + big_31mb.pdf → ${r4.status} ${JSON.stringify(r4.data.error)}`;
    console.log('INFO S7 ' + R.S7_api);
  }
  // ---------- AC-05 扫描版 + AC-06 进度 + AC-07 失败重试 ----------
  {
    const up = await L.api('POST', '/api/batches', L.form([S(N06), S(N10), S(W01), path.join(L.FIX, 'scanned_noText.pdf')]));
    const b0 = up.data.batch;
    const sc = b0.files.find((f) => f.name === 'scanned_noText.pdf');
    log('AC-05', !sc.parseable && sc.statusText.includes('无法解析'), `扫描版上传后：parseable=${sc.parseable}，状态「${sc.statusText}」，原因「${sc.error}」`);
    const st = await L.api('POST', `/api/batches/${b0.id}/start`);
    R.AC06_startResp = st.data.files.map((f) => f.statusText);
    log('AC-06', st.data.files.some((f) => f.statusText === '解析中'), `「开始分析」接口返回时各篇状态：${R.AC06_startResp.join('、')}`);
    const seen = {}; const progs = [];
    const done = await L.waitDone(b0.id, (b) => { progs.push(b.progress); for (const f of b.files) { seen[f.name] = seen[f.name] || new Set(); seen[f.name].add(f.statusText); } }, 120000, 20);
    const sc2 = done.files.find((f) => f.name === 'scanned_noText.pdf');
    const others = done.files.filter((f) => f.name !== 'scanned_noText.pdf' && f.name !== N06);
    log('AC-05', sc2.status === 'unparseable' && others.every((f) => f.status === 'done') && !done.results.evidence.some((e) => e.docName === 'scanned_noText.pdf'), `完成后：扫描版状态「${sc2.statusText}」未进入证据；其它（除注入失败的 N06）：${others.map((f) => f.statusText).join('、')}`);
    const allSeen = new Set(Object.values(seen).flatMap((s) => [...s]));
    const need = ['排队', '解析中', '抽取中', '完成', '失败'];
    const prog = [...new Set(progs)];
    R.AC06 = { seen: Object.fromEntries(Object.entries(seen).map(([k, v]) => [k.slice(0, 12), [...v]])), progress: prog };
    log('AC-06', need.every((s) => allSeen.has(s)) && prog.includes(100) && prog.some((p) => p > 0 && p < 100), `20ms 轮询观察到的状态：${[...allSeen].join('、')}；缺少：${need.filter((s) => !allSeen.has(s)).join('、') || '无'}；百分比序列：${prog.join('→')}`);
    // AC-07
    const f06 = done.files.find((f) => f.name === N06);
    log('AC-07', f06.status === 'failed' && f06.error.length > 0 && others.every((f) => f.status === 'done') && done.stage === 'done', `N06 注入失败：状态「${f06.statusText}」，原因「${f06.error}」；其它 ${others.length} 篇均完成，批次 stage=${done.stage}`);
    const evBefore = done.results.evidence.length;
    const rt = await L.api('POST', `/api/batches/${b0.id}/files/${f06.id}/retry`);
    const done2 = await L.waitDone(b0.id, null, 60000, 100);
    const f06b = done2.files.find((f) => f.name === N06);
    const n06ev = done2.results.evidence.filter((e) => e.docName === N06).length;
    log('AC-07', rt.status === 200 && f06b.status === 'done' && n06ev > 0, `重试 → ${rt.status}；N06 状态「${f06b.statusText}」，证据数 ${evBefore}→${done2.results.evidence.length}（N06 ${n06ev} 条），其它篇状态不变：${done2.files.filter((f) => f.name !== N06).map((f) => f.status).join(',')}`);
    const rt2 = await L.api('POST', `/api/batches/${b0.id}/files/${others[0].id}/retry`);
    console.log(`INFO AC-07 对已完成篇调用重试 → ${rt2.status} ${rt2.data.error === undefined ? '（无错误信息，按 200 返回）' : JSON.stringify(rt2.data.error)}；该篇状态 ${rt2.data.files?.find((f) => f.id === others[0].id)?.status}`); R.AC07_retryDone = rt2.status;
    fs.writeFileSync(path.join(L.OUT, 'mock_batch_scanned.json'), JSON.stringify(done2, null, 1));
  }
  // ---------- 样例 10 篇主线（AC-08~11、13~18、20）----------
  let main;
  {
    const s = await L.api('POST', '/api/batches/sample');
    log('AC-20', s.status === 200 && s.data.batch.files.length === 10 && s.data.batch.files.every((f) => SAMPLES.includes(f.name)), `POST /api/batches/sample → ${s.status}，载入 ${s.data.batch.files.length} 篇：${s.data.batch.files.map((f) => f.name.slice(0, 3)).join(',')}`);
    const est = s.data.batch.estimate;
    log('AC-18', est && est.cost > 0 && est.input > 0 && est.output > 0, `开始前预估：${JSON.stringify(est)}`);
    await L.api('POST', `/api/batches/${s.data.batch.id}/start`);
    const seen10 = new Set(); const prog10 = new Set();
    main = await L.waitDone(s.data.batch.id, (b) => { prog10.add(b.progress); b.files.forEach((f) => seen10.add(f.statusText)); }, 120000, 20);
    { const need = ['排队', '解析中', '抽取中', '完成', '失败']; const all = new Set([...seen10, ...Object.values(R.AC06.seen).flat()]);
      log('AC-06', need.every((x) => all.has(x)), `样例 10 篇（并发 4）20ms 轮询观察到：${[...seen10].join('、')}；百分比：${[...prog10].join('→')}；两批合计仍缺少：${need.filter((x) => !all.has(x)).join('、') || '无'}`); }
    // 有 MOCK_FAIL_DOC=N06，主线中 N06 失败 → 重试使 10 篇齐全
    const f06 = main.files.find((f) => f.name === N06);
    if (f06.status === 'failed') { await L.api('POST', `/api/batches/${main.id}/files/${f06.id}/retry`); main = await L.waitDone(main.id, null, 60000, 200); }
    log('AC-18', main.usage.input > 0 && main.usage.output > 0 && main.usage.cost > 0, `完成后实际用量：${JSON.stringify(main.usage)}`);
    fs.writeFileSync(path.join(L.OUT, 'mock_batch_sample.json'), JSON.stringify(main, null, 1));
  }
  // AC-08
  {
    const need = ['research_question', 'data_sample', 'method', 'findings', 'limitations'];
    const probs = [];
    for (const f of main.files) {
      if (f.status !== 'done') { probs.push(`${f.name} 未完成`); continue; }
      for (const k of need) {
        const it = f.card.fields[k] || [];
        if (!it.length) probs.push(`${f.name.slice(0, 3)}.${k} 空`);
        for (const x of it) if (!x.quote || !(x.page >= 1)) probs.push(`${f.name.slice(0, 3)}.${k} 缺原句或页码`);
      }
    }
    log('AC-08', probs.length === 0, `10 篇 × 5 个必需字段（另有 context）：问题 ${probs.length} 处 ${probs.slice(0, 5).join('；')}`);
  }
  // AC-09 / AC-10
  {
    const issues = L.checkGapsTopics(main);
    const r = main.results;
    const bad = r.gaps.filter((g) => /不合格/.test(g.title)).length + r.topics.filter((t) => /不合格/.test(t.title)).length;
    log('AC-09', issues.filter((x) => !/选题/.test(x)).length === 0 && r.gaps.length > 0 && bad === 0, `有效缺口 ${r.gaps.length} 条，类型：${[...new Set(r.gaps.map((g) => g.type))].join(',')}；每条证据文献数：${r.gaps.map((g) => new Set(g.evidence_ids.map((id) => r.evidence.find((e) => e.id === id).docId)).size).join(',')}；mock 注入的「单篇证据 / 不存在证据」缺口残留 ${bad} 条`);
    log('AC-10', issues.length === 0 && r.topics.length >= 3 && r.topics.length <= 5, `选题 ${r.topics.length} 个，字段齐全、关联缺口有效；问题：${issues.join('；') || '无'}`);
  }
  // AC-10 单篇 / S1
  {
    const up = await L.api('POST', '/api/batches', L.form([S(N10)]));
    await L.api('POST', `/api/batches/${up.data.batch.id}/start`);
    const d = await L.waitDone(up.data.batch.id, null, 60000, 200);
    const r = d.results;
    log('AC-10', r.gaps.length === 0 && r.topics.length === 0 && r.notice === 'single_doc' && d.files[0].card, `单篇 N10：缺口 ${r.gaps.length}，选题 ${r.topics.length}，notice=${r.notice}，证据表仍有 ${Object.values(d.files[0].card.fields).flat().length} 条原句`);
    fs.writeFileSync(path.join(L.OUT, 'mock_batch_single.json'), JSON.stringify(d, null, 1));
    R.singleId = d.id;
    // 2 篇但其中 1 篇失败（有效文献 1 篇）
    const up2 = await L.api('POST', '/api/batches', L.form([S(N06), S(N10)]));
    await L.api('POST', `/api/batches/${up2.data.batch.id}/start`);
    const d2 = await L.waitDone(up2.data.batch.id, null, 60000, 200);
    log('AC-10', d2.results.gaps.length === 0 && d2.results.topics.length === 0 && d2.results.notice === 'single_doc', `N06(注入失败)+N10：有效 1 篇 → 缺口 ${d2.results.gaps.length}，选题 ${d2.results.topics.length}，notice=${d2.results.notice}`);
  }
  // AC-10 / S2 / S5：证据不足时的服务端过滤（直接调用被测模块 filterSynth，构造模型输出）
  {
    const { createRequire } = await import('node:module');
    const req = createRequire(path.join(L.MVP, 'server.js'));
    const pl = req('./src/pipeline.js');
    const docs = [{ id: 'D1' }, { id: 'D2' }];
    const ev = [{ id: 'E1', docId: 'D1' }, { id: 'E2', docId: 'D1' }, { id: 'E3', docId: 'D2' }];
    const raw = {
      gaps: [{ id: 'g1', type: 'method', evidence_ids: ['E1', 'E2'] }, { id: 'g2', type: 'data', evidence_ids: ['E1', 'E404'] }, { id: 'g3', type: 'nonsense', evidence_ids: ['E1', 'E3'] }],
      topics: [{ title: 'x', research_question: 'x', method: 'x', data: 'x', novelty: 'x', gap_ids: ['g1'] }], themes: []
    };
    const out = pl.filterSynth(raw, docs, ev);
    log('AC-10', out.gaps.length === 0 && out.topics.length === 0, `S2/S5 构造：2 篇文献，缺口证据只来自 1 篇 / 引用不存在 E404（被丢弃后只剩 1 篇）/ 类型非法 → 有效缺口 ${out.gaps.length}，选题 ${out.topics.length}`);
  }
  // AC-11 防编造（独立实现）
  const exports = {};
  {
    const shown = L.shownQuotes(main);
    const c = await L.checkQuotes(shown, resolve);
    const fake = shown.filter((q) => q.quote.includes(FAKE)).length;
    log('AC-11', c.bad.length === 0 && fake === 0 && c.total > 0, `结果接口原句 ${c.total} 条（证据表+evidence），独立复核找到且页码一致 ${c.ok}，不一致 ${c.bad.length} ${JSON.stringify(c.bad.slice(0, 3))}；假原句出现 ${fake} 次；各篇 dropped=${main.files.map((f) => f.dropped).join(',')}`);
    for (const fmt of ['md', 'docx']) {
      const r = await L.api('GET', `/api/batches/${main.id}/export?format=${fmt}`);
      const file = path.join(L.OUT, `mock_sample_export.${fmt}`);
      fs.writeFileSync(file, r.data);
      const text = fmt === 'md' ? r.data.toString('utf8') : L.docxText(file);
      exports[fmt] = text;
      const qs = L.exportQuotes(text);
      const c2 = await L.checkQuotes(qs, resolve);
      log('AC-11', c2.bad.length === 0 && qs.length > 0 && !text.includes(FAKE), `导出 ${fmt}：原句 ${qs.length} 条，独立复核找到且页码一致 ${c2.ok}，不一致 ${c2.bad.length} ${JSON.stringify(c2.bad.slice(0, 2))}；含假原句=${text.includes(FAKE)}`);
    }
    const all = [JSON.stringify(main)].join('');
    log('AC-11', !all.includes(FAKE), `整批 JSON（含 files/card/results）中假原句出现=${all.includes(FAKE)}`);
  }
  // AC-12（独立核对页码，浏览器验证见 run_browser.mjs）
  {
    const ev = main.results.evidence;
    const pick = []; const used = new Set();
    let seed = 20261129; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    while (pick.length < Math.min(10, ev.length)) { const i = Math.floor(rnd() * ev.length); if (!used.has(i)) { used.add(i); pick.push(ev[i]); } }
    const c = await L.checkQuotes(pick.map((e) => ({ doc: e.docName, quote: e.quote, page: e.page })), resolve);
    log('AC-12', c.ok === 10, `随机抽 10 条证据（${pick.map((e) => e.id).join(',')}），独立实现核对页码：${c.ok}/10 一致`);
  }
  // AC-13 中英混合（mock 部分）
  {
    const en = main.results.evidence.filter((e) => !/[一-鿿]/.test(e.quote));
    const zh = main.results.evidence.filter((e) => /[一-鿿]/.test(e.quote));
    const enDocs = [...new Set(en.map((e) => e.docName.slice(0, 3)))];
    log('AC-13', en.length > 0 && en.every((e) => e.quote_zh && /[一-鿿]/.test(e.quote_zh)) && zh.every((e) => !e.quote_zh), `同批中文 ${zh.length} 条、英文 ${en.length} 条（来自 ${enDocs.join(',')}）；英文均带 quote_zh=${en.every((e) => e.quote_zh)}；中文无 quote_zh=${zh.every((e) => !e.quote_zh)}；mock 释义为占位文字，质量需真实模型`);
  }
  // AC-14 主题数据
  {
    const th = main.results.themes;
    const ids = new Set(main.files.map((f) => f.id));
    log('AC-14', th.length > 0 && th.every((t) => t.name && t.doc_ids.length && t.doc_ids.every((i) => ids.has(i))), `主题 ${th.length} 个：${th.map((t) => `${t.name}(${t.doc_ids.length}篇)`).join('、')}`);
  }
  // AC-15 采纳 / 存疑 + 导出过滤
  {
    const r = main.results;
    const tD = r.topics[0]; const gD = r.gaps[r.gaps.length - 1]; const tA = r.topics[1];
    const m1 = await L.api('POST', `/api/batches/${main.id}/marks`, { id: tD.id, mark: 'doubt' });
    const m2 = await L.api('POST', `/api/batches/${main.id}/marks`, { id: gD.id, mark: 'doubt' });
    const m3 = await L.api('POST', `/api/batches/${main.id}/marks`, { id: tA.id, mark: 'adopt' });
    const m4 = await L.api('POST', `/api/batches/${main.id}/marks`, { id: 'G999', mark: 'doubt' });
    const md = (await L.api('GET', `/api/batches/${main.id}/export?format=md`)).data.toString('utf8');
    const dxBuf = (await L.api('GET', `/api/batches/${main.id}/export?format=docx`)).data;
    const dxFile = path.join(L.OUT, 'mock_marked_export.docx'); fs.writeFileSync(dxFile, dxBuf); fs.writeFileSync(path.join(L.OUT, 'mock_marked_export.md'), md);
    const dx = L.docxText(dxFile);
    const gHead = `${gD.id}【`;
    const okMd = !md.includes(tD.title) && !md.includes(gHead) && md.includes(tA.title);
    const okDx = !dx.includes(tD.title) && !dx.includes(gHead) && dx.includes(tA.title);
    // 被存疑缺口的标题是否仍出现在其它选题的「关联缺口」行
    const gTitleLeak = md.includes(gD.title);
    R.AC15_leak = gTitleLeak;
    log('AC-15', m1.status === 200 && m2.status === 200 && m3.status === 200 && m4.status === 400 && okMd && okDx, `标存疑 ${tD.id}、${gD.id}，采纳 ${tA.id} → 200/200/200；不存在的 G999 → ${m4.status}；md 不含存疑选题/缺口=${okMd}，docx=${okDx}，采纳项保留=${md.includes(tA.title)}；被存疑缺口标题仍出现在 md 其它位置=${gTitleLeak}`);
    const un = await L.api('POST', `/api/batches/${main.id}/marks`, { id: tD.id, mark: null });
    const md2 = (await L.api('GET', `/api/batches/${main.id}/export?format=md`)).data.toString('utf8');
    log('AC-15', un.status === 200 && !(tD.id in un.data.marks) && md2.includes(tD.title), `再点一次取消存疑 → marks=${JSON.stringify(un.data.marks)}，选题重新进入导出=${md2.includes(tD.title)}`);
  }
  // AC-16 导出内容
  {
    for (const fmt of ['md', 'docx']) {
      const t = exports[fmt];
      const secs = ['候选选题', '研究缺口', '逐篇证据表'].every((s) => t.includes(s));
      const qs = L.exportQuotes(t);
      // 证据行：缺口下的「- 「…」」与证据表中的「- 摘要：「…」」
      const sec2 = t.slice(t.indexOf('研究缺口'), t.indexOf('逐篇证据表'));
      const sec3 = t.slice(t.indexOf('逐篇证据表'));
      const lines = sec2.split('\n').filter((l) => /^(- )?「/.test(l)).concat(sec3.split('\n').filter((l) => l.includes('：「')));
      const allHave = lines.every((l) => /「.*」——《[^》]+》第 \d+ 页/.test(l));
      const expected = main.results.gaps.reduce((n, g) => n + g.evidence_ids.length, 0) + main.files.reduce((n, f) => n + Object.values(f.card.fields).flat().length, 0);
      const docNames = new Set(qs.map((q) => q.doc));
      log('AC-16', secs && allHave && qs.length === expected && docNames.size === 10 && main.results.topics.every((tp) => t.includes(tp.title)), `${fmt}：三部分齐全=${secs}；含原句的行 ${lines.length} 行，均有原句+《文献名》+第N页=${allHave}；导出原句 ${qs.length} 条 / 应有（缺口证据+证据表）${expected} 条；覆盖文献 ${docNames.size} 篇`);
    }
    const r = await L.api('GET', `/api/batches/${main.id}/export?format=docx`);
    log('AC-16', r.status === 200 && r.data.slice(0, 2).toString() === 'PK' && /wordprocessingml/.test(r.headers.get('content-type')), `docx 下载：${r.status}，${r.headers.get('content-type')}，${r.data.length}B，Content-Disposition=${r.headers.get('content-disposition')}`);
  }
  R.mainId = main.id;
  fs.writeFileSync(path.join(L.OUT, 'mock_summary.json'), JSON.stringify(R, null, 1));
} finally {
  await L.stopServer(srv);
}
