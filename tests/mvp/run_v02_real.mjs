// v0.2 真实调用 1 批：「用样例文献试一下」10 篇。key 只经设置接口写入，测完清空；任何输出都不打印 key。
// 用法：TEST_PORT=3919 TEST_MVP_DIR=<冻结副本> node tests/mvp/run_v02_real.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as L from './lib.mjs';

const KEY_FILE = '/private/tmp/claude-501/-Users-shaoshuai-Documents-paper/7b428471-dcee-446f-97dd-dcc34feb5744/scratchpad/relay_key_class.txt';
const R = [];
const log = (k, ok, msg) => { R.push({ k, ok, msg }); console.log(`${ok ? 'PASS' : 'FAIL'} ${k} ${msg}`); };
const resolve = L.pathResolver();
const key = fs.readFileSync(KEY_FILE, 'utf8').trim();
const hide = (s) => String(s).split(key).join('[KEY]');

const srv = await L.startServer({});
try {
  const s = (await L.api('POST', '/api/settings', { provider: 'claude', claude: { apiKey: key, baseURL: 'https://ai.thumem.cn/mem-ai', extractModel: 'claude-haiku-5-5', synthModel: 'claude-sonnet-5-5' } })).data;
  log('设置', s.provider === 'claude' && s.claude.hasKey && s.claude.extractModel === 'claude-haiku-5-5' && s.claude.synthModel === 'claude-sonnet-5-5' && s.claude.baseURL === 'https://ai.thumem.cn/mem-ai',
    `经 POST /api/settings 写入：服务商 ${s.provider}，API 地址 ${s.claude.baseURL}，抽取 ${s.claude.extractModel}，综合 ${s.claude.synthModel}，hasKey=${s.claude.hasKey}`);
  const c = await L.api('POST', '/api/batches/sample');
  const bid = c.data.batch.id; const est = c.data.batch.estimate;
  const t0 = Date.now();
  const st = await L.api('POST', `/api/batches/${bid}/start`);
  let tExtract = null; const seen = new Set();
  const b = await L.waitDone(bid, (x) => { seen.add(x.stage); if (!tExtract && x.stage === 'synthesizing') tExtract = Date.now(); }, 15 * 60 * 1000, 1000);
  const secs = (Date.now() - t0) / 1000;
  fs.writeFileSync(path.join(L.OUT, 'v02_real_batch.json'), hide(JSON.stringify(b, null, 1)));
  const st2 = b.files.map((f) => `${f.name.slice(0, 3)}:${f.statusText}${f.status === 'done' ? `(留${f.verified}/弃${f.dropped})` : f.error ? '(' + hide(f.error) + ')' : ''}`);
  log('真实批次', st.status === 200 && b.files.every((f) => f.status === 'done') && !b.synthError,
    `开始 → ${hide(st.status)}；用时 ${secs.toFixed(1)} 秒（抽取阶段 ${tExtract ? ((tExtract - t0) / 1000).toFixed(1) : '?'} 秒）；分批 ${b.chunk.index}/${b.chunk.total}；实际 token：输入 ${b.usage.input}、输出 ${b.usage.output}；界面费用 ¥${b.usage.cost.toFixed(2)}；开始前预估 ¥${est.cost}（输入约 ${est.input}、输出约 ${est.output}）；综合错误=${hide(b.synthError) || '无'}；逐篇：${st2.join(' ')}`);
  log('AC-25（费用）', b.usage.cost <= 3, `界面费用 ¥${b.usage.cost.toFixed(2)}，上限 ¥3`);
  log('AC-25（耗时）', secs <= 600, `用时 ${secs.toFixed(1)} 秒，上限 600 秒`);
  const usdIndep = null; void usdIndep;
  const issues = L.checkGapsTopics(b);
  log('AC-09（真实）', b.results.gaps.length > 0 && !issues.filter((x) => !x.includes('选题')).length,
    `缺口 ${b.results.gaps.length} 条，类型 ${b.results.gaps.map((g) => g.type).join('/')}；每条证据文献数 ${b.results.gaps.map((g) => new Set(g.evidence_ids.map((id) => b.results.evidence.find((e) => e.id === id).docId)).size).join('/')}；问题：${issues.join('；') || '无'}`);
  log('AC-10（真实）', !issues.length && b.results.topics.length >= 3 && b.results.topics.length <= 5,
    `选题 ${b.results.topics.length} 个：${b.results.topics.map((t) => `${t.id}「${t.title}」→${t.gap_ids.join(',')}`).join('；')}`);
  const shown = L.shownQuotes(b);
  const cq = await L.checkQuotes(shown, resolve);
  log('AC-11（真实，接口）', cq.bad.length === 0 && cq.total > 0, `展示原句 ${cq.total} 条，独立核对通过 ${cq.ok}，不符 ${cq.bad.length}${cq.bad.length ? '：' + JSON.stringify(cq.bad.slice(0, 3)) : ''}`);
  for (const fmt of ['md', 'docx']) {
    const r = await L.api('GET', `/api/batches/${bid}/export?format=${fmt}`);
    const file = path.join(L.OUT, `v02_real_export.${fmt}`);
    fs.writeFileSync(file, fmt === 'md' ? r.data.toString('utf8') : r.data);
    const text = fmt === 'md' ? r.data.toString('utf8') : L.docxText(file);
    const qs = L.exportQuotes(text);
    const ce = await L.checkQuotes(qs, resolve);
    const expected = b.results.gaps.reduce((s2, g) => s2 + g.evidence_ids.length, 0) + b.files.reduce((s2, f) => s2 + (f.card ? Object.values(f.card.fields).flat().length : 0), 0);
    log(`AC-11（真实，${fmt}）`, ce.bad.length === 0 && qs.length === expected, `导出原句 ${qs.length} 条（应 ${expected}），独立核对通过 ${ce.ok}，不符 ${ce.bad.length}${ce.bad.length ? '：' + JSON.stringify(ce.bad.slice(0, 3)) : ''}`);
  }
  const en = b.files.filter((f) => f.lang === 'en' && f.card);
  const zh = en.flatMap((f) => Object.values(f.card.fields).flat()).map((it) => it.quote_zh);
  console.log(`INFO 英文 ${en.length} 篇，证据 ${zh.length} 条，带中文释义 ${zh.filter(Boolean).length} 条；示例：${zh.filter(Boolean).slice(0, 2).join(' | ')}`);
} catch (e) {
  log('异常', false, hide(e.stack));
} finally {
  const cl = (await L.api('POST', '/api/settings', { provider: 'claude', claude: { clearKey: true } })).data;
  const sf = path.join(L.MVP, 'data', 'settings.json');
  const saved = JSON.parse(fs.readFileSync(sf, 'utf8'));
  const logHas = srv.log().includes(key);
  await L.stopServer(srv);
  // 搜 key：tests/、冻结副本 data/、项目 06-MVP/data/、导出文件
  const grepCount = (dir) => { try { return execFileSync('grep', ['-rlF', '--', key, dir], { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim().split('\n').filter(Boolean).length; } catch (e) { return e.status === 1 ? 0 : -1; } };
  const dirs = [path.join(L.ROOT, 'tests'), path.join(L.MVP, 'data'), path.join(L.ROOT, '06-MVP', 'data')];
  const counts = dirs.map((d) => `${d.replace(L.ROOT, '.').replace(path.dirname(L.MVP), '<冻结副本>')}=${grepCount(d)}`);
  log('AC-17（key 清理）', !cl.claude.hasKey && saved.claude.apiKey === '' && !logHas && dirs.every((d) => grepCount(d) === 0),
    `清空 key → hasKey=${cl.claude.hasKey}，settings.json 中 key 长度 ${saved.claude.apiKey.length}；服务日志含 key=${logHas}；含 key 的文件数：${counts.join('，')}`);
  fs.writeFileSync(path.join(L.OUT, 'v02_real_summary.json'), JSON.stringify(R, null, 1));
  console.log(`\n合计 PASS ${R.filter((x) => x.ok).length}，FAIL ${R.filter((x) => !x.ok).length}`);
}
