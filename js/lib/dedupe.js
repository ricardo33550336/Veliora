// 多源搜索结果的合并去重与排序 —— 纯函数，可单测
//
// 源的 wd= 是模糊匹配，会带回一堆沾边条目（「庆余年」能带回「庆余年 第二季」、
// 「庆余年传」……）。纯按片名字典序排会把正主埋在中间，所以按「与关键词的贴合度」排。
(function () {
    'use strict';

    // 同源同 vod_id 视为同一条
    function resultKey(item) {
        const it = item || {};
        return (it.source_code || '') + '|' + (it.vod_id || it.vod_name || '');
    }

    // 贴合度：完全相等 0 < 前缀 1 < 包含 2 < 其他 3
    function relevance(item, keyword) {
        const kw = String(keyword == null ? '' : keyword).toLowerCase();
        const name = String((item && item.vod_name) || '').toLowerCase();
        if (!kw) return 3;
        if (name === kw) return 0;
        if (name.startsWith(kw)) return 1;
        if (name.includes(kw)) return 2;
        return 3;
    }

    function mergeResults(lists, keyword) {
        const seen = new Set();
        const all = [];
        (lists || []).flat().forEach((item) => {
            const k = resultKey(item);
            if (seen.has(k)) return;
            seen.add(k);
            all.push(item);
        });
        all.sort((a, b) =>
            relevance(a, keyword) - relevance(b, keyword) ||
            String((a && a.vod_name) || '').localeCompare(String((b && b.vod_name) || '')) ||
            String((a && a.source_name) || '').localeCompare(String((b && b.source_name) || '')));
        return all;
    }

    const api = { resultKey: resultKey, relevance: relevance, mergeResults: mergeResults };
    if (typeof window !== 'undefined') window.VelioraDedupe = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
