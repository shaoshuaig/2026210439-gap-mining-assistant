// 原句校验（06-开发计划 第 3 节第 3 步；清单 Q2）：规范化后在该文献全文中做子串查找，找不到就丢弃
const { normalize, buildIndex } = require('../public/js/textmatch.js');

const MIN_QUOTE_CHARS = 8; // 规范化后过短的原句不认（防止只靠几个字凑巧匹配）

// 为一篇文献建立校验索引（各页文字作为分段）
function indexDoc(pages) {
  return buildIndex(pages);
}

// 返回 { ok, page }；page 为原句起始字符所在的实际页码（从 1 开始）
function verifyQuote(index, quote) {
  const q = normalize(quote);
  if (q.length < MIN_QUOTE_CHARS) return { ok: false };
  const pos = index.text.indexOf(q);
  if (pos < 0) return { ok: false };
  return { ok: true, page: index.segOf[pos] + 1 };
}

module.exports = { indexDoc, verifyQuote, MIN_QUOTE_CHARS };
