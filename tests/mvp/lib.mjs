// Test 自建工具：启动/停止服务、调用接口、独立的 PDF 文本校验（不调用 06-MVP 的 textmatch/verify）
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const ROOT = '/Users/shaoshuai/Documents/paper';
export const MVP = process.env.TEST_MVP_DIR || path.join(ROOT, '06-MVP'); // v0.2 复测：可指向冻结副本
export const SAMPLE_DIR = path.join(ROOT, 'ziliao', '样例PDF');
export const FIX = path.join(ROOT, 'tests', 'mvp', 'fixtures');
export const OUT = path.join(ROOT, 'tests', 'mvp', 'out');
fs.mkdirSync(OUT, { recursive: true });

export const PORT = Number(process.env.TEST_PORT || 3917);
export const BASE = `http://127.0.0.1:${PORT}`;

// ---------- 服务 ----------
export async function startServer(env = {}) {
  const child = spawn('node', ['server.js'], {
    cwd: MVP, env: Object.assign({}, process.env, { PORT: String(PORT) }, env), stdio: ['ignore', 'pipe', 'pipe']
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    try { const r = await fetch(BASE + '/'); if (r.ok) return { child, log: () => log }; } catch (_) {}
  }
  child.kill();
  throw new Error('服务未能启动：' + log);
}
export async function stopServer(s) {
  if (!s || s.child.exitCode != null) return;
  s.child.kill('SIGTERM');
  await new Promise((r) => { s.child.once('exit', r); setTimeout(r, 3000); });
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function api(method, url, body) {
  const opt = { method, headers: {} };
  if (body instanceof FormData) opt.body = body;
  else if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
  const r = await fetch(BASE + url, opt);
  const ct = r.headers.get('content-type') || '';
  const data = ct.includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer());
  return { status: r.status, data, headers: r.headers };
}

export function form(paths) {
  const fd = new FormData();
  for (const p of paths) fd.append('files', new Blob([fs.readFileSync(p)]), path.basename(p));
  return fd;
}

export async function waitDone(batchId, onPoll, timeoutMs = 15 * 60 * 1000, interval = 50) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const r = await api('GET', `/api/batches/${batchId}`);
    if (onPoll) onPoll(r.data);
    if (r.data.stage === 'done') return r.data;
    await sleep(interval);
  }
  throw new Error('等待超时');
}

// ---------- 独立校验 ----------
// 规范化：去掉所有空白（含全角空格、零宽字符），全角 ASCII（U+FF01–FF5E）转半角
export function norm(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    if (/\s/u.test(ch) || ch === '​' || ch === '‌' || ch === '‍' || ch === '﻿' || ch === '　') continue;
    const c = ch.codePointAt(0);
    out += (c >= 0xFF01 && c <= 0xFF5E) ? String.fromCodePoint(c - 0xFEE0) : ch;
  }
  return out;
}

let pdfjsP = null;
function pdfjs() {
  // 只借用 pdfjs-dist 作为 PDF 解析库；文字拼接、规范化、查找均为本文件自写
  const dir = path.join(MVP, 'node_modules', 'pdfjs-dist');
  if (!pdfjsP) pdfjsP = import(pathToFileURL(path.join(dir, 'legacy/build/pdf.mjs')).href);
  return pdfjsP;
}
const docCache = new Map();
export async function indepDoc(file) {
  if (docCache.has(file)) return docCache.get(file);
  const lib = await pdfjs();
  const dir = path.join(MVP, 'node_modules', 'pdfjs-dist');
  const task = lib.getDocument({ data: new Uint8Array(fs.readFileSync(file)), cMapUrl: path.join(dir, 'cmaps') + '/', cMapPacked: true, standardFontDataUrl: path.join(dir, 'standard_fonts') + '/', verbosity: 0 });
  const doc = await task.promise;
  const pageNorm = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const tc = await (await doc.getPage(i)).getTextContent();
    pageNorm.push(norm(tc.items.map((it) => it.str || '').join('')));
  }
  await task.destroy();
  const starts = []; let acc = '';
  for (const p of pageNorm) { starts.push(acc.length); acc += p; }
  const d = { pageNorm, full: acc, starts, numPages: pageNorm.length };
  docCache.set(file, d);
  return d;
}
// 返回 { found, page }：page 为规范化后起始字符所在页（1 起）
export function locate(d, quote) {
  const q = norm(quote);
  if (!q) return { found: false };
  const pos = d.full.indexOf(q);
  if (pos < 0) return { found: false };
  let page = 1;
  for (let i = 0; i < d.starts.length; i++) if (d.starts[i] <= pos) page = i + 1;
  return { found: true, page };
}

// 批次文件名 → 本地 PDF 路径（样例文献 / fixtures / 上传时的原路径映射）
export function pathResolver(extra = {}) {
  return (name) => extra[name] || (fs.existsSync(path.join(SAMPLE_DIR, name)) ? path.join(SAMPLE_DIR, name) : path.join(FIX, name));
}

// 从结果接口收集所有展示的原句：证据表（card）+ results.evidence
export function shownQuotes(batch) {
  const list = [];
  for (const f of batch.files) {
    if (!f.card) continue;
    for (const [field, items] of Object.entries(f.card.fields)) for (const it of items) list.push({ src: 'card', doc: f.name, field, quote: it.quote, page: it.page });
  }
  for (const e of (batch.results?.evidence || [])) list.push({ src: 'evidence', doc: e.docName, field: e.field, quote: e.quote, page: e.page });
  return list;
}

// 从导出文本中抽取「原句」——《文献》第 N 页
export function exportQuotes(text) {
  // 逐行匹配：「原句」——《文献》第 N 页（原句不跨行；取该行最后一个 」——《 作为原句结束）
  const out = [];
  for (const line of text.split('\n')) {
    const m = line.match(/「(.*)」——《([^》]+)》第 (\d+) 页/);
    if (m) out.push({ quote: m[1], doc: m[2], page: Number(m[3]) });
  }
  return out;
}

export function docxText(file) {
  const xml = execFileSync('unzip', ['-p', file, 'word/document.xml'], { maxBuffer: 200 * 1024 * 1024 }).toString('utf8');
  // 每个段落一行，拼接 <w:t> 文本
  return xml.split(/<\/w:p>/).map((p) => (p.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) || []).map((t) => t.replace(/<[^>]+>/g, '')).join(''))
    .join('\n').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

export async function checkQuotes(items, resolve) {
  const bad = []; let ok = 0;
  for (const it of items) {
    const d = await indepDoc(resolve(it.doc));
    const r = locate(d, it.quote);
    if (!r.found) bad.push(Object.assign({ why: 'not_found' }, it));
    else if (r.page !== it.page) bad.push(Object.assign({ why: `page ${it.page} != indep ${r.page}` }, it));
    else ok++;
  }
  return { total: items.length, ok, bad };
}

// 结果结构检查（AC-09、AC-10）
export const GAP_KEYS = ['theory', 'method', 'data', 'context', 'contradiction', 'object', 'practice'];
export function checkGapsTopics(batch) {
  const r = batch.results; const issues = [];
  const ev = new Map(r.evidence.map((e) => [e.id, e]));
  for (const g of r.gaps) {
    if (!GAP_KEYS.includes(g.type)) issues.push(`${g.id} 类型非法 ${g.type}`);
    const docs = new Set(g.evidence_ids.filter((id) => ev.has(id)).map((id) => ev.get(id).docId));
    if (g.evidence_ids.some((id) => !ev.has(id))) issues.push(`${g.id} 引用不存在证据`);
    if (docs.size < 2) issues.push(`${g.id} 证据只来自 ${docs.size} 篇`);
  }
  const gids = new Set(r.gaps.map((g) => g.id));
  if (r.gaps.length) {
    if (r.topics.length < 3 || r.topics.length > 5) issues.push(`选题数 ${r.topics.length} 不在 3–5`);
  } else if (r.topics.length) issues.push('有效缺口为 0 却输出了选题');
  for (const t of r.topics) {
    for (const k of ['title', 'research_question', 'method', 'data', 'novelty']) if (!String(t[k] || '').trim()) issues.push(`${t.id} 缺 ${k}`);
    if (!t.gap_ids?.length || t.gap_ids.some((g) => !gids.has(g))) issues.push(`${t.id} 关联缺口无效`);
  }
  return issues;
}
