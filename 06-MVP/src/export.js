// 导出 Markdown 与 Word（清单 O5）。只包含未标为「存疑」的缺口和选题；不包含任何设置信息或 key
const docx = require('docx');
const { byKey } = require('../public/js/gaptypes.js');
const { FIELDS } = require('./prompts');

function collect(b) {
  const r = b.results || { gaps: [], topics: [], evidence: [] };
  const keep = (x) => b.marks[x.id] !== 'doubt';
  const evById = new Map((r.evidence || []).map((e) => [e.id, e]));
  const gaps = r.gaps.filter(keep);
  const topics = r.topics.filter(keep);
  const gapById = new Map(r.gaps.map((g) => [g.id, g]));
  const docs = b.files.filter((f) => f.status === 'done' && f.card);
  return { r, gaps, topics, evById, gapById, docs };
}

// 选题的关联缺口（AC-30）：存疑缺口不导出，选题照常导出并注明「关联缺口 Gx 已标存疑」
function gapLines(b, t, gapById) {
  const isDoubt = (id) => b.marks[id] === 'doubt';
  const ok = t.gap_ids.filter((id) => !isDoubt(id));
  const lines = [];
  if (ok.length) lines.push(`关联缺口：${ok.map((id) => `${id} ${gapById.get(id) ? gapById.get(id).title : ''}`).join('；')}`);
  t.gap_ids.filter(isDoubt).forEach((id) => lines.push(`注：关联缺口 ${id} 已标存疑（该缺口未导出）`));
  return lines;
}

function evLine(e) {
  let s = `「${e.quote}」——《${e.docName}》第 ${e.page} 页`;
  if (e.quote_zh) s += `（中文释义：${e.quote_zh}）`;
  return s;
}

function noticeText(r) {
  if (r.notice === 'single_doc') return '未找到证据充分的缺口。至少需要 2 篇文献，才能找出有跨篇证据的缺口。';
  if (r.notice === 'no_gaps') return '未找到证据充分的缺口。';
  if (r.notice === 'synth_failed') return '跨篇综合失败，未生成缺口和选题。';
  return '';
}

function toMarkdown(b) {
  const { r, gaps, topics, evById, gapById, docs } = collect(b);
  const L = [];
  L.push('# 文献缺口与选题报告', '');
  L.push(`导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}；文献 ${docs.length} 篇。标为「存疑」的条目未导出。`, '');
  L.push('## 一、候选选题', '');
  if (!topics.length) L.push(noticeText(r) || '没有可导出的选题。', '');
  topics.forEach((t, i) => {
    L.push(`### 选题 ${i + 1}：${t.title}`, '');
    L.push(`- 研究问题：${t.research_question}`, `- 建议方法：${t.method}`, `- 可用数据与可得性：${t.data}`, `- 新颖性说明：${t.novelty}`);
    gapLines(b, t, gapById).forEach((x) => L.push(`- ${x}`));
    L.push('');
  });
  L.push('## 二、研究缺口', '');
  if (!gaps.length) L.push(noticeText(r) || '没有可导出的缺口。', '');
  gaps.forEach((g) => {
    L.push(`### ${g.id}【${byKey[g.type].name}】${g.title}`, '');
    if (g.description) L.push(g.description, '');
    L.push('证据：');
    g.evidence_ids.forEach((id) => { const e = evById.get(id); if (e) L.push(`- ${evLine(e)}`); });
    L.push('');
  });
  L.push('## 三、逐篇证据表', '');
  docs.forEach((f) => {
    L.push(`### ${f.name}`, '');
    FIELDS.forEach((fd) => {
      const items = f.card.fields[fd.key] || [];
      L.push(`**${fd.name}**`, '');
      if (!items.length) L.push('- （无可核实的原句）');
      items.forEach((it) => L.push(`- ${it.summary}：${evLine(Object.assign({ docName: f.name }, it))}`));
      L.push('');
    });
  });
  return L.join('\n');
}

async function toDocx(b) {
  const { r, gaps, topics, evById, gapById, docs } = collect(b);
  const { Document, Packer, Paragraph, TextRun, HeadingLevel } = docx;
  const P = (text, opts) => new Paragraph(Object.assign({ children: [new TextRun(text)] }, opts || {}));
  const H = (text, level) => new Paragraph({ text, heading: level });
  const bullet = (text) => new Paragraph({ children: [new TextRun(text)], bullet: { level: 0 } });
  const kids = [];
  kids.push(new Paragraph({ text: '文献缺口与选题报告', heading: HeadingLevel.TITLE }));
  kids.push(P(`导出时间：${new Date().toLocaleString('zh-CN', { hour12: false })}；文献 ${docs.length} 篇。标为「存疑」的条目未导出。`));
  kids.push(H('一、候选选题', HeadingLevel.HEADING_1));
  if (!topics.length) kids.push(P(noticeText(r) || '没有可导出的选题。'));
  topics.forEach((t, i) => {
    kids.push(H(`选题 ${i + 1}：${t.title}`, HeadingLevel.HEADING_2));
    kids.push(bullet(`研究问题：${t.research_question}`), bullet(`建议方法：${t.method}`), bullet(`可用数据与可得性：${t.data}`), bullet(`新颖性说明：${t.novelty}`));
    gapLines(b, t, gapById).forEach((x) => kids.push(bullet(x)));
  });
  kids.push(H('二、研究缺口', HeadingLevel.HEADING_1));
  if (!gaps.length) kids.push(P(noticeText(r) || '没有可导出的缺口。'));
  gaps.forEach((g) => {
    kids.push(H(`${g.id}【${byKey[g.type].name}】${g.title}`, HeadingLevel.HEADING_2));
    if (g.description) kids.push(P(g.description));
    kids.push(P('证据：'));
    g.evidence_ids.forEach((id) => { const e = evById.get(id); if (e) kids.push(bullet(evLine(e))); });
  });
  kids.push(H('三、逐篇证据表', HeadingLevel.HEADING_1));
  docs.forEach((f) => {
    kids.push(H(f.name, HeadingLevel.HEADING_2));
    FIELDS.forEach((fd) => {
      const items = f.card.fields[fd.key] || [];
      kids.push(new Paragraph({ children: [new TextRun({ text: fd.name, bold: true })] }));
      if (!items.length) kids.push(bullet('（无可核实的原句）'));
      items.forEach((it) => kids.push(bullet(`${it.summary}：${evLine(Object.assign({ docName: f.name }, it))}`)));
    });
  });
  const doc = new Document({ creator: 'AI 缺口挖掘助手', title: '文献缺口与选题报告', sections: [{ children: kids }] });
  return Packer.toBuffer(doc);
}

module.exports = { toMarkdown, toDocx };
