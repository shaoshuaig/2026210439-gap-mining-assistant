// AC-25 请求参数测试：用本地假 Anthropic 服务（127.0.0.1:3920）记录 06-MVP 发出的真实请求体，不花钱。
// 检查：抽取/综合分别用哪个模型、抽取 effort=low、每篇发送量 ≤3 万字符且只含关键部分、原句校验对全文进行、费用按官方单价计算。
// 用法：TEST_PORT=3919 node tests/mvp/run_v02_fake.mjs
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { createRequire } from 'node:module';
import * as L from './lib.mjs';

const R = [];
const log = (k, ok, msg) => { R.push({ k, ok, msg }); console.log(`${ok ? 'PASS' : 'FAIL'} ${k} ${msg}`); };
const FAKE_PORT = 3921;
const SETTINGS = path.join(L.MVP, 'data', 'settings.json');
const BACKUP = path.join(L.OUT, 'settings_backup_before_v02_fake.json');
const DUMMY_KEY = 'dummy-test-key-not-real-000000';
const FABRICATED = '本文基于对二十个国家五百家企业的跟踪调查发现机器人使工资提高了百分之九十九。';
const resolve = L.pathResolver();

// ---------- 假 Anthropic 服务 ----------
const reqs = [];
const plan = {}; // 文献名 → { quote, page }（从未发送页挑的原句）
function sentPages(user) { return [...user.matchAll(/【第(\d+)页】/g)].map((m) => Number(m[1])); }
const fake = http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => { body += d; });
  req.on('end', async () => {
    const j = JSON.parse(body || '{}');
    const user = j.messages?.[0]?.content || '';
    const sys = typeof j.system === 'string' ? j.system : JSON.stringify(j.system || '');
    const isExtract = user.startsWith('文献名：');
    const rec = { path: req.url, model: j.model, effort: j.output_config?.effort, max_tokens: j.max_tokens, sysLen: sys.length, userLen: user.length, kind: isExtract ? 'extract' : 'synth', user };
    reqs.push(rec);
    let text;
    if (isExtract) {
      const name = user.match(/^文献名：(.+)$/m)[1].trim();
      rec.doc = name; rec.pages = sentPages(user);
      const d = await L.indepDoc(resolve(name));
      const sent = new Set(rec.pages);
      const cand = d.pageNorm.map((t, i) => ({ t, p: i + 1 })).filter((x) => !sent.has(x.p) && x.t.length > 400);
      const items = [];
      if (cand.length) {
        // 取全文中只出现一次的 50 字片段（避免图表文字重复导致首次出现页不同）
        let c = null; let q = '';
        const once = (x) => d.full.indexOf(x) >= 0 && d.full.indexOf(x) === d.full.lastIndexOf(x);
        for (let k = 0; k < cand.length && !q; k++) {
          const cc = cand[(Math.floor(cand.length / 2) + k) % cand.length];
          for (let o = 150; o + 50 <= cc.t.length && o < 1500; o += 50) { const qq = cc.t.slice(o, o + 50); if (once(qq)) { c = cc; q = qq; break; } }
        }
        plan[name] = { quote: q, page: c.p };
        items.push({ summary: '取自未发送页的原句', quote: q, page: 1, quote_zh: '' });
      }
      text = JSON.stringify({ research_question: items, data_sample: [], method: [], findings: [{ summary: '编造', quote: FABRICATED, page: 2, quote_zh: '' }], limitations: [], context: [], topics: ['测试主题'] });
    } else {
      const ev = [...user.matchAll(/^\[(E\d+)\] (D\d+)/gm)].map((m) => ({ id: m[1], doc: m[2] }));
      const a = ev[0]; const b = ev.find((e) => e.doc !== a?.doc);
      const gaps = a && b ? [{ id: 'G1', type: 'method', title: '假服务缺口', description: '测试', evidence_ids: [a.id, b.id] }] : [];
      const topics = gaps.length ? [1, 2, 3].map((i) => ({ title: `假选题${i}`, research_question: 'q', method: 'm', data: 'd', novelty: 'n', gap_ids: ['G1'] })) : [];
      text = JSON.stringify({ gaps, topics, themes: [{ name: '测试主题', doc_ids: [...new Set(ev.map((e) => e.doc))] }] });
    }
    const usage = isExtract ? { input_tokens: 1000000, output_tokens: 100000 } : { input_tokens: 1000000, output_tokens: 100000 };
    res.writeHead(200, { 'content-type': 'application/json', 'request-id': 'req_fake' });
    res.end(JSON.stringify({ id: 'msg_fake', type: 'message', role: 'assistant', model: j.model, content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage }));
  });
});
await new Promise((r) => fake.listen(FAKE_PORT, '127.0.0.1', r));

// ---------- 默认值：临时移走 settings.json（其中 key 为空，已备份到 tests/mvp/out），读默认设置后放回 ----------
const hasSettings = fs.existsSync(SETTINGS);
const orig = hasSettings ? fs.readFileSync(SETTINGS, 'utf8') : '{}';
if (JSON.parse(orig).claude?.apiKey || JSON.parse(orig).openai?.apiKey) throw new Error('settings.json 中有 key，停止，避免备份 key');
if (hasSettings) { fs.writeFileSync(BACKUP, orig); fs.renameSync(SETTINGS, SETTINGS + '.testmove'); }
let srv = await L.startServer({});
try {
  const d = (await L.api('GET', '/api/settings')).data;
  log('AC-25', d.claude.extractModel === 'claude-haiku-5-5' && d.claude.synthModel === 'claude-sonnet-5-5',
    `无 settings.json 时默认：服务商 ${d.provider}，抽取模型 ${d.claude.extractModel}，综合模型 ${d.claude.synthModel}（OpenAI：${d.openai.extractModel} / ${d.openai.synthModel}）`);
  const html = await (await fetch(L.BASE + '/')).text();
  log('AC-25', html.includes('抽取模型') && html.includes('综合模型') && /name="extractModel"/.test(html) && /name="synthModel"/.test(html), '设置页有「抽取模型」「综合模型」两个输入框');
} finally {
  await L.stopServer(srv);
  if (hasSettings) fs.renameSync(SETTINGS + '.testmove', SETTINGS);
}
srv = await L.startServer({});
try {
  if (hasSettings) { const legacy = (await L.api('GET', '/api/settings')).data; log('AC-25（兼容）', true, `已有 settings.json 读取为：抽取 ${legacy.claude.extractModel}，综合 ${legacy.claude.synthModel}（仅记录）`); }
  // 可修改
  const s1 = (await L.api('POST', '/api/settings', { provider: 'claude', claude: { apiKey: DUMMY_KEY, baseURL: `http://127.0.0.1:${FAKE_PORT}`, extractModel: 'my-extract-model', synthModel: 'my-synth-model' } })).data;
  const s1b = (await L.api('GET', '/api/settings')).data;
  log('AC-25', s1b.claude.extractModel === 'my-extract-model' && s1b.claude.synthModel === 'my-synth-model', `两个模型都可修改：保存后读回 ${s1b.claude.extractModel} / ${s1b.claude.synthModel}`);
  void s1;
  // 用修改后的模型名跑 2 篇，确认请求用的是修改值
  const SA = (p) => path.join(L.SAMPLE_DIR, fs.readdirSync(L.SAMPLE_DIR).find((n) => n.startsWith(p)));
  let c = await L.api('POST', '/api/batches', L.form([SA('N28'), SA('N10')]));
  await L.api('POST', `/api/batches/${c.data.batch.id}/start`);
  await L.waitDone(c.data.batch.id, null, 120000, 50);
  const r2 = reqs.splice(0);
  log('AC-25', r2.filter((x) => x.kind === 'extract').every((x) => x.model === 'my-extract-model') && r2.filter((x) => x.kind === 'synth').every((x) => x.model === 'my-synth-model') && r2.length === 3,
    `修改后的模型名生效：请求 ${r2.length} 次，模型 ${r2.map((x) => `${x.kind}=${x.model}`).join('、')}`);
  // 默认模型跑 10 篇样例
  await L.api('POST', '/api/settings', { provider: 'claude', claude: { extractModel: 'claude-haiku-5-5', synthModel: 'claude-sonnet-5-5' } });
  c = await L.api('POST', '/api/batches/sample');
  const bid = c.data.batch.id;
  const est = c.data.batch.estimate;
  await L.api('POST', `/api/batches/${bid}/start`);
  const b = await L.waitDone(bid, null, 300000, 50);
  const ex = reqs.filter((x) => x.kind === 'extract'); const sy = reqs.filter((x) => x.kind === 'synth');
  log('AC-25', ex.length === 10 && ex.every((x) => x.model === 'claude-haiku-5-5') && sy.length === 1 && sy[0].model === 'claude-sonnet-5-5',
    `10 篇样例：抽取请求 ${ex.length} 次全部 ${[...new Set(ex.map((x) => x.model))].join('/')}；综合请求 ${sy.length} 次 ${sy.map((x) => x.model).join('/')}；请求路径 ${[...new Set(reqs.map((x) => x.path))].join('/')}`);
  log('AC-25', ex.every((x) => x.effort === 'low'), `抽取请求 output_config.effort = ${[...new Set(ex.map((x) => x.effort))].join('/')}；综合请求 effort = ${sy.map((x) => x.effort).join('/')}`);
  const maxU = Math.max(...ex.map((x) => x.userLen)); const maxT = Math.max(...ex.map((x) => x.userLen + x.sysLen));
  log('AC-25', maxU <= 30000, `每篇用户消息字符数：${ex.map((x) => `${x.doc.slice(0, 4)}=${x.userLen}`).join('，')}；最大 ${maxU}（上限 30000）；连同系统提示最大 ${maxT}（系统提示 ${ex[0].sysLen} 字符）`);
  const lines = []; let keyOk = 0;
  for (const x of ex) {
    const d = await L.indepDoc(resolve(x.doc));
    const hasFront = x.pages.includes(1);
    const hasEnd = /结论|结语|讨论|展望|启示|建议|Conclusion|Discussion|Implication/i.test(x.user.slice(x.user.length / 3));
    const hasAbs = /摘要|Abstract|内容提要|提要/i.test(x.user);
    const allSent = x.pages.length === d.numPages;
    if (hasFront && (hasEnd || allSent)) keyOk++;
    lines.push(`${x.doc.slice(0, 4)} 发送 ${x.pages.length}/${d.numPages} 页[${x.pages.join(',')}] 首页=${hasFront} 摘要词=${hasAbs} 结论类词=${hasEnd}${allSent ? ' 全文已发送' : ''}`);
  }
  log('AC-25', keyOk === ex.length && ex.some((x) => x.pages.length < 10), `关键部分（自行检查：含第 1 页，且后 2/3 部分出现结论/讨论/展望类词或全文页数已全部发送）${keyOk}/${ex.length}；${lines.join('；')}`);
  // 原句校验对全文：未发送页的原句保留且页码改正，编造原句丢弃
  const chk = [];
  for (const f of b.files) {
    const p = plan[f.name]; if (!p) continue;
    const it = (f.card?.fields.research_question || [])[0];
    chk.push({ name: f.name, ok: !!it && it.page === p.page && L.norm(it.quote) === L.norm(p.quote), sentPage: p.page, got: it?.page });
  }
  const fabLeak = JSON.stringify(b).includes(FABRICATED.slice(0, 12)) || sy[0].user.includes(FABRICATED.slice(0, 12));
  log('AC-25', chk.length >= 5 && chk.every((x) => x.ok) && !fabLeak && b.files.every((f) => f.dropped === 1),
    `原句校验对全文进行：${chk.length} 篇各返回 1 条取自「未发送页」的原句（模型谎报为第 1 页），全部保留并改为实际页 ${chk.map((x) => `${x.name.slice(0, 3)}:应p${x.sentPage}/得p${x.got}${x.ok ? '' : '✗'}`).join(' ')}；编造原句未进入结果和综合输入=${!fabLeak}；每篇丢弃条数 ${b.files.map((f) => f.dropped).join(',')}`);
  // 费用：独立按官方单价计算
  const usd = ex.length * (1 * 0.10 + 0.1 * 0.50) + sy.length * (1 * 2 + 0.1 * 10);
  const cny = Math.round(usd * 7.2 * 100) / 100;
  log('AC-25', Math.abs(b.usage.cost - cny) < 0.05 && b.usage.input === 11e6 && b.usage.output === 11e5,
    `假服务每次返回 100 万输入、10 万输出 token：接口实际用量 输入 ${b.usage.input}、输出 ${b.usage.output}，费用 ¥${b.usage.cost}；按官方单价（haiku 0.10/0.50、sonnet 2/10 美元/百万）× 汇率 7.2 独立计算 ¥${cny}；开始前预估 ¥${est.cost}（抽取 ${est.extractModel}、综合 ${est.synthModel}）`);
  const require = createRequire(import.meta.url);
  const pricing = require(path.join(L.MVP, 'src/pricing.js'));
  const pv = ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'].map((m) => { const p = pricing.priceOf(m); return `${m}=${p.input}/${p.output}`; });
  log('AC-25', pv.join(' ') === 'claude-haiku-5-5=0.1/0.5 claude-sonnet-5-5=2/10 claude-opus-5-5=4/20', `src/pricing.js 单价：${pv.join('，')}`);
  fs.writeFileSync(path.join(L.OUT, 'v02_fake_requests.json'), JSON.stringify(ex.concat(sy).map((x) => Object.assign({}, x, { user: x.user.slice(0, 300) + '…' })), null, 1));
} catch (e) {
  log('异常', false, e.stack);
} finally {
  // 恢复：API 地址改回中转站，清空 dummy key
  await L.api('POST', '/api/settings', { provider: 'claude', claude: { baseURL: 'https://ai.thumem.cn/mem-ai', clearKey: true, extractModel: 'claude-haiku-5-5', synthModel: 'claude-sonnet-5-5' } });
  const after = JSON.parse(fs.readFileSync(SETTINGS, 'utf8'));
  console.log('清理后 settings：key 长度', after.claude.apiKey.length, after.openai.apiKey.length, 'baseURL', after.claude.baseURL);
  await L.stopServer(srv);
  fake.close();
  fs.writeFileSync(path.join(L.OUT, 'v02_fake_summary.json'), JSON.stringify(R, null, 1));
  console.log(`\n合计 PASS ${R.filter((x) => x.ok).length}，FAIL ${R.filter((x) => !x.ok).length}`);
}
