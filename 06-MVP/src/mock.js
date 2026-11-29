// LLM_PROVIDER=mock 时使用的确定性假模型（仅用于无 key 的自动化测试，不在界面上暴露）
// - 证据原句取自真实解析文本；每篇故意混入 1 条原文中不存在的原句（用于检验防编造校验）
// - MOCK_FAIL_DOC=<文件名片段>：匹配的文献在同一批中的首次抽取调用失败（用于检验单篇失败与重试）
const { estimateTokens } = require('./pricing');
const { FIELDS } = require('./prompts');
const { keys: GAP_KEYS } = require('../public/js/gaptypes.js');

const FAKE_QUOTE = '本研究通过对全国三千家建筑企业的问卷调查证明，人工智能将在五年内完全取代所有项目经理岗位。';
const failedOnce = new Set();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sentencesOf(pageText, lang) {
  const flat = String(pageText).replace(/\n/g, lang === 'zh' ? '' : ' ');
  const parts = lang === 'zh' ? flat.split(/(?<=[。！？；])/) : flat.split(/(?<=[.!?])\s+/);
  return parts.map((s) => s.trim()).filter((s) => {
    const n = s.replace(/\s+/g, '');
    if (n.length < 20 || n.length > 160) return false;
    const digits = (n.match(/[0-9]/g) || []).length;
    if (digits > n.length * 0.15) return false;
    if (lang === 'zh') return (n.match(/[一-鿿]/g) || []).length > n.length * 0.6;
    return (n.match(/[A-Za-z]/g) || []).length > n.length * 0.7;
  });
}

const TOPIC_RULES = [
  { tag: '工业机器人', re: /机器人|robot/gi },
  { tag: '生成式人工智能', re: /生成式|大语言模型|ChatGPT|generative AI|LLM/gi },
  { tag: '工资收入', re: /工资|收入|wage|earning/gi },
  { tag: '劳动时长', re: /劳动时长|工作时间|working hours/gi },
  { tag: '就业结构', re: /就业结构|就业转移|职业|occupation/gi },
  { tag: '劳动力需求', re: /劳动力需求|招聘|labor demand|hiring/gi }
];

function topicsOf(text) {
  const scored = TOPIC_RULES.map((r) => ({ tag: r.tag, n: (text.match(r.re) || []).length })).filter((x) => x.n > 0);
  scored.sort((a, b) => b.n - a.n || a.tag.localeCompare(b.tag));
  const tags = scored.slice(0, 2).map((x) => x.tag);
  return tags.length ? tags : ['人工智能与就业'];
}

async function mockExtract(input) {
  const { doc, batchId, user } = input;
  await sleep(400);
  const frag = process.env.MOCK_FAIL_DOC;
  const key = batchId + '|' + doc.name;
  if (frag && doc.name.includes(frag) && !failedOnce.has(key)) {
    failedOnce.add(key);
    throw new Error('模拟的模型调用失败（MOCK_FAIL_DOC 注入）');
  }
  const cands = [];
  doc.pages.forEach((p, i) => sentencesOf(p, doc.lang).forEach((s) => cands.push({ s, page: i + 1 })));
  const data = {};
  FIELDS.forEach((f, k) => {
    data[f.key] = [];
    if (!cands.length) return;
    const c = cands[Math.floor(((k + 0.5) * cands.length) / FIELDS.length)];
    data[f.key].push({
      summary: `${f.name}（模拟）：${c.s.replace(/\s+/g, ' ').slice(0, 30)}…`,
      quote: c.s,
      page: c.page,
      quote_zh: doc.lang === 'en' ? '（模拟模式的中文释义：真实模型会在这里给出这句英文原文的中文意思）' : ''
    });
  });
  // 故意混入 1 条原文中不存在的原句
  data.findings.push({ summary: '主要结论（模拟，编造）', quote: FAKE_QUOTE, page: 1, quote_zh: '' });
  data.topics = topicsOf(doc.pages.join(''));
  return { data, usage: { input: estimateTokens(user), output: estimateTokens(JSON.stringify(data)) } };
}

async function mockSynth(input) {
  const { docs, evidence, user } = input;
  await sleep(400);
  const byDoc = new Map();
  evidence.forEach((e) => { if (!byDoc.has(e.docId)) byDoc.set(e.docId, []); byDoc.get(e.docId).push(e); });
  const ids = [...byDoc.keys()];
  const gaps = [];
  if (ids.length >= 2) {
    GAP_KEYS.forEach((type, k) => {
      const a = byDoc.get(ids[k % ids.length]);
      const b = byDoc.get(ids[(k + 1) % ids.length]);
      gaps.push({
        id: 'G' + (gaps.length + 1), type,
        title: `（模拟）${docs.find((d) => d.id === ids[k % ids.length]).name.slice(0, 12)} 与 ${docs.find((d) => d.id === ids[(k + 1) % ids.length]).name.slice(0, 12)} 之间的缺口`,
        description: '模拟模式生成的缺口描述，用于测试界面与校验流程。',
        evidence_ids: [a[k % a.length].id, b[(k + 1) % b.length].id]
      });
    });
  }
  // 故意加入两条不合格缺口：只来自 1 篇文献；引用不存在的证据编号
  if (ids.length >= 1) {
    const a = byDoc.get(ids[0]);
    gaps.push({ id: 'G' + (gaps.length + 1), type: 'method', title: '（模拟，不合格）只有单篇证据的缺口', description: '应被服务端过滤。', evidence_ids: a.slice(0, 2).map((e) => e.id) });
    gaps.push({ id: 'G' + (gaps.length + 1), type: 'data', title: '（模拟，不合格）引用了不存在证据的缺口', description: '应被服务端过滤。', evidence_ids: [a[0].id, 'E99999'] });
  }
  const valid = gaps.filter((g) => !/不合格/.test(g.title));
  const topics = [];
  for (let i = 0; i < Math.min(4, valid.length); i++) {
    topics.push({
      title: `（模拟）选题 ${i + 1}：围绕「${valid[i].title.slice(4, 20)}」的研究`,
      research_question: '模拟研究问题：在工程管理情境下，该缺口如何影响企业与员工？',
      method: '模拟建议方法：面板数据回归 + 案例访谈',
      data: '模拟数据来源：公开统计年鉴、企业招聘数据（可得性：中）',
      novelty: `模拟新颖性说明：回应缺口 ${valid[i].id}`,
      gap_ids: [valid[i].id]
    });
  }
  const bad = gaps.filter((g) => /不合格/.test(g.title));
  if (bad.length) topics.push({ title: '（模拟，不合格）只关联不合格缺口的选题', research_question: '应被过滤', method: '-', data: '-', novelty: '-', gap_ids: bad.map((g) => g.id) });
  const themeMap = new Map();
  docs.forEach((d) => (d.topics || []).forEach((t) => { if (!themeMap.has(t)) themeMap.set(t, []); themeMap.get(t).push(d.id); }));
  const themes = [...themeMap.entries()].map(([name, doc_ids]) => ({ name, doc_ids }));
  const data = { gaps, topics, themes };
  return { data, usage: { input: estimateTokens(user), output: estimateTokens(JSON.stringify(data)) } };
}

async function run(kind, input) {
  if (kind === 'extract') return mockExtract(input);
  if (kind === 'synth') return mockSynth(input);
  throw new Error('未知的模拟任务');
}

module.exports = { run, FAKE_QUOTE };
