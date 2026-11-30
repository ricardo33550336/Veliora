// 声明式事件绑定（替代内联 onclick= / onerror= / onload=）
//
// 为什么要有这个文件：CSP 收紧到 script-src 'self' 之后，任何内联事件属性都会被浏览器
// 直接拒绝执行（页面看着正常，按钮全哑）。把「谁调哪个函数、带什么参数」写进 data-* 属性，
// 由这里统一委托，就能同时做到：
//   1. 不需要 'unsafe-inline'；
//   2. 参数走 dataset（浏览器已经帮我们做过实体解码），不再有「转义后的标题又被拼进
//      JS 字符串」这类双重转义问题——douban.js 的标题以前就是这么坏的。
//
// 约定（写在 HTML 里的样子）：
//   <button data-action="playEpisode" data-index="3">        → window.playEpisode(3)
//   <form data-submit="handlePasswordSubmit">               → 提交时 preventDefault 再调用
//   <img data-img-error="hide">                             → 失败时隐藏自己、显示下一个 .fallback
//   <img data-img-error="remove">                           → 失败时移除自己并给父元素打 cover-error
//   <img data-img-error="src" data-img-fallback="…">        → 失败时换成兜底图
//   <img data-img-load="cover">                             → 加载成功给父元素打 cover-loaded
//   <a data-no-action>                                      → 点击不要冒泡到外层的 data-action
//
// 需要传参的动作在下面 ADAPTERS 里登记；无参动作直接用全局函数名。
(function () {
    'use strict';

    // 参数适配：HTML 里只写 data-*，这里转成原来的函数签名（不改动这些函数的公开签名，
    // 其它调用点仍然照旧）。
    const ADAPTERS = {
        playEpisode: el => window.playEpisode(Number(el.dataset.index)),
        switchToResource: el => window.switchToResource(el.dataset.sourceKey, el.dataset.vodId),
        playFromHistory: el => window.playFromHistory(
            el.dataset.url, el.dataset.title, Number(el.dataset.index) || 0, Number(el.dataset.position) || 0
        ),
        // 该函数内部会 decodeURIComponent，所以这里保持编码后再传
        deleteHistoryItem: el => window.deleteHistoryItem(encodeURIComponent(el.dataset.url || '')),
        fillAndSearchWithDouban: el => window.fillAndSearchWithDouban(el.dataset.title),
    };

    function run(name, el, event) {
        try {
            if (ADAPTERS[name]) {
                ADAPTERS[name](el, event);
                return;
            }
            const custom = window.VelioraActions && window.VelioraActions[name];
            const fn = typeof custom === 'function' ? custom : window[name];
            if (typeof fn === 'function') fn(el, event);
            else console.warn('[handlers] 未找到动作:', name);
        } catch (err) {
            console.error('[handlers] 动作执行失败:', name, err);
        }
    }

    // 内层元素若声明了 data-no-action（例如卡片里的外链），不要触发外层的动作
    function blocked(target, el) {
        const upTo = target.closest('[data-no-action]');
        return !!(upTo && el.contains(upTo));
    }

    document.addEventListener('click', function (event) {
        const el = event.target && event.target.closest ? event.target.closest('[data-action]') : null;
        if (!el || blocked(event.target, el)) return;
        run(el.dataset.action, el, event);
    });

    document.addEventListener('submit', function (event) {
        const el = event.target && event.target.closest ? event.target.closest('[data-submit]') : null;
        if (!el) return;
        event.preventDefault();
        run(el.dataset.submit, el, event);
    });

    // error 不冒泡，必须用捕获阶段
    document.addEventListener('error', function (event) {
        const img = event.target;
        if (!img || img.tagName !== 'IMG') return;
        const mode = img.dataset.imgError;
        if (!mode) return;

        if (mode === 'hide') {
            img.style.display = 'none';
            if (img.nextElementSibling) img.nextElementSibling.style.display = 'flex';
            if (img.parentElement) img.parentElement.classList.add('noimg');
            return;
        }

        if (mode === 'remove') {
            const parent = img.parentElement;
            img.remove();
            if (parent) {
                parent.classList.remove('has-cover');
                parent.classList.add('cover-error');
            }
            return;
        }

        if (mode === 'src') {
            const fallback = img.dataset.imgFallback || '';
            // 兜底图本身也失败时就别再换了，否则会无限循环
            if (!fallback || img.dataset.imgFallbackUsed === '1') {
                img.style.visibility = 'hidden';
                return;
            }
            img.dataset.imgFallbackUsed = '1';
            img.src = fallback;
            if (img.dataset.imgAddClass) {
                img.dataset.imgAddClass.split(/\s+/).filter(Boolean).forEach(c => img.classList.add(c));
            }
        }
    }, true);

    document.addEventListener('load', function (event) {
        const img = event.target;
        if (!img || img.tagName !== 'IMG') return;
        if (img.dataset.imgLoad === 'cover' && img.parentElement) {
            img.parentElement.classList.add('cover-loaded');
        }
    }, true);

    window.VelioraHandlers = { version: 1, actions: Object.keys(ADAPTERS) };
})();
