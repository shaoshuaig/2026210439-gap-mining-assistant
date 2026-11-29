// 真实模型实测（AC-17 连通性、AC-19 耗时与费用、AC-13 中文释义、AC-18 费用、并对真实结果复跑 AC-09/10/11）
// 只跑 1 批「用样例文献试一下」。key 从命令行参数给出的文件读取，不打印、不写盘（结束时清空）。
import fs from 'node:fs';
import path from 'node:path';
import * as L from './lib.mjs';

const KEY_FILE = process.argv[2];
const KEY = fs.readFileSync(KEY_FILE, 'utf8').trim();
const scrub = (s) => String(s).split(KEY).join('[KEY]');
const R = {};
const log = (k, ok, msg) => { msg = scrub(msg); R[k] = R[k] || []; R[k].push({ ok, msg }); console.log(`${ok === null ? 'INFO' : ok ? 'PASS' : 'FAIL'} ${k} ${msg}`); };
const resolve = L.pathResolver();
const RELAY = 'https://ai.thumem.cn/mem-ai';
const MODEL = 'claude-opus-5-5';

const srv = await L.startServer({ LLM_PROVIDER: '', MOCK_FAIL_DOC: '' });
try {
  // ---------- AC-17 设置与连通性 ----------
  let g = await L.api('GET', '/api/settings');
  log('AC-17', null, `初始设置：${JSON.stringify(g.data)}`);
  let t = await L.api('POST', '/api/settings/test', { provider: 'claude', claude: { apiKey: '', model: MODEL, baseURL: '' } });
  log('AC-17', !t.data.ok && /[一-鿿]/.test(t.data.message), `未填 key 测试连通性 → ${JSON.stringify(t.data)}`);
  t = await L.api('POST', '/api/settings/test', { provider: 'claude', claude: { apiKey: 'sk-ant-invalid-test-000000000000', model: MODEL, baseURL: 'http://127.0.0.1:9' } });
  log('AC-17', !t.data.ok && /连不上|网络|代理/.test(t.data.message), `S10 API 地址不可达（127.0.0.1:9）→ ${JSON.stringify(t.data)}`);
  t = await L.api('POST', '/api/settings/test', { provider: 'openai', openai: { apiKey: 'sk-invalid-test-000000000000', model: 'gpt-5', baseURL: 'http://127.0.0.1:9' } });
  log('AC-17', !t.data.ok && /OpenAI/.test(t.data.message) && /连不上|网络|代理/.test(t.data.message), `OpenAI + 不可达地址 → ${JSON.stringify(t.data)}`);
  t = await L.api('POST', '/api/settings/test', { provider: 'claude', claude: { apiKey: 'sk-ant-invalid-test-000000000000', model: MODEL, baseURL: RELAY } });
  log('AC-17', !t.data.ok && /[一-鿿]/.test(t.data.message), `中转地址 + 无效 key → ${JSON.stringify(t.data)}`);
  // 选 OpenAI 保存，再切回 Claude
  let s = await L.api('POST', '/api/settings', { provider: 'openai', openai: { model: 'gpt-5', baseURL: '' } });
  log('AC-17', s.data.provider === 'openai', `保存服务商 OpenAI → provider=${s.data.provider}`);
  s = await L.api('POST', '/api/settings', { provider: 'claude', claude: { apiKey: KEY, model: MODEL, baseURL: RELAY } });
  g = await L.api('GET', '/api/settings');
  const raw = JSON.stringify(g.data);
  const st = fs.statSync(path.join(L.MVP, 'data', 'settings.json'));
  log('AC-17', g.data.provider === 'claude' && g.data.claude.hasKey && !raw.includes(KEY) && !raw.includes(KEY.slice(0, 10)), `保存 Claude + 中转地址 + 模型 + key → GET 返回 ${raw.replace(g.data.claude.keyMasked, '<掩码>')}；返回中含明文 key=${raw.includes(KEY)}；掩码形如 前3位+****+后4位；settings.json 权限 ${(st.mode & 0o777).toString(8)}`);
  t = await L.api('POST', '/api/settings/test', { provider: 'claude', claude: { apiKey: '', model: MODEL, baseURL: RELAY } });
  log('AC-17', t.data.ok === true, `真实连通性测试 → ${JSON.stringify(t.data)}`);
  if (!t.data.ok) throw new Error('连通性失败，不跑批次');

  // ---------- AC-19：样例 10 篇 ----------
  const sm = await L.api('POST', '/api/batches/sample');
  const b0 = sm.data.batch;
  log('AC-18', b0.estimate && b0.estimate.cost > 0, `真实模式开始前预估：${JSON.stringify(b0.estimate)}`);
  const t0 = Date.now();
  const st0 = await L.api('POST', `/api/batches/${b0.id}/start`);
  const seen = new Set(); const timeline = [];
  let lastKey = '';
  const done = await L.waitDone(b0.id, (b) => {
    b.files.forEach((f) => seen.add(f.statusText));
    const k = b.stage + '|' + b.progress + '|' + b.files.map((f) => f.status[0]).join('');
    if (k !== lastKey) { lastKey = k; timeline.push(`${((Date.now() - t0) / 1000).toFixed(0)}s ${b.stage} ${b.progress}% ${b.files.map((f) => f.status).join(',')}`); }
  }, 20 * 60 * 1000, 1000);
  const secs = (Date.now() - t0) / 1000;
  R.timeline = timeline;
  fs.writeFileSync(path.join(L.OUT, 'real_batch.json'), scrub(JSON.stringify(done, null, 1)));
  const failed = done.files.filter((f) => f.status === 'failed');
  log('AC-19', secs <= 600 && done.usage.cost <= 50 && failed.length === 0 && done.results.gaps.length > 0, `start 状态 ${st0.status}；从点击开始到 stage=done 用时 ${secs.toFixed(1)} 秒（${(secs / 60).toFixed(2)} 分钟）；实际用量 输入 ${done.usage.input} token / 输出 ${done.usage.output} token / 费用 ¥${done.usage.cost}；失败篇 ${failed.length} ${failed.map((f) => f.name.slice(0, 3) + ':' + f.error).join('；')}；synthError=${done.synthError || '无'}；缺口 ${done.results.gaps.length}、选题 ${done.results.topics.length}、主题 ${done.results.themes.length}`);
  log('AC-06', null, `真实批次轮询（1s）观察到状态：${[...seen].join('、')}；进度时间线：${timeline.join(' ‖ ')}`);
  log('AC-18', done.usage.input > 0 && done.usage.output > 0 && done.usage.cost > 0, `真实批次完成后：预估 ¥${done.estimate.cost}，实际 ¥${done.usage.cost}（输入 ${done.usage.input}，输出 ${done.usage.output}）`);
  // 每篇统计
  log('AC-08', null, `逐篇：${done.files.map((f) => `${f.name.slice(0, 3)} ${f.status} 通过${f.verified}/丢弃${f.dropped} 空字段:${f.card ? Object.entries(f.card.fields).filter(([, v]) => !v.length).map(([k]) => k).join('+') || '无' : '-'}`).join('；')}`);
  {
    const need = ['research_question', 'data_sample', 'method', 'findings', 'limitations'];
    const empty = done.files.filter((f) => f.card).flatMap((f) => need.filter((k) => !f.card.fields[k].length).map((k) => f.name.slice(0, 3) + '.' + k));
    log('AC-08', empty.length === 0, `真实结果：10 篇 × 5 个必需字段中没有可核实原句的格 ${empty.length} 个 ${empty.join(',')}`);
  }
  // AC-09 / 10
  const issues = L.checkGapsTopics(done);
  log('AC-09', done.results.gaps.length > 0 && issues.filter((x) => !/选题/.test(x)).length === 0, `真实结果：缺口 ${done.results.gaps.length} 条，类型分布 ${JSON.stringify(done.results.gaps.reduce((m, g) => (m[g.type] = (m[g.type] || 0) + 1, m), {}))}；每条证据文献数 ${done.results.gaps.map((g) => new Set(g.evidence_ids.map((id) => done.results.evidence.find((e) => e.id === id).docId)).size).join(',')}；问题：${issues.join('；') || '无'}`);
  log('AC-10', issues.length === 0 && done.results.topics.length >= 3 && done.results.topics.length <= 5, `真实结果：选题 ${done.results.topics.length} 个：${done.results.topics.map((x) => x.title).join(' | ')}`);
  // AC-11
  const shown = L.shownQuotes(done);
  const c = await L.checkQuotes(shown, resolve);
  log('AC-11', c.bad.length === 0, `真实结果接口原句 ${c.total} 条，独立复核找到且页码一致 ${c.ok}，不一致 ${c.bad.length} ${JSON.stringify(c.bad.slice(0, 3))}；模型返回后被丢弃的原句共 ${done.files.reduce((n, f) => n + f.dropped, 0)} 条`);
  for (const fmt of ['md', 'docx']) {
    const r = await L.api('GET', `/api/batches/${done.id}/export?format=${fmt}`);
    const file = path.join(L.OUT, `real_export.${fmt}`);
    fs.writeFileSync(file, r.data);
    const text = fmt === 'md' ? r.data.toString('utf8') : L.docxText(file);
    const qs = L.exportQuotes(text);
    const c2 = await L.checkQuotes(qs, resolve);
    log('AC-11', c2.bad.length === 0 && qs.length > 0, `真实导出 ${fmt}：原句 ${qs.length} 条，独立复核找到且页码一致 ${c2.ok}，不一致 ${c2.bad.length} ${JSON.stringify(c2.bad.slice(0, 2))}`);
    log('AC-17', !text.includes(KEY.slice(0, 10)), `真实导出 ${fmt} 中搜索 key 前 10 位 → 命中 ${text.includes(KEY.slice(0, 10)) ? '是' : '0 处'}`);
  }
  // AC-13 中文释义
  const en = done.results.evidence.filter((e) => !/[一-鿿]/.test(e.quote));
  const zhOk = en.filter((e) => e.quote_zh && /[一-鿿]/.test(e.quote_zh) && !/模拟/.test(e.quote_zh));
  const samples = en.slice(0, 3).map((e) => `「${e.quote.slice(0, 80)}」→「${e.quote_zh}」`);
  log('AC-13', en.length > 0 && zhOk.length === en.length, `真实结果英文证据 ${en.length} 条（${[...new Set(en.map((e) => e.docName.slice(0, 3)))].join(',')}），带中文释义 ${zhOk.length} 条；示例：${samples.join(' ‖ ')}`);
  R.batchId = done.id;
} catch (e) {
  log('ERROR', false, e.stack || String(e));
} finally {
  // 清空 key 并确认
  try {
    const cl = await L.api('POST', '/api/settings', { claude: { clearKey: true }, openai: { clearKey: true } });
    const sf = fs.readFileSync(path.join(L.MVP, 'data', 'settings.json'), 'utf8');
    log('AC-17', !cl.data.claude.hasKey && !sf.includes(KEY.slice(0, 10)), `测试结束清空 key → hasKey=${cl.data.claude.hasKey}，settings.json 中含 key 前 10 位=${sf.includes(KEY.slice(0, 10))}`);
  } catch (e) { console.log('清空 key 失败：' + scrub(e.message)); }
  const slog = srv.log();
  log('AC-17', !slog.includes(KEY.slice(0, 10)), `服务端控制台输出 ${slog.length} 字符中含 key 前 10 位=${slog.includes(KEY.slice(0, 10))}`);
  fs.writeFileSync(path.join(L.OUT, 'real_summary.json'), scrub(JSON.stringify(R, null, 1)));
  await L.stopServer(srv);
}
