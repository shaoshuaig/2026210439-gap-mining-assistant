/* 7 类缺口及白话解释（清单 O1；说明书 §6；AC-21）。前后端共用。 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GapTypes = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const GAP_TYPES = [
    { key: 'theory', name: '理论视角', plain: '现有研究大多用同一套理论解释问题，换一个理论角度可能看到新的东西。' },
    { key: 'method', name: '研究方法', plain: '大家用的研究方法比较单一或有短板，换一种方法能把问题研究得更扎实。' },
    { key: 'data', name: '数据与测度', plain: '现有数据不够新、不够细，或者关键概念怎么衡量还有争议。' },
    { key: 'context', name: '研究情境（地区、行业、人群）', plain: '结论只在某些地区、行业或人群里验证过，换个场景不一定成立。' },
    { key: 'contradiction', name: '结论矛盾', plain: '不同文献对同一个问题得出了相反或不一致的结论，需要有人解释为什么。' },
    { key: 'object', name: '研究对象空白', plain: '某类对象（比如某种企业、岗位或技术）几乎还没有人专门研究过。' },
    { key: 'practice', name: '管理实践问题', plain: '行业或企业里有真实存在的问题，但现有研究还没有回应。' }
  ];
  const byKey = {};
  GAP_TYPES.forEach(function (t) { byKey[t.key] = t; });
  return { GAP_TYPES: GAP_TYPES, byKey: byKey, keys: GAP_TYPES.map(function (t) { return t.key; }) };
});
