// 设置（服务商、key、模型名、API 地址）只保存在本机 data/settings.json，key 不返回明文
const fs = require('fs');
const path = require('path');

const DATA_DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DATA_DIR, 'settings.json');

const DEFAULTS = {
  provider: 'claude',
  claude: { apiKey: '', model: 'claude-opus-5-5', baseURL: '' },
  openai: { apiKey: '', model: 'gpt-5', baseURL: '' }
};

function load() {
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (_) { saved = {}; }
  return {
    provider: saved.provider === 'openai' ? 'openai' : 'claude',
    claude: Object.assign({}, DEFAULTS.claude, saved.claude || {}),
    openai: Object.assign({}, DEFAULTS.openai, saved.openai || {})
  };
}

function save(s) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(s, null, 2), { encoding: 'utf8', mode: 0o600 });
}

function mask(key) {
  if (!key) return '';
  if (key.length <= 8) return '****';
  return key.slice(0, 3) + '****' + key.slice(-4);
}

// 返回给前端的版本：key 只给掩码
function publicView(s) {
  const one = (p) => ({ model: p.model, baseURL: p.baseURL, hasKey: !!p.apiKey, keyMasked: mask(p.apiKey) });
  return { provider: s.provider, claude: one(s.claude), openai: one(s.openai) };
}

// 合并前端提交的设置；apiKey 为空或等于掩码时保留原值
function merge(current, body) {
  const next = JSON.parse(JSON.stringify(current));
  if (body && (body.provider === 'claude' || body.provider === 'openai')) next.provider = body.provider;
  for (const p of ['claude', 'openai']) {
    const b = body && body[p];
    if (!b || typeof b !== 'object') continue;
    if (typeof b.model === 'string' && b.model.trim()) next[p].model = b.model.trim();
    if (typeof b.baseURL === 'string') next[p].baseURL = b.baseURL.trim();
    if (typeof b.apiKey === 'string') {
      const k = b.apiKey.trim();
      if (k && k !== mask(current[p].apiKey)) next[p].apiKey = k;
    }
    if (b.clearKey === true) next[p].apiKey = '';
  }
  return next;
}

// 从任意文本中抹掉 key（防止错误信息里带出 key）
function scrub(text, s) {
  let out = String(text == null ? '' : text);
  const st = s || load();
  for (const k of [st.claude.apiKey, st.openai.apiKey]) {
    if (k && k.length >= 6) out = out.split(k).join('****');
  }
  return out;
}

module.exports = { load, save, publicView, merge, scrub, DATA_DIR };
