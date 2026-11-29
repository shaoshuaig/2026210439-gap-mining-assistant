// 提示词。要求模型只输出 JSON，服务端再做结构校验和原句校验。
const { GAP_TYPES } = require('../public/js/gaptypes.js');

// ---------- 单篇关键部分选取规则（AC-25） ----------
// 逐篇抽取只发送关键部分，整条用户消息不超过 MAX_CHARS_PER_DOC 个字符；原句校验仍对全文进行（见 pipeline/verify）。
// 规则（按优先级依次加入，直到字符预算用完；输出时按页码顺序排列并保留【第N页】标记，未发送的页注明）：
//   1. 前 FRONT_PAGES 页（题目、摘要、引言开头）
//   2. 含「结论 / 讨论 / 展望 / 局限 / 政策建议」类标题的页，以及其后一页
//   3. 含「引言 / 前言 / 问题的提出」类标题的页
//   4. 参考文献之前的最后 BACK_PAGES 页
// 参考文献（References / 参考文献 标题，只在文档后半部分识别）及其后的内容不发送。
// 单页超过 MAX_CHARS_PER_PAGE 个字符时截断。
const MAX_CHARS_PER_DOC = 30000;
const MAX_CHARS_PER_PAGE = 6000;
const FRONT_PAGES = 2;
const BACK_PAGES = 2;
const RE_CONCLUSION = /^\s*(?:[（(]?(?:\d+(?:\.\d+)*|[一二三四五六七八九十]+|[IVX]+)[）)]?[、.．\s]*)?(?:conclusions?|concluding remarks|discussion|limitations?|future (?:research|work|directions?)|policy implications?|implications|研究结论|结论|结语|讨论|研究展望|展望|研究不足|不足|局限|政策建议|政策启示|启示)/im;
const RE_INTRO = /^\s*(?:[（(]?(?:\d+(?:\.\d+)*|[一二三四五六七八九十]+|[IVX]+)[）)]?[、.．\s]*)?(?:introduction|引言|前言|导言|问题的提出)/im;
const RE_REFERENCES = /^\s*(?:references|bibliography|参考文献)\s*[:：]?\s*$/im;

// 返回 [{ page: 页码(从1开始), text }]，按页码排序
function selectKeyPages(pages) {
  const n = pages.length;
  const texts = pages.map((t) => String(t || ''));
  // 找参考文献起始位置（只在后半部分找，避免误判目录）
  let refPage = n;
  for (let i = n - 1; i >= Math.floor(n / 2); i--) {
    const m = RE_REFERENCES.exec(texts[i]);
    if (m) { refPage = i; texts[i] = texts[i].slice(0, m.index); break; }
  }
  const usable = Math.max(refPage + (texts[refPage] && texts[refPage].trim() ? 1 : 0), Math.min(n, 1));
  const order = [];
  const add = (i) => { if (i >= 0 && i < usable && !order.includes(i)) order.push(i); };
  for (let i = 0; i < FRONT_PAGES; i++) add(i);
  for (let i = 0; i < usable; i++) if (i >= FRONT_PAGES && RE_CONCLUSION.test(texts[i])) { add(i); add(i + 1); }
  for (let i = 0; i < usable; i++) if (RE_INTRO.test(texts[i])) add(i);
  for (let i = usable - BACK_PAGES; i < usable; i++) add(i);
  return order.map((i) => ({ page: i + 1, text: texts[i].length > MAX_CHARS_PER_PAGE ? texts[i].slice(0, MAX_CHARS_PER_PAGE) + '……（本页其余内容未发送）' : texts[i] }));
}

const FIELDS = [
  { key: 'research_question', name: '研究问题' },
  { key: 'data_sample', name: '数据与样本' },
  { key: 'method', name: '方法' },
  { key: 'findings', name: '主要结论' },
  { key: 'limitations', name: '局限或未来方向' },
  { key: 'context', name: '研究情境' }
];

const EXTRACT_SYSTEM = `你是工程管理领域（含技术管理、组织与人力资源、产业与劳动经济）的文献分析助手，服务对象是正在做学位论文选题的工程管理硕士（MEM）研究生。
你的任务：从一篇论文的关键部分（摘要、引言、结论、讨论或展望等，部分页未发送）中抽取结构化的证据卡片。

硬性要求：
1. 只输出一个 JSON 对象，不要输出任何解释、Markdown 代码块标记或其它文字。
2. 每条证据的 "quote" 必须是从给出的原文中逐字复制的一句或一段连续原文（10–150 字，英文 15–60 个单词），不得改写、翻译、拼接或省略中间内容；找不到合适原句就少给，不要编造。
3. "page" 是该原句所在的页码，原文中每页以【第N页】开头。
4. "summary" 用中文一句话概括这条证据。
5. 原句是英文时，"quote_zh" 给出该原句的中文释义；原句是中文时，"quote_zh" 为空字符串。
6. 每个字段给 1–2 条证据。

输出格式：
{
  "research_question": [{"summary": "...", "quote": "...", "page": 1, "quote_zh": ""}],
  "data_sample": [...],
  "method": [...],
  "findings": [...],
  "limitations": [...],
  "context": [...],
  "topics": ["主题标签1", "主题标签2"]
}
字段含义：research_question 研究问题；data_sample 数据与样本；method 研究方法；findings 主要结论；limitations 局限或未来研究方向；context 研究情境（地区、行业、人群、时间）；topics 为 1–3 个中文主题标签（短词，如「工业机器人」「生成式人工智能」「工资收入」）。`;

function buildExtractUser(doc) {
  const head = `文献名：${doc.name}\n\n关键部分原文：\n`;
  const tail = '\n\n请按要求只输出 JSON。';
  const budget = MAX_CHARS_PER_DOC - head.length - tail.length - 200; // 留出「未发送」标注的余量
  const chosen = [];
  let used = 0;
  for (const p of selectKeyPages(doc.pages)) {
    const len = p.text.length + 12;
    if (used + len > budget) {
      const room = budget - used - 40;
      if (room > 500) { chosen.push({ page: p.page, text: p.text.slice(0, room) + '……（本页其余内容未发送）' }); used = budget; }
      break;
    }
    chosen.push(p); used += len;
  }
  chosen.sort((a, b) => a.page - b.page);
  let body = '';
  let prev = 0;
  for (const p of chosen) {
    if (p.page > prev + 1) body += `（第${prev + 1}${p.page - 1 > prev + 1 ? '–' + (p.page - 1) : ''}页未发送）\n`;
    body += `【第${p.page}页】\n${p.text}\n`;
    prev = p.page;
  }
  const out = head + body + tail;
  return out.length > MAX_CHARS_PER_DOC ? out.slice(0, MAX_CHARS_PER_DOC - tail.length) + tail : out;
}

const SYNTH_SYSTEM = `你是工程管理领域的研究选题顾问，服务对象是工程管理硕士（MEM）研究生。
你会收到一批文献的证据卡片，每条证据有编号（如 E12）、所属文献编号（如 D3）、字段和原句。这些原句都已核实存在于原文中。
你的任务：跨文献比对，找出研究缺口，提出候选选题，并归纳主题。

硬性要求：
1. 只输出一个 JSON 对象，不要输出任何解释、Markdown 代码块标记或其它文字。
2. 缺口必须属于以下 7 类之一（type 填英文键）：
${GAP_TYPES.map((t) => `   - ${t.key}：${t.name}。${t.plain}`).join('\n')}
3. 每条缺口的 evidence_ids 只能引用给定的证据编号，且必须来自至少 2 篇不同的文献；做不到就不要输出这条缺口。不能把单篇文献自述的局限直接当作缺口。
4. 选题 3–5 个，每个必须通过 gap_ids 关联至少 1 条你输出的缺口；如果一条缺口也找不到，gaps 和 topics 都输出空数组，不要凑数。
5. 主题（themes）把本批文献按主题归类，doc_ids 引用文献编号，一篇文献可属于多个主题。
6. 所有文字用中文。

输出格式：
{
  "gaps": [{"id": "G1", "type": "method", "title": "一句话缺口", "description": "为什么说这是缺口（2–3 句）", "evidence_ids": ["E1", "E7"]}],
  "topics": [{"title": "选题题目", "research_question": "研究问题", "method": "建议方法", "data": "可用数据及其可得性评估", "novelty": "新颖性说明（对应哪条缺口）", "gap_ids": ["G1"]}],
  "themes": [{"name": "主题名", "doc_ids": ["D1", "D2"]}]
}`;

// ---------- 跨篇综合输入（AC-24）：只发已通过校验的证据，每条带编号、文献、字段、截断后的原句 ----------
// 总长度不超过 MAX_SYNTH_CHARS（60 篇也能一次发完）：先按每条原句上限 SYNTH_QUOTE_MAX 截断并附概括；
// 超出预算时去掉概括，并按预算均分收紧原句长度（不低于 SYNTH_QUOTE_MIN）。
const MAX_SYNTH_CHARS = 60000;
const SYNTH_QUOTE_MAX = 160;
const SYNTH_QUOTE_MIN = 40;
const SYNTH_SUMMARY_MAX = 40;
const DOC_NAME_MAX = 60;

function cut(s, n) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

function prepareSynthesis(docs, evidence) {
  const docLines = docs.map((d) => `${d.id}：${cut(d.name, DOC_NAME_MAX)}`).join('\n');
  const head = `本批文献（共 ${docs.length} 篇）：\n${docLines}\n\n已核实的证据（原句可能截断）：\n`;
  const tail = '\n\n请按要求只输出 JSON。';
  const lines = (qmax, withSummary) => evidence.map((e) => `[${e.id}] ${e.docId} | ${e.fieldName} | ${withSummary ? '概括：' + cut(e.summary, SYNTH_SUMMARY_MAX) + ' | ' : ''}原句：${cut(e.quote, qmax)}`).join('\n');
  let evText = lines(SYNTH_QUOTE_MAX, true);
  if (head.length + evText.length + tail.length > MAX_SYNTH_CHARS) {
    evText = lines(SYNTH_QUOTE_MAX, false);
    if (head.length + evText.length + tail.length > MAX_SYNTH_CHARS && evidence.length) {
      const per = Math.floor((MAX_SYNTH_CHARS - head.length - tail.length) / evidence.length) - 30;
      evText = lines(Math.max(SYNTH_QUOTE_MIN, Math.min(SYNTH_QUOTE_MAX, per)), false);
    }
  }
  if (head.length + evText.length + tail.length <= MAX_SYNTH_CHARS) {
    return { user: head + evText + tail, docs, evidence };
  }
  // Keep each paper's full extraction in the report. Interleave the compact
  // quotations used for the single cross-paper model call.
  const groups = new Map();
  for (const entry of evidence) {
    if (!groups.has(entry.docId)) groups.set(entry.docId, []);
    groups.get(entry.docId).push(entry);
  }
  const intro = `本任务共 ${docs.length} 篇。以下是按文献轮流选取的已核实证据：\n`;
  const selected = [];
  const rows = [];
  let used = intro.length + tail.length;
  let pending = [...groups.values()];
  for (let round = 0; pending.length; round++) {
    const next = [];
    for (const group of pending) {
      const e = group[round];
      const row = `[${e.id}] ${e.docId} | ${e.fieldName} | 原句：${cut(e.quote, SYNTH_QUOTE_MIN)}\n`;
      if (used + row.length > MAX_SYNTH_CHARS) continue;
      rows.push(row);
      selected.push(e);
      used += row.length;
      if (group.length > round + 1) next.push(group);
    }
    pending = next;
  }
  const ids = new Set(selected.map(e => e.docId));
  return { user: intro + rows.join('') + tail, docs: docs.filter(d => ids.has(d.id)), evidence: selected };
}

function buildSynthUser(docs, evidence) {
  return prepareSynthesis(docs, evidence).user;
}

module.exports = { prepareSynthesis, FIELDS, EXTRACT_SYSTEM, SYNTH_SYSTEM, buildExtractUser, buildSynthUser, selectKeyPages, MAX_CHARS_PER_DOC, MAX_SYNTH_CHARS };
