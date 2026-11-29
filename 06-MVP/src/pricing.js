// 费用估算（单位：美元 / 百万 token，输入/输出）。Claude 为官方价格（AC-25）；OpenAI 为参考价，可按官网修改此表。
const USD_TO_CNY = 7.2;

const PRICES = [
  { match: /opus/i, input: 4, output: 20 },
  { match: /sonnet/i, input: 2, output: 10 },
  { match: /haiku/i, input: 0.1, output: 0.5 },
  { match: /mini|nano/i, input: 0.4, output: 1.6 },
  { match: /gpt-5|gpt-4\.1|gpt-4o|o\d/i, input: 1.25, output: 10 }
];
const FALLBACK = { input: 5, output: 25 };

function priceOf(model) {
  for (const p of PRICES) if (p.match.test(model || '')) return p;
  return FALLBACK;
}

function costCNY(model, inputTokens, outputTokens) {
  const p = priceOf(model);
  const usd = (inputTokens * p.input + outputTokens * p.output) / 1e6;
  return Math.round(usd * USD_TO_CNY * 100) / 100;
}

// 粗略估算 token：中日韩字符约 1 字 1 token，其它字符约 4 字符 1 token
function estimateTokens(text) {
  const s = String(text || '');
  const cjk = (s.match(/[㐀-鿿豈-﫿]/g) || []).length;
  return Math.ceil(cjk + (s.length - cjk) / 4);
}

module.exports = { costCNY, estimateTokens, priceOf, USD_TO_CNY };
