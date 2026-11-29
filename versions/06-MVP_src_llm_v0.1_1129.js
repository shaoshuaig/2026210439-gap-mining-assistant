// 模型调用：Claude（@anthropic-ai/sdk）、OpenAI（openai），以及 LLM_PROVIDER=mock 的确定性假模型
const Anthropic = require('@anthropic-ai/sdk');
const OpenAI = require('openai');
const settingsStore = require('./settings');
const mock = require('./mock');

const MAX_TOKENS = 16000;

function isMock() {
  return String(process.env.LLM_PROVIDER || '').toLowerCase() === 'mock';
}

function activeConfig(s) {
  const st = s || settingsStore.load();
  if (isMock()) return { provider: 'mock', model: 'mock', apiKey: '', baseURL: '' };
  const p = st.provider === 'openai' ? 'openai' : 'claude';
  return Object.assign({ provider: p }, st[p]);
}

function claudeClient(cfg, opts) {
  const o = { apiKey: cfg.apiKey, timeout: (opts && opts.timeout) || 10 * 60 * 1000, maxRetries: opts && opts.maxRetries != null ? opts.maxRetries : 2 };
  if (cfg.baseURL) o.baseURL = cfg.baseURL;
  return new Anthropic(o);
}

function openaiClient(cfg, opts) {
  const o = { apiKey: cfg.apiKey, timeout: (opts && opts.timeout) || 10 * 60 * 1000, maxRetries: opts && opts.maxRetries != null ? opts.maxRetries : 2 };
  if (cfg.baseURL) o.baseURL = cfg.baseURL;
  return new OpenAI(o);
}

// 一次原始调用，返回 { text, usage: {input, output} }
async function rawCall(cfg, system, user) {
  if (cfg.provider === 'claude') {
    const client = claudeClient(cfg);
    const resp = await client.messages.create({
      model: cfg.model,
      max_tokens: MAX_TOKENS,
      system,
      messages: [{ role: 'user', content: user }],
      output_config: { effort: 'medium' }
    });
    const text = (resp.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    const u = resp.usage || {};
    return {
      text,
      stopReason: resp.stop_reason,
      usage: { input: (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0), output: u.output_tokens || 0 }
    };
  }
  if (cfg.provider === 'openai') {
    const client = openaiClient(cfg);
    const resp = await client.chat.completions.create({
      model: cfg.model,
      max_completion_tokens: MAX_TOKENS,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    });
    const text = (resp.choices && resp.choices[0] && resp.choices[0].message && resp.choices[0].message.content) || '';
    const u = resp.usage || {};
    return { text, usage: { input: u.prompt_tokens || 0, output: u.completion_tokens || 0 } };
  }
  throw new Error('未知的服务商');
}

function parseJSON(text) {
  let t = String(text || '').trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('模型没有返回 JSON');
  return JSON.parse(t.slice(a, b + 1));
}

/**
 * 调用模型并解析 JSON，结构校验失败时重试 1 次。
 * task: { kind: 'extract'|'synth', system, user, validate(data) -> 错误信息或 null, mockInput }
 * 返回 { data, usage: {input, output}, model }
 */
async function callJSON(task, onUsage) {
  const cfg = activeConfig();
  if (cfg.provider === 'mock') {
    const r = await mock.run(task.kind, task.mockInput);
    const err = task.validate(r.data);
    if (err) throw new Error('模拟模型输出格式错误：' + err);
    if (onUsage) onUsage(r.usage, 'mock');
    return { data: r.data, usage: r.usage, model: 'mock' };
  }
  if (!cfg.apiKey) throw new Error('还没有填写 API key，请先到设置页填写');
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await rawCall(cfg, task.system, task.user);
    } catch (e) {
      throw new Error(friendlyError(e, cfg));
    }
    if (onUsage) onUsage(r.usage, cfg.model);
    try {
      const data = parseJSON(r.text);
      const err = task.validate(data);
      if (err) throw new Error(err);
      return { data, usage: r.usage, model: cfg.model };
    } catch (e) {
      lastErr = new Error('模型输出无法解析' + (r.stopReason === 'max_tokens' ? '（输出被截断）' : '') + '：' + e.message);
    }
  }
  throw lastErr;
}

const PROVIDER_NAME = { claude: 'Claude', openai: 'OpenAI', mock: '模拟模型' };

// 把 SDK 错误翻译成明确的中文提示（清单 C4）
function friendlyError(e, cfg) {
  const name = PROVIDER_NAME[cfg.provider] || cfg.provider;
  const status = e && e.status;
  let msg;
  if (status === 401 || status === 403) msg = `${name} 拒绝了请求：API key 无效或没有权限，请到设置页检查 key`;
  else if (status === 404) msg = `${name} 返回 404：模型名「${cfg.model}」不存在，或 API 地址填写有误`;
  else if (status === 429) msg = `${name} 返回 429：请求太频繁或账户额度不足，请稍后重试`;
  else if (status === 400) msg = `${name} 返回 400：请求参数被拒绝（${(e && e.message) || ''}），请检查模型名`;
  else if (status && status >= 500) msg = `${name} 服务端出错（${status}），请稍后重试`;
  else if (e && (e.name === 'APIConnectionTimeoutError' || /timed? ?out/i.test(e.message || ''))) msg = `连接 ${name} 超时：请检查网络或代理；国内网络通常需要在「API 地址」里填写可用的代理地址`;
  else if (e && (e.name === 'APIConnectionError' || /connect|ENOTFOUND|ECONNREFUSED|ECONNRESET|fetch failed|network/i.test(e.message || ''))) msg = `连不上 ${name}：请检查网络或代理；国内网络通常需要在「API 地址」里填写可用的代理地址`;
  else msg = `${name} 调用失败：${(e && e.message) || '未知错误'}`;
  return settingsStore.scrub(msg);
}

// 设置页的连通性测试
async function testConnection(cfgIn) {
  const cfg = Object.assign({}, cfgIn);
  if (!cfg.apiKey) return { ok: false, message: '还没有填写 API key' };
  if (!cfg.model) return { ok: false, message: '还没有填写模型名' };
  try {
    if (cfg.provider === 'claude') {
      const client = claudeClient(cfg, { timeout: 30000, maxRetries: 0 });
      await client.messages.create({ model: cfg.model, max_tokens: 16, messages: [{ role: 'user', content: '请回复：好' }] });
    } else {
      const client = openaiClient(cfg, { timeout: 30000, maxRetries: 0 });
      await client.chat.completions.create({ model: cfg.model, max_completion_tokens: 16, messages: [{ role: 'user', content: '请回复：好' }] });
    }
    return { ok: true, message: `已连通 ${PROVIDER_NAME[cfg.provider]}，模型「${cfg.model}」可用` };
  } catch (e) {
    return { ok: false, message: friendlyError(e, cfg) };
  }
}

module.exports = { callJSON, testConnection, activeConfig, isMock, parseJSON };
