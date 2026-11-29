/*
 * 原句规范化与定位（服务端校验与浏览器端高亮共用同一份代码）。
 * 规范化规则（06-开发计划 第 3 节第 3 步）：去掉所有空白；全角字符转半角。
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TextMatch = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const INVISIBLE = /[\s 　​‌‍﻿]/;

  // 把一个 UTF-16 代码单元规范化，返回 '' 表示丢弃
  function normUnit(ch) {
    if (INVISIBLE.test(ch)) return '';
    const c = ch.charCodeAt(0);
    if (c >= 0xff01 && c <= 0xff5e) return String.fromCharCode(c - 0xfee0);
    return ch;
  }

  function normalize(s) {
    let out = '';
    const str = String(s == null ? '' : s);
    for (let i = 0; i < str.length; i++) out += normUnit(str[i]);
    return out;
  }

  // segments: 字符串数组（服务端为各页文字，浏览器端为某页的各文字块）
  // 返回规范化后的连接文本，以及每个规范化字符对应的 [段号, 段内偏移]
  function buildIndex(segments) {
    let text = '';
    const segOf = [];
    const offOf = [];
    for (let si = 0; si < segments.length; si++) {
      const s = String(segments[si] == null ? '' : segments[si]);
      for (let j = 0; j < s.length; j++) {
        const n = normUnit(s[j]);
        if (n) {
          text += n;
          segOf.push(si);
          offOf.push(j);
        }
      }
    }
    return { text, segOf, offOf };
  }

  function rangeFromIndex(index, pos, len) {
    const last = pos + len - 1;
    return {
      startSeg: index.segOf[pos],
      startOff: index.offOf[pos],
      endSeg: index.segOf[last],
      endOff: index.offOf[last] + 1 // 不含
    };
  }

  // 在 segments 中查找 quote；找不到返回 null
  function findInSegments(segments, quote, prebuiltIndex) {
    const q = normalize(quote);
    if (!q) return null;
    const index = prebuiltIndex || buildIndex(segments);
    const pos = index.text.indexOf(q);
    if (pos < 0) return null;
    return rangeFromIndex(index, pos, q.length);
  }

  // 浏览器端兜底：原句跨页时，只在当前页找最长的前缀（至少 minLen 个规范化字符）
  function findPrefixInSegments(segments, quote, minLen) {
    const q = normalize(quote);
    const index = buildIndex(segments);
    const min = Math.max(1, minLen || 8);
    for (let len = q.length; len >= min; len--) {
      const pos = index.text.indexOf(q.slice(0, len));
      if (pos >= 0) return rangeFromIndex(index, pos, len);
    }
    // 再试最长的后缀（原句从上一页开始的情况）
    for (let len = q.length - 1; len >= min; len--) {
      const pos = index.text.indexOf(q.slice(q.length - len));
      if (pos >= 0) return rangeFromIndex(index, pos, len);
    }
    return null;
  }

  return { normalize, buildIndex, findInSegments, findPrefixInSegments };
});
