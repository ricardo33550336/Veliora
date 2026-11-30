// 统一的转义工具（可被单测直接加载，见 test/escape.test.mjs）
//
// 为什么单独成文件：同一份转义逻辑要服务两类上下文，混用会出真事故——
//   HTML 模板串（innerHTML）→ esc()：& 必须变成 &amp;
//   属性赋值（element.style.backgroundImage = 'url("…")'）→ cssUrl()：& 绝不能动
// 上一版把 CSS url() 也套了 esc()，URL 里出现 &amp; 导致服务端读不到 t 参数 → 401。
(function () {
    'use strict';

    // HTML 文本 / 属性上下文：5 个字符全转义（漏 < > ' 就等于留了注入点）
    function esc(s) {
        return String(s == null ? '' : s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }

    // CSS url("…") 上下文：只转义反斜杠和双引号，保留 & 原样（不是 HTML）
    function cssUrl(s) {
        return String(s == null ? '' : s)
            .replace(/\\/g, '\\\\')
            .replace(/"/g, '\\"');
    }

    if (typeof window !== 'undefined') {
        window.VelioraEscape = { esc: esc, cssUrl: cssUrl };
    }
    if (typeof module !== 'undefined' && module.exports) {
        module.exports = { esc: esc, cssUrl: cssUrl };
    }
})();
