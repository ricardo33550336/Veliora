// 采集源健康分（越小越好）—— 纯函数，可单测
//
// 记录格式：{ ts: 体检时间, ok: 是否连通, ms: 响应毫秒 }
// 返回：null = 没体检过或已过期（不显示徽章）；Infinity = 连通失败（源不可用）；数字 = 毫秒
(function () {
    'use strict';

    const STALE_MS = 7 * 24 * 60 * 60 * 1000;   // 超过 7 天视为过期

    function isStale(rec, now, staleMs) {
        if (!rec) return true;
        return (now - (rec.ts || 0)) > (staleMs == null ? STALE_MS : staleMs);
    }

    function score(rec, now, staleMs) {
        if (isStale(rec, now, staleMs)) return null;
        return rec.ok ? (rec.ms || 0) : Infinity;
    }

    function badge(rec, now, staleMs) {
        if (isStale(rec, now, staleMs)) return '';
        if (!rec.ok) return ' ✘';
        const ms = rec.ms || 0;
        if (ms > 4000) return ' 慢';
        if (ms > 1500) return ' ' + (ms / 1000).toFixed(1) + 's';
        return ' 快';
    }

    const api = { STALE_MS: STALE_MS, isStale: isStale, score: score, badge: badge };
    if (typeof window !== 'undefined') window.VelioraHealth = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
