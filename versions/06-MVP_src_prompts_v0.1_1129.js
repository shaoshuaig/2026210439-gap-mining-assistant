// 提示词。要求模型只输出 JSON，服务端再做结构校验和原句校验。
const { GAP_TYPES } = require('../public/js/gaptypes.js');

const MAX_CHARS_PER_DOC = 120000; // 单篇发送给模型的最大字符数（控制费用与时长）

const FIELDS = [
  { key: 'research_question', name: '研究问题' },
  { key: 'data_sample', name: '数据与样本' },
  { key: 'method', name: '方法' },
  { key: 'findings', name: '主要结论' },
  { key: 'limitations', name: '局限或未来方向' },
  { key: 'context', name: '研究情境' }
];

const EXTRACT_SYSTEM = `你是工程管理领域（含技术管理、组织与人力资源、产业与劳动经济）的文献分析助手，服务对象是正在做学位论文选题的工程管理硕士（MEM）研究生。
你的任务：从一篇论文全文中抽取结构化的证据卡片。

硬性要求：
1. 只输出一个 JSON 对象，不要输出任何解释、Markdown 代码块标记或其它文字。
2. 每条证据的 "quote" 必须是从全文中逐字复制的一句或一段连续原文（10–150 字，英文 15–60 个单词），不得改写、翻译、拼接或省略中间内容；找不到合适原句就少给，不要编造。
3. "page" 是该原句所在的页码，全文中每页以【第N页】开头。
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
  let body = '';
  for (let i = 0; i < doc.pages.length; i++) {
    const chunk = `【第${i + 1}页】\n${doc.pages[i]}\n`;
    if (body.length + chunk.length > MAX_CHARS_PER_DOC) {
      body += `\n（篇幅所限，第${i + 1}页之后的内容未发送）\n`;
      break;
    }
    body += chunk;
  }
  return `文献名：${doc.name}\n\n全文：\n${body}\n\n请按要求只输出 JSON。`;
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

function buildSynthUser(docs, evidence) {
  const docLines = docs.map((d) => `${d.id}：${d.name}`).join('\n');
  const evLines = evidence.map((e) => `[${e.id}] 文献 ${e.docId} | ${e.fieldName} | 概括：${e.summary} | 原句：${e.quote}`).join('\n');
  return `本批文献：\n${docLines}\n\n已核实的证据：\n${evLines}\n\n请按要求只输出 JSON。`;
}

module.exports = { FIELDS, EXTRACT_SYSTEM, SYNTH_SYSTEM, buildExtractUser, buildSynthUser, MAX_CHARS_PER_DOC };
