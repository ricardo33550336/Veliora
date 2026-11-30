// 清晰度启发式（从 vod_remarks 自由文本里猜）—— 纯函数，可单测
//
// 注意：这是不可靠的启发式。很多源的备注只有「更新至12集」，猜不出清晰度；
// 命中才显示，猜不出就不显示。可靠做法（探测 m3u8 主播放列表的 RESOLUTION）见 TODO.md。
(function () {
    'use strict';

    const QUALITY_ORDER = ['4K', '1080P', '720P', '480P'];
    const QUALITY_RULES = [
        { re: /2160[pP]|\b4K\b|\bUHD\b|超高清/, label: '4K' },
        { re: /1080[pP]|\bFHD\b|全高清|蓝光|Blu-?Ray|\bBD\b|超清/, label: '1080P' },
        { re: /720[pP]|\bHD\b|高清/, label: '720P' },
        { re: /480[pP]|标清/, label: '480P' },
    ];

    function extractQuality(remarks) {
        const s = String(remarks == null ? '' : remarks);
        if (!s) return '';
        for (const r of QUALITY_RULES) if (r.re.test(s)) return r.label;
        return '';
    }

    // 同一部片多个源时，取最高的那个清晰度做徽章
    function bestQualityOf(items) {
        const list = items || [];
        for (const label of QUALITY_ORDER) {
            if (list.some(it => extractQuality(it && it.vod_remarks) === label)) return label;
        }
        return '';
    }

    const api = { QUALITY_ORDER: QUALITY_ORDER, extractQuality: extractQuality, bestQualityOf: bestQualityOf };
    if (typeof window !== 'undefined') window.VelioraQuality = api;
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
