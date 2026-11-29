// PDF 侧栏：打开文献、跳到页码、高亮原句（清单 Q1；AC-12）。pdf.js 从本机 node_modules 提供
import * as pdfjsLib from '/pdfjs/build/pdf.mjs';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/build/pdf.worker.mjs';

const $ = (id) => document.getElementById(id);
const panel = $('pdf-panel');
const box = $('pdf-page-box');
const scroller = $('pdf-scroll');
const docCache = new Map();
const state = { doc: null, url: '', page: 1, quote: '', name: '', token: 0 };

function loadDoc(url) {
  if (!docCache.has(url)) {
    docCache.set(url, pdfjsLib.getDocument({
      url,
      cMapUrl: '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: '/pdfjs/standard_fonts/',
      wasmUrl: '/pdfjs/wasm/'
    }).promise);
  }
  return docCache.get(url);
}

// 把文字层中 [start, end) 范围内的文字包进 <mark>
function markRange(textDivs, range) {
  const marks = [];
  for (let i = range.startSeg; i <= range.endSeg; i++) {
    const div = textDivs[i];
    if (!div) continue;
    const text = div.textContent;
    const a = i === range.startSeg ? range.startOff : 0;
    const b = i === range.endSeg ? range.endOff : text.length;
    if (b <= a) continue;
    div.textContent = '';
    if (a > 0) div.appendChild(document.createTextNode(text.slice(0, a)));
    const m = document.createElement('mark');
    m.className = 'ev-hl';
    m.textContent = text.slice(a, b);
    div.appendChild(m);
    if (b < text.length) div.appendChild(document.createTextNode(text.slice(b)));
    marks.push(m);
  }
  return marks;
}

async function renderPage(pageNum, quote) {
  const token = ++state.token;
  const doc = state.doc;
  pageNum = Math.max(1, Math.min(doc.numPages, pageNum));
  state.page = pageNum;
  $('pdf-page').textContent = `第 ${pageNum} / ${doc.numPages} 页`;
  const page = await doc.getPage(pageNum);
  if (token !== state.token) return;
  const width = Math.max(300, scroller.clientWidth - 28);
  const scale = width / page.getViewport({ scale: 1 }).width;
  const viewport = page.getViewport({ scale });
  const ratio = window.devicePixelRatio || 1;

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = Math.floor(viewport.width) + 'px';
  canvas.style.height = Math.floor(viewport.height) + 'px';
  const layer = document.createElement('div');
  layer.className = 'textLayer';

  box.innerHTML = '';
  box.style.width = Math.floor(viewport.width) + 'px';
  box.style.height = Math.floor(viewport.height) + 'px';
  box.style.setProperty('--scale-factor', String(scale));
  box.style.setProperty('--total-scale-factor', String(scale));
  box.appendChild(canvas);
  box.appendChild(layer);

  await page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: ratio !== 1 ? [ratio, 0, 0, ratio, 0, 0] : null }).promise;
  if (token !== state.token) return;
  const textContent = await page.getTextContent();
  const tl = new pdfjsLib.TextLayer({ textContentSource: textContent, container: layer, viewport });
  await tl.render();
  if (token !== state.token) return;

  const qBox = $('pdf-quote');
  if (!quote) { qBox.textContent = ''; qBox.classList.remove('warn'); return; }
  const segs = tl.textContentItemsStr;
  let range = window.TextMatch.findInSegments(segs, quote);
  let partial = false;
  if (!range) { range = window.TextMatch.findPrefixInSegments(segs, quote, 8); partial = !!range; }
  if (range) {
    const marks = markRange(tl.textDivs, range);
    if (marks[0]) marks[0].scrollIntoView({ block: 'center' });
    qBox.textContent = (partial ? '原句跨页，已高亮本页部分：' : '已高亮：') + quote;
    qBox.classList.remove('warn');
  } else {
    qBox.textContent = '本页未能定位到这句话：' + quote;
    qBox.classList.add('warn');
  }
}

async function open({ batchId, fileId, name, page, quote }) {
  panel.classList.remove('hidden');
  document.body.classList.add('pdf-open');
  $('pdf-title').textContent = name || '';
  const url = `/api/batches/${batchId}/files/${fileId}/pdf`;
  try {
    if (state.url !== url) { state.doc = await loadDoc(url); state.url = url; }
    state.quote = quote || '';
    state.name = name || '';
    await renderPage(page || 1, state.quote);
  } catch (e) {
    $('pdf-quote').textContent = '打开 PDF 失败：' + (e && e.message ? e.message : '未知错误');
    $('pdf-quote').classList.add('warn');
  }
}

$('pdf-prev').addEventListener('click', () => state.doc && renderPage(state.page - 1, ''));
$('pdf-next').addEventListener('click', () => state.doc && renderPage(state.page + 1, ''));
$('pdf-close').addEventListener('click', () => { panel.classList.add('hidden'); document.body.classList.remove('pdf-open'); });

window.PdfViewer = { open };
