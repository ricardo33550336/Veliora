/* ==========================================================================
   Veliora 电视版 —— 遥控器交互层
   底层数据完全复用主项目：
     - 豆瓣推荐:  fetchDoubanData()          (js/douban.js)
     - 搜索/详情:  fetch('/api/search'|'/api/detail')  (js/api.js 拦截)
     - 代理鉴权:  window.ProxyAuth            (js/proxy-auth.js)
     - 密码校验:  isPasswordProtected / isPasswordVerified / verifyPassword (js/password.js)
     - 播放:      跳转 player.html            (js/player.js)
   本文件只负责「可用遥控器操作」的 UI。
   ========================================================================== */
(function () {
    'use strict';

    // ---------- 全局状态 ----------
    const state = {
        view: 'home',              // home | discover | search | detail | settings | history
        query: '',
        detail: null,              // { title, results:[搜索结果...], selectedIdx, episodes:[], videoInfo }
        discover: { form: '电影', genre: '', country: '', sort: 'U', tags: [], pageStart: 0, delMode: false,
                    loading: false, done: false, seen: new Set() },
        homeStale: false,          // 设置里改了影响首页的开关后置位
    };
    // 代理端点可在设置页切换（本地 / 自建远程），所以这里只能是 getter，不能捕获成常量
    const proxyBase = () => (typeof PROXY_URL !== 'undefined' ? PROXY_URL : '/proxy/');

    // 是否运行在 APK 原生壳里：只有 TV 需要手写软键盘（没有输入法），
    // 网页端一律用真正的 <input>，这样才能粘贴/选中/用系统输入法。
    const NATIVE_TV = () => typeof window.AndroidTV !== 'undefined';
    let epReversed = localStorage.getItem('episodesReversed') === 'true';

    // 完整 5 字符转义：漏掉 < > ' 就等于给采集源留了一个注入点
    const esc = s => String(s == null ? '' : s)
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    // CSS url() 走的是 style 属性赋值（不经过 HTML 解析），做 HTML 转义会把 & 变成 &amp;
    // 直接写进 URL → 服务端收不到 t 参数 → 401。这里只按 CSS 规则转义引号和反斜杠。
    const cssUrl = s => String(s == null ? '' : s)
        .replace(/\\/g, '\\\\').replace(/"/g, '\\"');

    // ---------- 统一图标（Material Design Icons 内联 SVG，随文字颜色，替代零散 emoji/字符） ----------
    const ICON_PATHS = {
        search: 'M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z',
        settings: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z',
        history: 'M13 3a9 9 0 0 0-9 9H1l3.89 3.89.07.14L9 12H6a7 7 0 1 1 7 7c-1.93 0-3.68-.79-4.94-2.06l-1.42 1.42A8.96 8.96 0 0 0 13 21a9 9 0 0 0 0-18zm-1 5v5l4.28 2.54.72-1.21-3.5-2.08V8H12z',
        play: 'M8 5v14l11-7z',
        info: 'M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z',
        copy: 'M16 1H4c-1.1 0-2 .9-2 2v14h2V3h12V1zm3 4H8c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h11c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm0 16H8V7h11v14z',
        del: 'M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z',
        add: 'M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z',
        check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z',
        close: 'M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z',
        backspace: 'M22 3H7c-.69 0-1.23.35-1.59.88L0 12l5.41 8.11c.36.53.9.89 1.59.89h15c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2zm-3 12.59L17.59 17 14 13.41 10.41 17 9 15.59 12.59 12 9 8.41 10.41 7 14 10.59 17.59 7 19 8.41 15.41 12 19 15.59z',
        download: 'M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z',
        upload: 'M9 16h6v-6h4l-7-7-7 7h4v6zm-4 2h14v2H5v-2z',
        lock: 'M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zM9 6c0-1.66 1.34-3 3-3s3 1.34 3 3v2H9V6zm3 12c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2z',
        arrowUp: 'M4 12l1.41 1.41L11 7.83V20h2V7.83l5.58 5.59L20 12l-8-8-8 8z',
        arrowDown: 'M20 12l-1.41-1.41L13 16.17V4h-2v12.17l-5.58-5.59L4 12l8 8 8-8z',
    };
    function icon(name) {
        const d = ICON_PATHS[name];
        return d ? `<svg class="mi" viewBox="0 0 24 24"><path d="${d}"/></svg>` : '';
    }

    // ---------- 清晰度（方案 A：从 vod_remarks 自由文本里“猜”）----------
    // 注意：这是不可靠的启发式 —— 很多源的备注只有“更新至12集”，猜不出清晰度；
    // 命中才显示，猜不出就不显示。可靠做法（探测 m3u8 主播放列表的 RESOLUTION）见 TODO.md。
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
        for (const label of QUALITY_ORDER) {
            if ((items || []).some(it => extractQuality(it.vod_remarks) === label)) return label;
        }
        return '';
    }

    // ---------- 本地存储门面（键名/格式与主项目完全一致） ----------
    const store = {
        get(k, d) {
            try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; }
            catch (e) { return d; }
        },
        set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} },
    };

    // 若某个源的站点关掉了搜索接口（`ac=videolist&wd=` 不回 JSON），把它的 key 填进这里，
    // 会从默认值与已选列表中剔除，避免每次搜索都白等一次超时；源本身保留，仍可手动勾选。
    const SEARCH_DEAD_SOURCES = [];

    // 首次使用初始化默认值（与上游 app.js 行为一致）
    function initDefaults() {
        // 剔除已知搜索失效的源，已装机用户清一次（只做一次，不动其他选择）
        if (!localStorage.getItem('deadSourcesCleaned_v1')) {
            const sel = store.get('selectedAPIs', null);
            if (Array.isArray(sel) && SEARCH_DEAD_SOURCES.length) {
                const kept = sel.filter(k => !SEARCH_DEAD_SOURCES.includes(k));
                if (kept.length && kept.length !== sel.length) store.set('selectedAPIs', kept);
            }
            localStorage.setItem('deadSourcesCleaned_v1', '1');
        }
        if (localStorage.getItem('hasInitializedDefaults')) return;
        store.set('selectedAPIs', []);   // 默认无内置源，用户在「设置」中自行添加
        localStorage.setItem('yellowFilterEnabled', 'true');
        localStorage.setItem(PLAYER_CONFIG.adFilteringStorage, 'true');
        localStorage.setItem('doubanEnabled', 'true');
        localStorage.setItem('hasInitializedDefaults', 'true');
    }

    function getCustomAPIs() { return store.get('customAPIs', []); }
    function getSelected() {
        const sel = store.get('selectedAPIs', null);
        if (Array.isArray(sel)) return sel;
        return Object.keys(window.API_SITES || {}).filter(k => k !== 'custom' && !API_SITES[k].adult);
    }
    function setSelected(list) { store.set('selectedAPIs', list); }

    // 图片经后端代理加载（规避豆瓣/采集源的防盗链 418 与跨域），带上密码鉴权。
    // 同一张图复用同一 URL（缓存 8 分钟内有效，服务端时间戳窗口为 10 分钟），
    // 否则 Billboard 焦点跟随时每次都会重新下载。
    const imgUrlCache = new Map();
    /** 把图片地址包成代理地址（带当前分钟的时间签名） */
    function proxiedImageUrl(u) {
        if (window.VelioraProxyBase && window.VelioraProxyBase.localUrl && window.VelioraProxyBase.isDomestic(u)) {
            return window.VelioraProxyBase.localUrl(u);   // 豆瓣：本机代理补 Referer/Cookie
        }
        const sig = (window.ProxyAuth && window.ProxyAuth.bucketSigSync) ? window.ProxyAuth.bucketSigSync() : '';
        const base = proxyBase() + encodeURIComponent(u);
        return sig ? base + '?sig=' + sig + '&t=' + Date.now() : base;
    }

    /**
     * 图片地址：
     *   豆瓣 → 必须走代理（缺 Referer 返回 403/418）
     *   其它 → 先直连（采集源图床基本直连就通，比绕境外快，也不吃代理白名单），
     *          加载失败再由全局 error 兜底改成代理。
     */
    function proxyImg(u) {
        if (!u) return '';
        const hit = imgUrlCache.get(u);
        if (hit && Date.now() - hit.ts < 8 * 60 * 1000) return hit.url;
        const domestic = !!(window.VelioraProxyBase && window.VelioraProxyBase.isDomestic
            && window.VelioraProxyBase.isDomestic(u));
        const url = (domestic || !/^https?:\/\//i.test(u)) ? proxiedImageUrl(u) : u;
        imgUrlCache.set(u, { url, ts: Date.now() });
        return url;
    }

    // 起播预热：跳 player.html 之前，让原生把 m3u8 播放列表先拉到内存。
    // 原生播放器打开同一地址时直接命中，省掉 DNS/握手 + master 与子 playlist 的往返。
    // 浏览器（没有 AndroidTV 桥）静默跳过。
    function warmupPlayback(url) {
        try {
            if (url && window.AndroidTV && typeof AndroidTV.warmup === 'function') AndroidTV.warmup(url);
        } catch (e) { /* 预热失败不影响正常播放 */ }
    }

    // 可用采集源（selectedAPIs 中的内置源 + custom_N 自定义源）
    function getSources() {
        const customs = getCustomAPIs();
        return getSelected().filter(k =>
            k.startsWith('custom_') ? !!customs[parseInt(k.slice(7), 10)]
                                    : (window.API_SITES && window.API_SITES[k] && k !== 'custom'));
    }

    // 已选源中是否含成人源（含自定义 isAdult 源）
    function hasAdultSelected() {
        const customs = getCustomAPIs();
        return getSelected().some(k =>
            k.startsWith('custom_') ? !!(customs[parseInt(k.slice(7), 10)] || {}).isAdult
                                    : !!((window.API_SITES || {})[k] || {}).adult);
    }
    // 与上游一致：选中成人源时强制关闭黄色过滤
    function syncYellowFilterWithAdult() {
        if (hasAdultSelected()) localStorage.setItem('yellowFilterEnabled', 'false');
    }

    // ============================================================
    //  1. 空间导航引擎（基于几何最近邻，适配任意布局）
    // ============================================================
    let current = null;
    let overlayEl = null;   // 弹层（密码/输入/选项）打开时，焦点限制在弹层内

    // offsetParent 与 getBoundingClientRect 都会触发强制布局，首页有 70+ 张卡时一遍就要几毫秒。
    // 这里一次遍历同时拿到可见性与位置，几何导航直接复用这批 rect，避免同一次按键读两遍。
    function focusableRects() {
        const root = overlayEl || document.querySelector('.tv-view.active') || document;
        const list = [...root.querySelectorAll('.focusable')];
        if (!overlayEl) {
            const nav = document.getElementById('topbar');   // 顶部导航常驻可达
            if (nav) list.unshift(...nav.querySelectorAll('.focusable'));
        }
        const out = [];
        for (const el of list) {
            if (el.offsetParent === null) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width > 0) out.push({ el, rect });
        }
        return out;
    }

    function focusables() { return focusableRects().map(i => i.el); }

    let heroFollowTimer = null;
    function setFocus(el, scroll = true, rect = null) {
        if (!el) return;
        if (current) current.classList.remove('focused');
        current = el;
        el.classList.add('focused');
        if (scroll) ensureVisible(el, rect);

        // Netflix TV 行为：首页焦点停留 0.4s 后，Billboard 切换为当前聚焦影片
        if (state.view === 'home' && el._doubanItem) {
            clearTimeout(heroFollowTimer);
            heroFollowTimer = setTimeout(() => setHero(el._doubanItem), 400);
        }

        // 发现页：焦点移到网格末尾两行附近时，自动追加下一批
        if (state.view === 'discover' && el.classList.contains('tv-tile')) {
            const box = document.getElementById('discResults');
            if (el.parentElement === box && !state.discover.done) {
                const idx = [...box.children].indexOf(el);
                if (box.children.length - idx <= 14) loadDiscover(true);
            }
        }
    }

    // 纵向滚动自己做动画：浏览器的 scroll-behavior: smooth 时长随距离变长（换排要滚 700px
    // 时能拖到 400ms 以上），按下到画面动起来之间的空白就是这么来的。固定 180ms + 快出缓动，
    // 起步第一帧就有明显位移，节奏也不随距离变。
    let scrollRaf = 0;
    function smoothScrollTo(box, top, duration = 180) {
        cancelAnimationFrame(scrollRaf);
        const from = box.scrollTop;
        const max = box.scrollHeight - box.clientHeight;
        const dist = Math.max(0, Math.min(top, max)) - from;
        if (Math.abs(dist) < 2) return;
        const t0 = performance.now();
        const step = () => {
            const p = Math.min(1, (performance.now() - t0) / duration);
            box.scrollTop = from + dist * (1 - Math.pow(1 - p, 3));   // ease-out cubic
            if (p < 1) scrollRaf = requestAnimationFrame(step);
        };
        scrollRaf = requestAnimationFrame(step);
    }

    // 找到真正在滚的那个祖先容器（各视图自身滚动，发现/搜索页则可能是内层网格）
    function scrollBox(el) {
        let p = el.parentElement;
        while (p) {
            if (p === document.body || p === document.documentElement) break;
            const oy = getComputedStyle(p).overflowY;
            if ((oy === 'auto' || oy === 'scroll') && p.scrollHeight > p.clientHeight + 2) return p;
            p = p.parentElement;
        }
        // 兜底：页面自身（body/html）在滚的情况，scrollBox 的前提是能找到带 overflow 的元素
        const se = document.scrollingElement || document.documentElement;
        if (se && se.scrollHeight > se.clientHeight + 2) return se;
        return null;
    }

    // rect 可由调用方传入（几何导航已经读过一遍），省一次强制布局
    function ensureVisible(el, rect = null) {
        // 筛选浮层内的元素固定定位，无需滚动（滚动反而会拖动底下的网格）
        if (el.closest('#discFilters.overlay')) return;
        // 横向：所在 row 手动 translateX 使卡片居中偏左
        const track = el.closest('.tv-row-track');
        const vr = rect || el.getBoundingClientRect();   // 本次唯一必须现读的几何量
        if (track) {
            const m = trackMetrics(track);
            const pad = window.innerWidth * 0.04;
            const cur = parseFloat(track.dataset.tx || '0');
            // 卡片当前视口位置减去排的固定左边界，得到它在排内的偏移
            let tx = cur - ((vr.left - m.left) - pad);
            const minTx = Math.min(0, m.rowW - m.scrollW - pad);
            tx = Math.max(minTx, Math.min(0, tx));
            track.dataset.tx = tx;
            track.style.transform = `translateX(${tx}px)`;
        }
        // 纵向：让元素滚入视区。
        // 例外：聚焦首页第一排时回滚到顶部，保持 Billboard 完整可见（Netflix TV 行为）
        const rowEl = el.closest('.tv-row');
        const rowsEl = document.getElementById('rows');
        if (rowEl && rowsEl && rowEl === rowsEl.firstElementChild) {
            const home = document.getElementById('viewHome');
            if (home && home.scrollTop > 0) smoothScrollTo(home, 0);
            return;
        }
        // 已经舒服地在视区里就别滚：同排左右移动占按键的绝大多数，多余的滚动动画
        // 会和排内 translateX 过渡打架
        const margin = window.innerHeight * 0.12;
        if (vr.top >= margin && vr.bottom <= window.innerHeight - margin) return;
        const box = scrollBox(el);
        if (box) {
            // 把元素滚到容器垂直居中
            const br = box.getBoundingClientRect();
            smoothScrollTo(box, box.scrollTop + (vr.top - br.top) - (box.clientHeight - vr.height) / 2);
            return;
        }
        // 兜底：手写 scrollBox 找不到容器时交给引擎自己找。部分电视盒子 WebView 对
        // position:fixed 层的 overflowY / scrollHeight 判定有偏差（拿不到视口高度时
        // scrollHeight == clientHeight），scrollBox 会返回 null，导致方向键能移动焦点
        // 但页面不滚。scrollIntoView 走的是引擎原生“找最近可滚祖先”的逻辑，能兜住。
        if (typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ block: 'center', inline: 'nearest' });
        }
    }

    // 排的左边界、可视宽、内容总宽在这一排建好之后就不再变，但 scrollWidth / clientWidth /
    // getBoundingClientRect 每次读都会触发一次整排（十几张卡）的强制布局。
    // 缓存在元素上，只在窗口尺寸变化时作废 —— 这是按键路径上最后一处强制回流。
    let metricsEpoch = 0;
    window.addEventListener('resize', () => {
        metricsEpoch++;
        // 历史卡片高度是按实测宽度写死的像素值，视口变化后要重算
        if (state.view === 'history') sizeHistoryCards();
    });
    function trackMetrics(track) {
        if (track._metrics && track._metricsEpoch === metricsEpoch &&
            track._metricsCount === track.children.length) {
            return track._metrics;
        }
        const row = track.parentElement;
        track._metrics = {
            left: row.getBoundingClientRect().left,
            rowW: row.clientWidth,
            scrollW: track.scrollWidth,
        };
        track._metricsEpoch = metricsEpoch;
        track._metricsCount = track.children.length;
        return track._metrics;
    }

    function center(rect) { return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }; }

    // 横排的结构是已知的：同排左右就是相邻兄弟，跨排只需看目标排。走这条快路可以免掉
    // 「读 70+ 个元素 rect」的全量强制布局 —— 首页的按键绝大多数都命中这里。
    // 排头/排尾、非横排布局（发现页网格、设置页等）返回 false，交回几何导航兜底。
    function fastNavigate(dir) {
        if (overlayEl || !current) return false;
        const track = current.parentElement;
        if (!track || !track.classList.contains('tv-row-track')) return false;

        if (dir === 'left' || dir === 'right') {
            const sib = dir === 'left' ? current.previousElementSibling : current.nextElementSibling;
            if (!sib || !sib.classList.contains('focusable')) return false;
            // rect 在这里读一次并传下去，ensureVisible 就不必再读
            setFocus(sib, true, sib.getBoundingClientRect());
            return true;
        }
        const rows = [...document.querySelectorAll('#rows .tv-row')];
        const i = rows.indexOf(track.parentElement);
        const target = rows[dir === 'up' ? i - 1 : i + 1];
        if (i < 0 || !target) return false;
        const tiles = [...target.querySelectorAll('.focusable')];
        if (!tiles.length) return false;
        // 只读目标排这十几个 rect，按横向位置就近对齐
        const cx = current.getBoundingClientRect().left;
        let best = tiles[0], bestD = Infinity, bestRect = null;
        for (const t of tiles) {
            const r = t.getBoundingClientRect();
            const d = Math.abs(r.left - cx);
            if (d < bestD) { bestD = d; best = t; bestRect = r; }
        }
        setFocus(best, true, bestRect);
        return true;
    }

    function navigate(dir) {
        // 焦点所在节点被重渲染移除时（如药丸区刷新），其 rect 全为 0，会把方向判断带偏
        if (current && (!current.isConnected || current.offsetParent === null)) current = null;
        if (fastNavigate(dir)) return;

        const items = focusableRects();
        if (!current) {
            const root = document.querySelector('.tv-view.active');
            setFocus((root && root.querySelector('.focusable')) || (items[0] && items[0].el));
            return;
        }
        const from = current.getBoundingClientRect();
        const fc = center(from);
        let best = null, bestScore = Infinity, bestRect = null;

        for (const { el, rect: r } of items) {
            if (el === current) continue;
            const c = center(r);
            const dx = c.x - fc.x, dy = c.y - fc.y;
            // 方向过滤
            if (dir === 'left' && dx > -8) continue;
            if (dir === 'right' && dx < 8) continue;
            if (dir === 'up' && dy > -8) continue;
            if (dir === 'down' && dy < 8) continue;
            // 主轴距离 + 交叉轴惩罚
            let primary, cross;
            if (dir === 'left' || dir === 'right') { primary = Math.abs(dx); cross = Math.abs(dy); }
            else { primary = Math.abs(dy); cross = Math.abs(dx); }
            const score = primary + cross * 2.5;
            if (score < bestScore) { bestScore = score; best = el; bestRect = r; }
        }
        // 从键盘进拼音候选栏：落在第一个字（最常用的那个），而不是正上方碰巧对着的字
        if (best && best.closest('#pyCands') && !current.closest('#pyCands')) {
            const first = best.parentElement.querySelector('.py-cand');
            if (first) { best = first; bestRect = null; }
        }
        if (best) setFocus(best, true, bestRect);
    }

    // ============================================================
    //  2. 视图切换
    // ============================================================
    // 返回栈：每次往前走（点顶部导航、进详情）先把当前页和焦点压进来，返回键逐个弹出，
    // 严格回到上一页、焦点落回离开时那张卡。之前返回是写死的（详情回搜索/主页、其余一律回主页），
    // 从主页或发现页进详情再返回会被甩到搜索页，从设置进历史再返回也直接回了主页。
    const navStack = [];
    const NAV_STACK_MAX = 30;

    // 焦点节点可能随重渲染被换掉（历史页、设置页每次进来都重建），记下所在容器和文字/序号，回来时照着找
    function focusMark() {
        const el = current && current.isConnected ? current : null;
        if (!el) return null;
        const parent = el.parentElement;
        const sibs = parent ? [...parent.querySelectorAll(':scope > .focusable')] : [];
        return { el, parentId: parent && parent.id, text: el.textContent, index: sibs.indexOf(el) };
    }
    function resolveMark(m) {
        if (!m) return null;
        if (m.el.isConnected && m.el.offsetParent !== null) return m.el;
        const box = m.parentId && document.getElementById(m.parentId);
        if (!box) return null;
        const sibs = [...box.querySelectorAll(':scope > .focusable')];
        return sibs.find(e => e.textContent === m.text) || sibs[m.index] || sibs[sibs.length - 1] || null;
    }

    // 往前走到新页面（返回键能回到这里）
    function goView(name) {
        if (name === state.view) return;
        navStack.push({ view: state.view, focus: focusMark() });
        if (navStack.length > NAV_STACK_MAX) navStack.shift();
        showView(name);
    }

    // restoreFocus: 返回时要落回的焦点，不给就用各页默认焦点
    function showView(name, restoreFocus) {
        // 离开搜索/详情页：停掉仍在飞的请求，别再占着同源连接做无用功
        if (name !== 'search' && searchAbort) { searchAbort.abort(); searchAbort = null; }
        if (name !== 'detail' && detailAbort) { detailAbort.abort(); detailAbort = null; }
        if (name !== 'detail' && state.view === 'detail') abortQualityProbe();
        state.view = name;
        document.querySelectorAll('.tv-view').forEach(v => v.classList.remove('active'));
        const map = { home: 'viewHome', discover: 'viewDiscover', search: 'viewSearch', detail: 'viewDetail', settings: 'viewSettings', history: 'viewHistory' };
        document.getElementById(map[name]).classList.add('active');
        // 顶部导航高亮
        document.querySelectorAll('#navMenu .focusable').forEach(b =>
            b.classList.toggle('active', b.dataset.nav === (name === 'detail' ? '' : name)));
        // 视图数据刷新
        if (name === 'home') {
            if (state.homeStale) { state.homeStale = false; loadHome(); }
        }
        else if (name === 'discover') renderDiscover();
        else if (name === 'search') renderSearchHistoryChips();
        else if (name === 'settings') renderSettings();
        else if (name === 'history') renderHistoryView();
        // 默认焦点
        setTimeout(() => {
            const back = typeof restoreFocus === 'function' ? restoreFocus() : null;
            if (back) setFocus(back);
            else if (name === 'home') setFocus(document.querySelector('#rows .tv-tile') || document.getElementById('heroPlay'));
            else if (name === 'discover') setFocus(document.querySelector('#discForm .chip'));
            else if (name === 'search') setFocus(document.querySelector('#keyboard .key'));
            else if (name === 'settings') setFocus(document.querySelector('#srcActions .chip'));
            else if (name === 'history') setFocus(document.querySelector('#historyGrid .tv-tile') || document.getElementById('navHistory'));
            else if (name === 'detail') setFocus(document.querySelector('#sourceTabs .source-tab') || document.querySelector('#episodes .ep'));
        }, 60);
    }

    function goBack() {
        // 发现页深处按返回：弹出半透明筛选浮层，网格位置不动；
        // 浮层里再按返回＝离开发现页回主页（收起浮层不改筛选：在最下排按「下」）
        if (state.view === 'discover' && current && current.closest('#discResults')) {
            filterGate.open();
            return;
        }
        // 搜索页：焦点深入结果时第一次返回先跳回键盘区，再按一次才退出
        // 拼音候选栏里按返回：回到键盘接着打，不离开搜索页
        if (state.view === 'search' && current && current.closest('#pyCands')) {
            setFocus(pyFallbackFocus());
            return;
        }
        if (state.view === 'search' && current && current.closest('#searchResults')) {
            smoothScrollTo(document.getElementById('viewSearch'), 0);
            setFocus(document.querySelector('#keyboard .key'));
            return;
        }
        popView();
    }

    // 回到上一页；栈空时（首页）无处可退，返回 false
    function popView() {
        const prev = navStack.pop();
        if (!prev) return false;
        showView(prev.view, () => resolveMark(prev.focus));
        return true;
    }

    // ============================================================
    //  3. 键盘 / 遥控器事件
    // ============================================================
    document.addEventListener('keydown', (e) => {
        // 弹层优先（选项 > 文本输入 > 筛选浮层 > 密码）
        if (optGate.active) { optGate.onKey(e); return; }
        if (promptGate.active) { promptGate.onKey(e); return; }
        if (filterGate.active) { filterGate.onKey(e); return; }
        if (pwGate.active) { pwGate.onKey(e); return; }
        // 加载遮罩盖着时按键归它（返回=取消加载）。onKey 返回 false 表示遮罩已经不在了，
        // 那就当没这道门，按键继续往下走
        if (loadingGate.active && loadingGate.onKey(e)) return;

        switch (e.key) {
            case 'ArrowUp':    e.preventDefault(); navigate('up'); break;
            case 'ArrowDown':  e.preventDefault(); navigate('down'); break;
            case 'ArrowLeft':  e.preventDefault(); navigate('left'); break;
            case 'ArrowRight': e.preventDefault(); navigate('right'); break;
            case 'Enter':      e.preventDefault(); if (current) current.click(); break;
            case 'Backspace':
            case 'Escape':
            case 'GoBack':
            case 'BrowserBack': e.preventDefault(); goBack(); break;
            default:
                // 搜索页支持物理键盘直接输入（PC / 带键盘的遥控器）
                if (state.view === 'search' && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                    appendQuery(e.key);
                }
        }
    });

    // Android 壳的返回键不经过浏览器 keydown，而是注入脚本调这里（见 MainActivity.JS_BACK）。
    // 「这一下该退出 App 还是该关掉点什么」必须由页面判断：壳子自己只看 .tv-view.active 的话，
    // 首页上盖着加载遮罩（或密码框、选项弹层）时按返回会把整个 App 退掉。
    window.tvBack = function () {
        const busy = optGate.active || promptGate.active || filterGate.active ||
            pwGate.active || loadingGate.isUp();
        if (busy || navStack.length) {
            // 交给上面那条统一链路：该关弹层的关弹层，该逐级返回的逐级返回
            document.dispatchEvent(new KeyboardEvent('keydown', {
                key: 'Backspace', keyCode: 8, bubbles: true, cancelable: true
            }));
            return;
        }
        confirmExit();   // 首页且无处可退，才问要不要退出
    };

    // 首页按返回不直接退 App：遥控器上返回键很容易多按一下，先弹确认。
    // 确认框开着时 optGate.active 为真，再按返回走上面的 busy 分支＝取消。
    async function confirmExit() {
        const ok = await optGate.open('退出 Veliora？', [
            { text: '取消', value: null },
            { text: '退出', value: true, cls: 'warn' },
        ]);
        if (ok && window.AndroidTV) AndroidTV.exitApp();
    }

    // 鼠标悬停也能获取焦点（兼容 PC 调试）
    document.addEventListener('mouseover', (e) => {
        const f = e.target.closest('.focusable');
        if (f) setFocus(f, false);
    });

    // ============================================================
    //  4. 首页（豆瓣推荐，Netflix 横排）
    // ============================================================
    const HOME_ROWS = [
        { title: '热门电影', type: 'movie', tag: '热门', mediaType: 'movie' },
        { title: '热门剧集', type: 'tv', tag: '热门', mediaType: 'tv' },
        { title: '豆瓣高分', type: 'movie', tag: '豆瓣高分', mediaType: 'movie' },
        { title: '欧美精选', type: 'movie', tag: '欧美', mediaType: 'movie' },
        { title: '综艺', type: 'tv', tag: '综艺', mediaType: 'tv' },
    ];

    async function loadHome() {
        const rowsEl = document.getElementById('rows');
        rowsEl.innerHTML = '';
        let heroSet = false;

        // 豆瓣推荐可在设置中关闭（doubanEnabled，与上游同键）
        if (localStorage.getItem('doubanEnabled') === 'false') {
            rowsEl.innerHTML = `<div style="padding:4vw;color:var(--text-dim);font-size:1.3vw">
                豆瓣推荐已在「设置」中关闭。使用顶部「搜索」查找影片，时钟图标查看观看历史。</div>`;
            setFocus(document.getElementById('heroPlay'));
            return;
        }

        for (const cfg of HOME_ROWS) {
            const row = document.createElement('div');
            row.className = 'tv-row';
            row.innerHTML = `<h3 class="tv-row-title">${cfg.title}</h3>
                <div class="tv-row-track" data-tx="0"></div>`;
            rowsEl.appendChild(row);
            const track = row.querySelector('.tv-row-track');

            try {
                const url = `https://movie.douban.com/j/search_subjects?type=${cfg.type}&tag=${encodeURIComponent(cfg.tag)}&sort=recommend&page_limit=14&page_start=0`;
                const data = await fetchDoubanData(url);
                const subs = (data && data.subjects) || [];
                if (!subs.length) { row.remove(); continue; }

                subs.forEach(item => track.appendChild(makeCard({ ...item, mediaType: cfg.mediaType })));

                if (!heroSet && subs[0]) { setHero(subs[0]); heroSet = true; }
            } catch (err) {
                console.warn('豆瓣行加载失败:', cfg.title, err);
                row.remove();
            }
        }

        if (!rowsEl.children.length) {
            rowsEl.innerHTML = `<div style="padding:4vw;color:var(--text-dim);font-size:1.3vw">
                无法加载豆瓣推荐（可能是网络/代理问题）。<br>你仍可使用顶部「搜索」直接查找影片。</div>`;
        }
        // 首次焦点
        setFocus(document.querySelector('#rows .tv-tile') || document.getElementById('heroPlay'));
    }

    // 豆瓣接口默认给 s_ratio_poster 小图；升级到 l_ratio_poster 大图（非豆瓣 URL 原样返回）
    function hdCover(u) {
        return (u || '')
            .replace('/s_ratio_poster/', '/l_ratio_poster/')
            .replace('/m_ratio_poster/', '/l_ratio_poster/');
    }

    function setHero(item) {
        const bg = document.getElementById('heroBg');
        // 右侧清晰主图层要大图（小图铺满 Billboard 会糊）
        const cover = hdCover(item.cover);
        const sharp = document.getElementById('heroBgSharp');
        if (sharp) sharp.style.backgroundImage = cover ? `url("${cssUrl(proxyImg(cover))}")` : '';
        // 底层氛围图是 blur(18px) 糊掉的，用原图（豆瓣小图）就够：省掉一张大图的
        // 下载与解码，电视上焦点每停一次都要换这张图，差别很明显
        bg.style.backgroundImage = item.cover ? `url("${cssUrl(proxyImg(item.cover))}")` : '';
        document.getElementById('heroTitle').textContent = item.title || 'Veliora';
        document.getElementById('heroMeta').innerHTML =
            (item.rate ? `<span class="rate">★ ${item.rate}</span>` : '') +
            `<span>豆瓣推荐</span>`;
        document.getElementById('heroDesc').textContent = '按 OK 键搜索并播放该影片';
        const open = () => openDetailByTitle(item.title, item.cover);
        document.getElementById('heroPlay').onclick = open;
        document.getElementById('heroInfo').onclick = open;
    }

    const recommendedEpisodeCache = new Map();
    const recommendedEpisodeInflight = new Map();
    let recommendedEpisodeWorkers = 0;
    const RECOMMENDED_EPISODE_TTL = 30 * 60 * 1000;

    function updateRecommendedEpisodeBadge(tile, count) {
        if (!tile || !tile.isConnected || !(count > 0)) return;
        const thumb = tile.querySelector('.thumb');
        if (!thumb) return;
        let badge = thumb.querySelector('.episode-badge');
        if (!badge) {
            badge = document.createElement('div');
            badge.className = 'episode-badge';
            thumb.appendChild(badge);
        }
        badge.textContent = count + '集';
        badge.hidden = false;
    }

    async function fetchRecommendedEpisodeCount(item) {
        const title = String(item && item.title || '').trim();
        if (!title) return 0;
        const cacheKey = title;
        const cached = recommendedEpisodeCache.get(cacheKey);
        if (cached && Date.now() - cached.ts < RECOMMENDED_EPISODE_TTL) return cached.count;
        if (recommendedEpisodeInflight.has(cacheKey)) return recommendedEpisodeInflight.get(cacheKey);

        const task = (async () => {
            const sources = rankSourcesByHealth(getSources()).slice(0, 2);
            for (const source of sources) {
                try {
                    const results = await searchByAPIAndKeyWord(source, title);
                    const match = (results || []).find(r => titleMatches(r.vod_name, title));
                    if (!match || !match.vod_id) continue;
                    const params = detailParamsFor(match);
                    if (!params) continue;
                    const ctrl = new AbortController();
                    const timer = setTimeout(() => ctrl.abort(), 6000);
                    try {
                        const response = await fetch(`/api/detail?id=${encodeURIComponent(match.vod_id)}${params}`, { signal: ctrl.signal });
                        if (!response.ok) continue;
                        const data = await response.json();
                        const count = Array.isArray(data && data.episodes) ? data.episodes.length : 0;
                        if (count > 0) {
                            recommendedEpisodeCache.set(cacheKey, { count, ts: Date.now() });
                            return count;
                        }
                    } finally {
                        clearTimeout(timer);
                    }
                } catch (e) {
                    // 推荐卡片的增强信息失败时静默降级，不能影响首页和发现页。
                }
            }
            recommendedEpisodeCache.set(cacheKey, { count: 0, ts: Date.now() });
            return 0;
        })().finally(() => recommendedEpisodeInflight.delete(cacheKey));
        recommendedEpisodeInflight.set(cacheKey, task);
        return task;
    }

    function enqueueRecommendedEpisodeProbe(item, tile) {
        const run = () => {
            recommendedEpisodeWorkers++;
            fetchRecommendedEpisodeCount(item).then(count => updateRecommendedEpisodeBadge(tile, count))
                .finally(() => {
                    recommendedEpisodeWorkers--;
                    const next = document.querySelector('.tv-tile[data-episode-probe="pending"]');
                    if (next) {
                        next.dataset.episodeProbe = 'running';
                        const pendingItem = next._recommendedItem;
                        enqueueRecommendedEpisodeProbe(pendingItem, next);
                    }
                });
        };
        if (recommendedEpisodeWorkers < 2) {
            tile.dataset.episodeProbe = 'running';
            run();
            return;
        }
        tile.dataset.episodeProbe = 'pending';
        tile._recommendedItem = item;
    }

    function makeCard(item, portrait) {
        const tile = document.createElement('div');
        tile.className = 'tv-tile focusable' + (portrait ? ' portrait' : '');
        const safeTitle = esc(item.title);
        tile.innerHTML = `
            <div class="thumb">
                <img src="${esc(proxyImg(item.cover))}" loading="lazy"
                     onerror="this.onerror=null;this.style.display='none';this.nextElementSibling.style.display='flex';this.parentElement.classList.add('noimg');">
                <div class="fallback" style="display:none">${safeTitle}</div>
                ${item.rate ? `<div class="badge">★ ${item.rate}</div>` : ''}
                <div class="cap"><div class="cap-title">${safeTitle}</div></div>
            </div>`;
        if (!portrait) tile._doubanItem = item;   // 供 Billboard 焦点跟随使用（仅首页）
        tile.onclick = () => openDetailByTitle(item.title, item.cover);
        if (item.mediaType === 'tv' && item.title) enqueueRecommendedEpisodeProbe(item, tile);
        return tile;
    }

    // ---------- 观看历史页（顶栏时钟图标打开，返回键回主页） ----------
    // viewingHistory 与主项目 player.js 同键同格式。但电视 App 里 player.html 被壳子拦下改走原生
    // ExoPlayer，player.js 根本不会跑，所以历史必须由这里在起播时写入（见 recordHistory），
    // 退出原生播放器时再由壳子回调 tvPlaybackReport 把看到哪一集、哪个位置写回去。
    function normalizeHistoryCover(value) {
        const cover = typeof value === 'string' ? value.trim() : '';
        return /^https?:\/\//i.test(cover) ? cover : '';
    }

    function normalizeHistoryItem(item) {
        if (!item || typeof item !== 'object') return null;
        const episodes = Array.isArray(item.episodes) ? item.episodes.filter(Boolean) : [];
        return {
            ...item,
            title: String(item.title || '').trim(),
            vod_pic: normalizeHistoryCover(item.vod_pic),
            episodes,
            episodeIndex: Number.isInteger(item.episodeIndex)
                ? Math.max(0, item.episodeIndex) : 0,
        };
    }

    // 历史卡片高度：不相信任何 CSS 特性（电视 WebView 对 aspect-ratio / min() / 百分比 padding
    // 的支持都很不可靠），直接量卡片实际宽度，写内联像素高度。
    // 子元素全是 inset:0 绝对定位，容器一旦有像素高度就会自己铺满。
    function sizeHistoryCards() {
        const grid = document.getElementById('historyGrid');
        if (!grid) return;
        const tiles = grid.querySelectorAll('.tv-tile');
        for (let i = 0; i < tiles.length; i++) {
            const thumb = tiles[i].querySelector('.thumb');
            if (!thumb) continue;
            const w = thumb.getBoundingClientRect().width;
            if (!w) continue;
            thumb.style.paddingBottom = '0';
            thumb.style.height = Math.round(w * 1.5) + 'px';
        }
    }

    // 临时诊断：把真实渲染尺寸写到历史页上，便于用户发回现场数据
    function historyDebugLine() {
        const grid = document.getElementById('historyGrid');
        const first = grid && grid.querySelector('.tv-tile .thumb');
        const r = first ? first.getBoundingClientRect() : null;
        const css = [...document.querySelectorAll('link[rel="stylesheet"]')]
            .map(l => l.getAttribute('href')).join(' ');
        const supports = (window.CSS && CSS.supports)
            ? ['2 / 3', '2/3'].map(v => CSS.supports('aspect-ratio', v)).join('/') : 'noSupportApi';
        return '调试 视口 ' + window.innerWidth + 'x' + window.innerHeight +
            ' dpr' + (window.devicePixelRatio || 1) +
            ' 卡 ' + (r ? Math.round(r.width) + 'x' + Math.round(r.height) : '无') +
            ' aspect-ratio ' + supports +
            ' | ' + css;
    }

    function renderHistoryView() {
        const grid = document.getElementById('historyGrid');
        grid.innerHTML = '';
        const history = store.get('viewingHistory', []);
        const list = (Array.isArray(history) ? history : [])
            .map(normalizeHistoryItem).filter(Boolean).slice(0, 30);
        if (!list.length) {
            grid.innerHTML = '<div class="history-empty">暂无观看历史</div>';
            return;
        }
        list.forEach(item => {
            const card = makeHistoryCard(item);
            grid.appendChild(card);
            if (!item.vod_pic) backfillHistoryCover(item, card);
        });
        // 布局完成后再量宽高：立刻算会错到 0，用 rAF + 一次延迟兜底
        requestAnimationFrame(sizeHistoryCards);
        setTimeout(sizeHistoryCards, 60);
        setTimeout(sizeHistoryCards, 400);

        const dbg = document.createElement('div');
        dbg.id = 'historyDebug';
        dbg.style.cssText = 'grid-column:1/-1;color:#7a7a7a;font-size:12px;padding:6px 0 0;' +
            'word-break:break-all;line-height:1.5';
        grid.appendChild(dbg);
        setTimeout(() => { dbg.textContent = historyDebugLine(); }, 450);
    }

    function makeHistoryCard(item) {
        const tile = document.createElement('div');
        tile.className = 'tv-tile portrait focusable';
        const cover = normalizeHistoryCover(item.vod_pic);
        const pct = item.duration ? Math.min(100, Math.round((item.playbackPosition || 0) / item.duration * 100)) : 0;
        const epText = (Array.isArray(item.episodes) && item.episodes.length > 1)
            ? `第${(item.episodeIndex || 0) + 1}集` : '';
        const coverHtml = cover
            ? `<img class="cw-cover" src="${esc(proxyImg(cover))}" loading="eager" alt=""
                   onload="this.parentElement.classList.add('cover-loaded');"
                   onerror="this.remove();this.parentElement.classList.remove('has-cover');this.parentElement.classList.add('cover-error');">`
            : '';
        tile.innerHTML = `
            <div class="thumb cw${cover ? ' has-cover' : ''}">
                ${coverHtml}
                <div class="cw-fallback"></div>
                <div class="cw-body">
                    <div class="cw-title">${esc(item.title)}</div>
                    <div class="cw-meta">${epText}${epText && item.sourceName ? ' · ' : ''}${esc(item.sourceName || '')}</div>
                    <div class="cw-pct">${pct ? '已看 ' + pct + '%' : icon('play') + ' 继续播放'}</div>
                </div>
                <div class="cw-progress" style="width:${pct}%"></div>
            </div>`;
        tile.onclick = () => openHistoryDetail(item);
        return tile;
    }

    // 旧历史记录没存封面：按标题在原采集源精确搜索补一张，写回 viewingHistory 并就地更新卡片
    const coverBackfillTried = new Set();
    async function backfillHistoryCover(item, tile) {
        if (!item.title || !item.sourceCode) return;
        const key = item.sourceCode + '|' + item.title;
        if (coverBackfillTried.has(key)) return;
        coverBackfillTried.add(key);
        try {
            const res = await searchByAPIAndKeyWord(item.sourceCode, item.title);
            const hit = (res || []).find(i =>
                (i.vod_name || '').trim() === item.title.trim() && i.vod_pic);
            if (!hit) return;
            item.vod_pic = hit.vod_pic;
            const history = store.get('viewingHistory', []);
            const target = history.find(h =>
                h.title === item.title && h.showIdentifier === item.showIdentifier && !normalizeHistoryCover(h.vod_pic));
            if (target) { target.vod_pic = hit.vod_pic; store.set('viewingHistory', history); }
            const thumb = tile.querySelector('.thumb');
            if (thumb && !thumb.querySelector('.cw-cover')) {
                const img = document.createElement('img');
                img.className = 'cw-cover';
                img.loading = 'eager';
                img.alt = '';
                img.onerror = () => { thumb.classList.remove('has-cover'); thumb.classList.add('cover-error'); img.remove(); };
                img.src = proxyImg(hit.vod_pic);
                thumb.classList.add('has-cover');
                thumb.prepend(img);
                sizeHistoryCards();
            }
        } catch (e) {}
    }

    // 同一部剧在历史里只留一条：标题 + 源 + 剧集标识（源_vod_id，没有 id 就用第一集直链）
    function showIdentifierOf(sourceCode, vodId, episodes) {
        if (sourceCode && vodId) return sourceCode + '_' + vodId;
        return (episodes && episodes[0]) || '';
    }
    function sameShow(a, b) {
        return a && b && a.title === b.title && (a.sourceCode || '') === (b.sourceCode || '') &&
            (a.showIdentifier || '') === (b.showIdentifier || '');
    }

    // 起播时写一条历史（已有则更新并挪到最前）。字段与 player.js 的 addToViewingHistory 一致，
    // 这样网页播放器兜底时写的记录和这里写的能互相识别
    // 正在原生播放器里播的那部：tvPlaybackReport 回来时按它找记录。必须落盘——电视内存小，
    // 原生播放器在前台时 WebView 渲染进程常被系统回收，页面一重建内存里的这份就没了，
    // 回报的集数/进度会被整个丢掉（历史于是永远停在起播那一集）
    const LAST_PLAYED_KEY = 'tvLastPlayed';
    let lastPlayed = store.get(LAST_PLAYED_KEY, null);
    function recordHistory({ title, episodes, episodeIndex, sourceCode, vodId, pic, position, showIdentifier }) {
        const eps = Array.isArray(episodes) ? episodes.slice() : [];
        const idx = episodeIndex || 0;
        const entry = {
            title: title || '',
            directVideoUrl: eps[idx] || '',
            url: '',
            episodeIndex: idx,
            sourceName: sourceCode ? sourceLabel(sourceCode) : '',
            vod_id: vodId || '',
            vod_pic: pic || '',
            sourceCode: sourceCode || '',
            showIdentifier: showIdentifier || showIdentifierOf(sourceCode, vodId, eps),
            timestamp: Date.now(),
            playbackPosition: position || 0,
            duration: 0,
            episodes: eps,
        };
        lastPlayed = { title: entry.title, sourceCode: entry.sourceCode, showIdentifier: entry.showIdentifier };
        store.set(LAST_PLAYED_KEY, lastPlayed);
        let history = store.get('viewingHistory', []);
        if (!Array.isArray(history)) history = [];
        const at = history.findIndex(h => sameShow(h, entry));
        if (at !== -1) {
            const old = history.splice(at, 1)[0];
            // 接着看同一集：保留上次的进度/时长；换了集：进度从头算
            if (old.episodeIndex === idx) {
                entry.playbackPosition = entry.playbackPosition || old.playbackPosition || 0;
                entry.duration = old.duration || 0;
            }
            entry.vod_pic = entry.vod_pic || old.vod_pic || '';
            if (!eps.length && Array.isArray(old.episodes)) entry.episodes = old.episodes;
        }
        history.unshift(entry);
        if (history.length > 50) history.length = 50;
        store.set('viewingHistory', history);
    }

    // 原生播放器退出时由壳子回调（MainActivity.onActivityResult）：看到第几集、第几秒、总长几秒
    window.tvPlaybackReport = function (index, posSec, durSec) {
        if (!lastPlayed) lastPlayed = store.get(LAST_PLAYED_KEY, null);
        if (!lastPlayed) return;
        const history = store.get('viewingHistory', []);
        const it = Array.isArray(history) ? history.find(h => sameShow(h, lastPlayed)) : null;
        if (!it) return;
        if (typeof index === 'number' && index >= 0) {
            it.episodeIndex = index;
            if (Array.isArray(it.episodes) && it.episodes[index]) it.directVideoUrl = it.episodes[index];
        }
        it.playbackPosition = Math.max(0, Math.floor(posSec || 0));
        it.duration = Math.max(0, Math.floor(durSec || 0));
        it.timestamp = Date.now();
        store.set('viewingHistory', history);
        // 正停在历史页（从这儿点进去播的）：卡片上的集数/进度条要跟着刷新
        if (state.view === 'history') {
            renderHistoryView();
            setFocus(document.querySelector('#historyGrid .tv-tile') || document.getElementById('navHistory'));
        }
        // 正停在选集页（从历史点进来的常态）：把「上次看到」的标记挪到刚看完的那一集
        else if (state.view === 'detail' && state.detail) {
            state.detail.resumeIndex = it.episodeIndex;
            const d = state.detail;
            if (Array.isArray(d.episodes) && d.episodes.length && d.results[d.selectedIdx]) {
                renderEpisodes(d.episodes, d.results[d.selectedIdx]);
            }
        }
    };

    // 点历史记录不再直接开播，而是进这部剧的选集页：能换源、能挑集数，
    // 播完按返回也落在选集页（而不是被甩回历史页）。选集页会预选历史里那个源，
    // 并把上次看到的那一集标出来、焦点直接落上去。
    function openHistoryDetail(item) {
        if (!ensureVerified()) return;
        const idx = item.episodeIndex || 0;
        if (item.title) {
            openDetailByTitle(item.title, item.vod_pic, idx, item.sourceCode || '');
            return;
        }
        // 连片名都没有的老记录：没法搜，只能照旧直接播
        const eps = Array.isArray(item.episodes) ? item.episodes : [];
        const url = eps[idx] || item.directVideoUrl;
        if (!url) {
            if (item.url) { window.location.href = item.url; return; }   // 网页播放器写的老记录
            toast('该记录缺少播放地址');
            return;
        }
        try {
            if (eps.length) localStorage.setItem('currentEpisodes', JSON.stringify(eps));
            localStorage.setItem('currentVideoTitle', item.title || '');
            localStorage.setItem('currentEpisodeIndex', String(idx));
        } catch (e) {}
        recordHistory({
            title: item.title, episodes: eps.length ? eps : [url], episodeIndex: idx,
            sourceCode: item.sourceCode, vodId: item.vod_id, pic: item.vod_pic,
            position: item.playbackPosition, showIdentifier: item.showIdentifier,   // 沿用旧记录的标识，别写成第二条
        });
        warmupPlayback(url);
        window.location.href = 'player.html?' + new URLSearchParams({
            url,
            title: item.title || '',
            index: String(idx),
            position: String(Math.floor(item.playbackPosition || 0)),
            source: item.sourceCode || '',
            id: item.vod_id || '',
            pic: item.vod_pic || '',
            returnUrl: 'index.html'
        }).toString();
    }

    // ============================================================
    //  5. 搜索（屏幕虚拟键盘）
    // ============================================================
    const KEYS = [
        ...'ABCDEFGHIJ'.split(''),
        ...'KLMNOPQRST'.split(''),
        ...'UVWXYZ0123'.split(''),
        ...'456789'.split(''),
    ];

    // 搜完一轮之后再敲字，意思一定是「重新搜一个」而不是往旧词后面接着拼。
    // 这个标记让搜完后的第一个字自动把上一轮的词清掉，不用先摸到「清空」键。
    let queryCommitted = false;
    function appendQuery(ch) {
        if (queryCommitted) { state.query = ''; pyBuf = ''; queryCommitted = false; }
        // 拼音模式下字母先进拼音缓冲区，等选字；数字、空格照常直接上屏
        if (pyMode && /^[a-z]$/i.test(ch)) { pyBuf += ch.toLowerCase(); pyPage = 0; renderQuery(); return; }
        state.query += ch;
        renderQuery();
    }
    // 删除/清空是明确的编辑动作：取消标记，之后按常规编辑旧词
    function editQuery(next) {
        queryCommitted = false;
        state.query = next;
        renderQuery();
    }
    // 删除键：拼音缓冲区里还有字母就先删字母，删空了再删已上屏的字
    function deleteOne() {
        if (pyBuf) { queryCommitted = false; pyBuf = pyBuf.slice(0, -1); pyPage = 0; renderQuery(); return; }
        editQuery(state.query.slice(0, -1));
    }

    // ---------- 离线全拼输入：打拼音逐字选成中文 ----------
    // 首字母联想只认热门片名（联想接口一次只给前 10 条热门词），冷门片名靠它打不出来。
    // 拼音模式下字母先攒在 pyBuf 里，候选栏按字表（js/pinyin-dict.js）列出第一个音节的字，
    // 选一个就上屏并吃掉这个音节，接着列下一个音节，片名能一字不差地打出来。
    const PY_DICT = window.PINYIN_DICT || {};
    const PY_PAGE = 10;
    let pyMode = localStorage.getItem('kbPinyin') === 'true';
    let pyBuf = '', pyPage = 0;
    let pyReturnKey = null;   // 选完字、缓冲区空了之后焦点落回的那个键

    // 缓冲区开头能认出的音节 → { len: 吃掉几个字母, chars: 候选字 }
    // 先找最长的完整音节（xian 不拆成 xi+an）；打到一半的（zh、xia→xiang…）
    // 把所有以它开头的音节的字按各自频率交错排在一起
    function pySegment(buf) {
        for (let n = Math.min(6, buf.length); n > 0; n--) {
            const p = buf.slice(0, n);
            if (PY_DICT[p]) return { len: n, chars: [...PY_DICT[p]] };
        }
        for (let n = Math.min(6, buf.length); n > 0; n--) {
            const p = buf.slice(0, n);
            const lists = Object.keys(PY_DICT).filter(k => k.startsWith(p)).map(k => [...PY_DICT[k]]);
            if (!lists.length) continue;
            const out = [], seen = new Set();
            for (let i = 0; lists.some(l => i < l.length); i++) {
                lists.forEach(l => { if (l[i] && !seen.has(l[i])) { seen.add(l[i]); out.push(l[i]); } });
            }
            return { len: n, chars: out };
        }
        return { len: buf.length, chars: [] };   // 不是拼音（如 v 开头），没有候选
    }

    function pyFallbackFocus() {
        return pyReturnKey && pyReturnKey.isConnected ? pyReturnKey : document.querySelector('#keyboard .key');
    }

    function renderPinyinCands(keepFocus) {
        const box = document.getElementById('pyCands');
        if (!box) return;
        const hadFocus = keepFocus || (current && box.contains(current));
        box.innerHTML = '';
        if (!pyMode || !pyBuf) {
            // 拼音模式下候选栏常驻（放一句提示占位），免得打第一个字母时键盘整体往下跳
            if (pyMode) box.innerHTML = '<span class="chips-label">拼音选字：用下方键盘打全拼，如 manjianghong</span>';
            if (hadFocus) setFocus(pyFallbackFocus());
            return;
        }
        const seg = pySegment(pyBuf);
        const pages = Math.max(1, Math.ceil(seg.chars.length / PY_PAGE));
        pyPage = Math.min(pyPage, pages - 1);
        const label = document.createElement('span');
        label.className = 'chips-label';
        label.textContent = pyBuf.slice(0, seg.len) + (pyBuf.length > seg.len ? ' ' + pyBuf.slice(seg.len) : '') +
            (seg.chars.length ? '：' : '：没有对应的字');
        box.appendChild(label);
        if (pyPage > 0) box.appendChild(chipBtn('‹', () => { pyPage--; renderPinyinCands(true); }, 'py-page'));
        seg.chars.slice(pyPage * PY_PAGE, (pyPage + 1) * PY_PAGE).forEach(ch =>
            box.appendChild(chipBtn(ch, () => pickPinyin(ch, seg.len), 'py-cand')));
        if (pyPage < pages - 1) box.appendChild(chipBtn('›', () => { pyPage++; renderPinyinCands(true); }, 'py-page'));
        // 焦点原本在候选栏（选字/翻页）：留在候选栏第一个字上，接着选下一个
        if (hadFocus) setFocus(box.querySelector('.py-cand') || box.querySelector('.py-page') || pyFallbackFocus());
    }

    function pickPinyin(ch, len) {
        queryCommitted = false;
        state.query += ch;
        pyBuf = pyBuf.slice(len);
        pyPage = 0;
        renderQuery();
    }

    function togglePinyin() {
        pyMode = !pyMode;
        try { localStorage.setItem('kbPinyin', String(pyMode)); } catch (e) {}
        // 切回字母模式：没选完的拼音原样上屏，走首字母/全拼联想
        if (!pyMode && pyBuf) { state.query += pyBuf; pyBuf = ''; }
        buildKeyboard();
        renderQuery();
        setFocus(document.getElementById('kbMode'));
        toast(pyMode ? '拼音输入：打全拼，从上方候选里选字' : '字母输入：首字母或全拼联想片名');
    }

    function buildKeyboard() {
        const kb = document.getElementById('keyboard');
        kb.innerHTML = '';
        KEYS.forEach(k => {
            const el = document.createElement('div');
            el.className = 'key focusable';
            el.textContent = pyMode && /[A-Z]/.test(k) ? k.toLowerCase() : k;
            el.onclick = () => { pyReturnKey = el; appendQuery(k); };
            kb.appendChild(el);
        });
        const space = keyBtn('空格', 'key focusable wide', () => appendQuery(' '));
        const del = keyBtn('删除', 'key focusable wide act', deleteOne, 'backspace');
        const clr = keyBtn('清空', 'key focusable', () => { pyBuf = ''; editQuery(''); });
        const go = keyBtn('搜索', 'key focusable wide act', () => runSearch(), 'search');
        // 拼音选字 / 字母联想 切换，按键上显示的是当前模式
        const mode = keyBtn(pyMode ? '拼音' : '字母', 'key focusable wide act', togglePinyin);
        mode.id = 'kbMode';
        kb.append(space, del, clr, go, mode);
    }
    function keyBtn(text, cls, fn, ic) {
        const el = document.createElement('div');
        el.className = cls;
        if (ic) el.innerHTML = icon(ic) + (text ? ' ' + esc(text) : '');
        else el.textContent = text;
        el.onclick = fn;
        return el;
    }
    // 网页端：搜索框是 div，收不到原生粘贴。整页监听 paste，直接追到搜索词里。
    //（真 input 内的粘贴交给浏览器自己处理，不抢）
    document.addEventListener('paste', (e) => {
        const ae = document.activeElement;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA')) return;
        if (promptGate.active || optGate.active) return;
        if (state.view !== 'search') return;
        const data = e.clipboardData || window.clipboardData;
        const text = data ? data.getData('text') : '';
        if (!text) return;
        e.preventDefault();
        state.query += text.replace(/\s+/g, ' ').trim();
        renderQuery();
    });

    function renderQuery() {
        const buf = pyBuf ? '<span class="py-buf">' + esc(pyBuf) + '</span>' : '';
        document.getElementById('searchBox').innerHTML =
            (state.query || pyBuf ? esc(state.query) + buf : '<span style="color:var(--text-dim)">输入片名…</span>')
            + '<span class="cursor">|</span>';
        renderPinyinCands();
        scheduleSuggest();
    }
    // 联想/搜索用的输入：还没选字时拿拼音本身去联想（爱奇艺、百度都认全拼），
    // 已经打出中文就只用中文，别把「满江hong」这种半截词送出去
    function typedQuery() {
        const q = state.query.trim();
        return pyBuf && !hasCJK(q) ? (q + pyBuf).trim() : q;
    }

    // ---------- 拼音联想：字母输入 → 中文片名候选 ----------
    // 软键盘只有字母数字，用户实际输入的是全拼（qingyunian）或首字母（qyn）。
    // 采集源是 MacCMS，wd= 只按 vod_name（中文名）做 LIKE 匹配，vod_en(拼音)/vod_sub(别名)
    // 都不参与匹配 —— 实测 wd=qingyunian / QYN / joyoflife 一律 total=0。
    // 所以字母输入必须先联想成中文片名，再拿中文去搜；三路联想互补：
    //   爱奇艺 suggest —— 影视垂直，支持全拼 + 首字母（qyn → 庆余年），结果最干净
    //   百度 suggestion —— 拼音/首字母覆盖最好，但混着网页搜索词（"庆余年演员表"），要清洗
    //   豆瓣 subject_suggest —— 只认中文名/英文原名（拼音一律返回 []），但英文片名靠它
    // 候选词既渲染成「猜你想搜」药丸，也在按「搜索」时自动参与搜索（见 buildSearchQueries）。

    const VIDEO_TAGS = ['电视剧', '电影', '动漫', '动画', '综艺', '纪录片', '少儿', '短剧', '漫剧', '微剧', '系列'];
    const PERSON_TAGS = ['人物', '明星', '演员', '导演'];
    // 联想词尾部噪音：'庆余年演员表'→庆余年、'甄嬛传76集全'→甄嬛传、'三体电视剧'→三体
    const NOISE_TAIL = /(在线观看|免费观看|免费在线|完整版|未删减|高清版|高清|全集|全剧|电视剧|电影版|电影|动漫|动画片|演员表|演员|分集剧情|剧情介绍|剧情|大结局|结局|解说|下载|百度百科|百科|小说原著|小说|原著|漫画|歌曲|图片|壁纸|资源|网盘|迅雷|免费|观看|上映时间|上映|什么时候|好看吗|评价|豆瓣|一共多少集|多少集|多少季|第[0-9一二三四五六七八九十]+集|[0-9]+集全|全[0-9]+集|爱奇艺|腾讯视频|优酷|芒果TV|哔哩哔哩|樱花动漫)$/;
    const SEASON_TAIL = /\s*第[0-9一二三四五六七八九十百]+[季部]$/;
    // 整条就是网页搜索词的（「breakingbad翻译成中文」「甄嬛传哪一年播出的」），直接不作为候选
    const NOISE_ANY = /(什么意思|怎么读|怎么写|翻译成|音标|原曲|简谱|歌词|哪一年|哪个平台|在哪看|在哪播|多少集|多少季|好看吗|值得看|排行|排名|百度|知乎|贴吧|网盘|迅雷|资源|演员表|分集|剧情介绍|大结局|解说|花絮|片尾曲|主题曲|上映时间|取景地|拍摄地|原著小说)/;

    const hasCJK = s => /[一-龥]/.test(s || '');

    function cleanSuggestTitle(s) {
        let t = String(s == null ? '' : s).replace(/[《》【】"'“”‘’]/g, '').trim();
        for (let i = 0; i < 4; i++) {
            const n = t.replace(NOISE_TAIL, '').trim();
            if (!n || n === t) break;
            t = n;
        }
        return t;
    }

    // 走后端代理取文本（联想接口都不带 CORS 头，且 App 内需带鉴权参数）
    async function fetchProxyText(url, timeout = 6000) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), timeout);
        try {
            // 联想引擎（豆瓣/爱奇艺/百度）都是国内服务：走本机代理，别绕远程服务器。
            // 远程服务器在境外，这些接口对境外 IP 常直接拒绝；而且它们也不在服务端
            // 目标白名单里，绕远程会得到 403 —— 首字母搜索失效就是这个原因。
            const domestic = !!(window.VelioraProxyBase && window.VelioraProxyBase.isDomestic
                && window.VelioraProxyBase.isDomestic(url));
            const base = domestic && window.VelioraProxyBase.localUrl
                ? window.VelioraProxyBase.localUrl(url)
                : proxyBase() + encodeURIComponent(url);
            const target = domestic ? base
                : (window.ProxyAuth && window.ProxyAuth.addAuthToProxyUrl
                    ? await window.ProxyAuth.addAuthToProxyUrl(base) : base);
            const res = await fetch(target, { signal: controller.signal });
            if (!res.ok) return '';
            return await res.text();
        } catch (e) {
            return '';
        } finally { clearTimeout(timer); }
    }

    // 各引擎统一返回 [{ title, weight }]，weight 越小越可信（0=确定是影视条目）
    async function suggestFromIqiyi(q) {
        const txt = await fetchProxyText(
            'https://suggest.video.iqiyi.com/?if=mobile&key=' + encodeURIComponent(q));
        let data;
        try { data = JSON.parse(txt); } catch (e) { return []; }
        const out = [];
        ((data && data.data) || []).forEach(it => {
            const pe = it.presentation_element || {};
            const tags = (pe.tags || []).map(t => t.name || '');
            if (tags.some(t => PERSON_TAGS.includes(t))) return;          // 影人条目搜不出片子
            const isVideo = tags.some(t => VIDEO_TAGS.includes(t)) || VIDEO_TAGS.includes(it.cname || '');
            const name = it.name || '';
            out.push({ title: cleanSuggestTitle(name), weight: isVideo ? 0 : 2 });
            // 英文原名条目的 show_reason 就是中文译名（Interstellar→星际穿越、Friends→老友记第一季），
            // 采集源只认中文名，这条才是能搜出结果的关键词
            const zh = pe.show_reason || '';
            if (!hasCJK(name) && hasCJK(zh) && zh.length <= 20 && !/[\/、《]/.test(zh)) {
                out.push({ title: cleanSuggestTitle(zh), weight: isVideo ? 0 : 2 });
            }
        });
        return out;
    }

    async function suggestFromBaidu(q) {
        // json=1 返回 JSONP：window.baidu.sug({"q":..,"g":[{"q":"庆余年"},..]})
        const txt = await fetchProxyText(
            'https://suggestion.baidu.com/su?ie=utf-8&json=1&p=3&wd=' + encodeURIComponent(q));
        const m = txt.match(/\{[\s\S]*\}/);
        if (!m) return [];
        let data;
        try { data = JSON.parse(m[0]); } catch (e) { return []; }
        const raw = Array.isArray(data.g) ? data.g.map(i => (i && i.q) || i)
                  : Array.isArray(data.s) ? data.s : [];
        return raw.map(s => ({ title: cleanSuggestTitle(s), weight: 1 }));
    }

    // 不走 fetchDoubanData：它超时 10s 且失败后还会去试早已失效的 allorigins 兜底，
    // 联想是三路并发等齐的，豆瓣一慢就把整次搜索拖住（实测能多等 10s 以上）
    async function suggestFromDouban(q) {
        const txt = await fetchProxyText(
            'https://movie.douban.com/j/subject_suggest?q=' + encodeURIComponent(q), 4000);
        let data;
        try { data = JSON.parse(txt); } catch (e) { return []; }
        return (Array.isArray(data) ? data : [])
            .filter(it => !(it.url || '').includes('/celebrity/'))        // 跳过影人条目
            .map(it => ({ title: cleanSuggestTitle(it.title), weight: 0 }));
    }

    // 输入 → 中文片名候选（按可信度排序）。同一输入只请求一次，逐字输入时前缀命中缓存
    const suggestCache = new Map();
    function resolveTitles(input) {
        const q = (input || '').trim();
        if (!q) return Promise.resolve([]);
        const key = q.toLowerCase();
        if (suggestCache.has(key)) return suggestCache.get(key);

        const ascii = !hasCJK(q);
        // 引擎顺序即同权重下的排序优先级。豆瓣放第一：它认英文原名且直接给中文译名
        // （friends → 老友记 第一季），正是采集源要的关键词
        const engines = ascii
            ? [suggestFromDouban(key), suggestFromIqiyi(key), suggestFromBaidu(key)]
            : [suggestFromDouban(q), suggestFromIqiyi(q)];

        const job = Promise.all(engines.map(p => Promise.resolve(p).catch(() => [])))
            .then(lists => {
                const scored = new Map();
                lists.forEach((list, engineIdx) => {
                    list.forEach((item, i) => {
                        const t = item.title;
                        if (!t || t.length < 2 || t.length > 24) return;
                        if (NOISE_ANY.test(t)) return;
                        // 字母输入时纯字母候选没意义（源按中文名匹配，原样输入另外会搜一次）
                        if (ascii && !hasCJK(t)) return;
                        const score = item.weight * 100 + engineIdx * 10 + i;
                        if (!scored.has(t) || scored.get(t) > score) scored.set(t, score);
                    });
                });
                const ordered = [...scored.entries()].sort((a, b) => a[1] - b[1]).map(e => e[0]);
                return dropWebSearchNoise(withCommonPrefix(ordered)).slice(0, 12);
            });
        suggestCache.set(key, job);
        job.catch(() => suggestCache.delete(key));
        return job;
    }

    // 百度联想常给「追风者软件」「追风者瑞金取景地」这类网页搜索词，片名本身反而不在列表里。
    // 若前几名共享同一中文前缀，就把该前缀本身补成首选候选（→「追风者」）。
    function withCommonPrefix(titles) {
        const top = titles.slice(0, 6).filter(hasCJK);
        if (top.length < 3) return titles;
        // 取「命中最多」的前缀（同命中数取更长的）：命中越多越像片名本体，
        // 只取最长会退化成「追风者若来」这种半截搜索词
        let best = '', bestCount = 0;
        for (const t of top) {
            for (let len = 2; len < t.length; len++) {
                const p = t.slice(0, len);
                if (!hasCJK(p)) continue;
                const count = top.filter(x => x.startsWith(p)).length;
                if (count < 3) continue;
                if (count > bestCount || (count === bestCount && p.length > best.length)) {
                    best = p; bestCount = count;
                }
            }
        }
        best = best.replace(/[第之的与和上下新·\s]+$/, '');   // 「庆余年第」这类断在半个词上的前缀
        if (best.length < 2 || titles.includes(best)) return titles;
        return [best, ...titles];
    }

    // 已有候选 + 非「季/部」后缀 = 网页搜索词（「甄嬛传导演」「庆余年小说原著」），去掉
    const SEASONISH = /^(第[0-9一二三四五六七八九十百]+[季部]|[0-9]{1,2}|之.{1,10}|续集|外传|前传|后传|年番|动态漫画.*|粤语|国语|特别篇|剧场版|终章|完结篇)$/i;
    function dropWebSearchNoise(titles) {
        const kept = [];
        titles.forEach(t => {
            const parent = kept.find(k => t !== k && t.startsWith(k));
            if (parent) {
                const rest = t.slice(parent.length).replace(/^[\s·:：\-—_]+/, '');
                if (!SEASONISH.test(rest)) return;
            }
            kept.push(t);
        });
        return kept;
    }

    let suggestTimer = null, suggestToken = 0;
    function scheduleSuggest() {
        clearTimeout(suggestTimer);
        const box = document.getElementById('searchSuggest');
        if (!box) return;
        const q = typedQuery();
        // 单字/单字母联想没意义，且遥控器逐字输入时每个字都要打三个接口，先攒够 2 位再问
        if (q.length < 2) { box.innerHTML = ''; suggestToken++; return; }
        suggestTimer = setTimeout(async () => {
            const token = ++suggestToken;
            try {
                const titles = await resolveTitles(q);
                if (token !== suggestToken || typedQuery() !== q) return;   // 输入已变化，丢弃过期联想
                renderSuggestChips(titles);
            } catch (e) { /* 联想失败静默，不影响直接搜索 */ }
        }, 450);
    }

    function renderSuggestChips(titles) {
        const box = document.getElementById('searchSuggest');
        if (!box) return;
        box.innerHTML = '';
        if (!titles || !titles.length) return;
        const label = document.createElement('span');
        label.className = 'chips-label';
        label.textContent = '猜你想搜：';
        box.appendChild(label);
        titles.slice(0, 8).forEach(t => box.appendChild(chipBtn(t, () => {
            state.query = t;
            pyBuf = '';
            renderQuery();
            runSearch();
        })));
    }

    // 字母输入 → 实际搜索关键词。primary 一定要搜，fallback 只在 primary 没结果时再搜，
    // 免得次级联想（qyn 也会联想出「企业年金」）把无关片子混进结果
    async function buildSearchQueries(raw) {
        if (hasCJK(raw)) return { primary: [raw], fallback: [] };
        let titles = [];
        try { titles = await resolveTitles(raw); } catch (e) {}
        const bases = [], fulls = [];
        titles.filter(hasCJK).forEach(t => {
            // 去掉「第N季」搜主片名：源里一次能带出全部季，比逐季搜更全
            const b = t.replace(SEASON_TAIL, '').trim() || t;
            if (b.length >= 2 && hasCJK(b) && !bases.includes(b)) bases.push(b);
            if (t !== b && !fulls.includes(t)) fulls.push(t);
        });
        const ranked = [...bases, ...fulls];
        if (!ranked.length) return { primary: [raw], fallback: [] };
        // 原样输入放 fallback：源里偶尔有「星际穿越 Interstellar」这种片名，但拿 FRIENDS 去搜
        // 会把上百个含 friend 的无关条目也捞回来，只在中文候选搜空时才用
        return { primary: ranked.slice(0, 1), fallback: [...ranked.slice(1, 3), raw] };
    }

    // 全局硬截止：到点就不再等剩下的源，已到的结果照常显示（流式渲染的意义就在这）
    const SEARCH_HARD_DEADLINE = ((typeof SEARCH_TIMEOUT === 'number' ? SEARCH_TIMEOUT : 6000) + 1500);

    async function runSearch() {
        // 拼音没选完就按搜索：已有中文就按中文搜，否则把拼音当字母输入去联想
        if (pyBuf) { state.query = typedQuery(); pyBuf = ''; renderQuery(); }
        const raw = state.query.trim();
        if (!raw) { toast('请输入片名'); return; }
        if (!ensureVerified()) return;
        if (!getSources().length) { toast('没有可用采集源，请到「设置」中选择'); return; }
        // gen：搜索期间用户按返回取消的话，后到的结果一律丢弃，不再把结果页顶出来
        const gen = beginLoading(hasCJK(raw) ? '搜索中…' : '正在联想片名…');
        // 真正取消上一轮在飞的请求，释放同源连接；只丢弃结果是不够的
        if (searchAbort) searchAbort.abort();
        const ctrl = new AbortController();
        searchAbort = ctrl;
        const signal = ctrl.signal;
        const hardStop = setTimeout(() => ctrl.abort(), SEARCH_HARD_DEADLINE);

        // 流式累加器：哪个源先回就先渲染，不再等最慢的源
        const acc = new Map();
        let used = [raw];
        let rendered = false;
        let renderTimer = null;
        const onBatch = (items) => {
            if (loadingCancelled(gen) || signal.aborted) return;
            items.forEach(it => acc.set((it.source_code || '') + '|' + (it.vod_id || it.vod_name || ''), it));
            if (!renderTimer) renderTimer = setTimeout(flush, 120);
        };
        function flush() {
            renderTimer = null;
            if (loadingCancelled(gen) || signal.aborted || !acc.size) return;
            // 用户已在结果里浏览：不在他脚下重排，免得焦点丢失
            if (rendered && focusInResults()) return;
            const cjk = used.filter(hasCJK);
            renderSearchResults(mergeResults([[...acc.values()]], cjk[0] || raw), cjk, { focus: !rendered });
            if (!rendered) {
                rendered = true;
                if (loadingGate.active) hideLoading();   // 首批结果一到就撤遮罩，先让用户看东西
            }
        }

        try {
            const { primary, fallback } = await buildSearchQueries(raw);
            if (loadingCancelled(gen)) return;
            if (!hasCJK(raw)) {
                const titles = await resolveTitles(raw);
                if (loadingCancelled(gen)) return;
                renderSuggestChips(titles);   // 猜错时可直接点别的候选
            }

            used = primary;
            await searchQueries(primary, gen, signal, onBatch);
            if (loadingCancelled(gen)) return;
            // 硬截止触发了就别再跑 fallback，直接拿已有结果收尾
            if (!signal.aborted && !acc.size && fallback.length) {     // 首选候选搜空了，再试次级候选
                used = fallback;
                await searchQueries(fallback, gen, signal, onBatch);
                if (loadingCancelled(gen)) return;
            }

            // 用户已离开搜索页（返回）时不要再往隐藏的视图里渲染/抢焦点
            if (loadingCancelled(gen) || state.view !== 'search') return;
            if (renderTimer) { clearTimeout(renderTimer); renderTimer = null; }
            const cjk = used.filter(hasCJK);
            const finalList = mergeResults([[...acc.values()]], cjk[0] || raw);
            // 只记真搜到东西的关键词，且记中文片名而不是 QYN 这种字母串，
            // 否则历史里全是联想歪了的词，点一次还是空
            if (finalList.length) saveSearchHistory(cjk[0] || raw);
            if (!rendered || !focusInResults()) renderSearchResults(finalList, cjk, { focus: !rendered });
        } catch (e) {
            toast('搜索失败：' + e.message);
        } finally {
            clearTimeout(hardStop);
            hideLoading();
            // 这一轮搜完了：下次敲字自动从头开始，不再往这个词后面接
            queryCommitted = true;
        }
    }

    async function searchQueries(queries, gen, signal, onBatch) {
        const cn = queries.filter(hasCJK);
        // 已被取消就别把遮罩重新亮起来
        if (gen === undefined || !loadingCancelled(gen)) {
            showLoading(cn.length ? '搜索「' + cn.join('、') + '」…' : '搜索中…');
        }
        const lists = await Promise.all(queries.map(q => searchAll(q, signal, onBatch).catch(() => [])));
        return mergeResults(lists, cn[0] || queries[0]);
    }

    // 多关键词结果合并去重（同源同 vod_id 视为同一条），按与关键词的贴合度排序：
    // 源的 wd= 是模糊匹配，会带回一堆沾边条目，纯按片名字典序排会把正主埋在中间
    function mergeResults(lists, keyword) {
        const seen = new Set(), all = [];
        lists.flat().forEach(item => {
            const k = (item.source_code || '') + '|' + (item.vod_id || item.vod_name || '');
            if (seen.has(k)) return;
            seen.add(k);
            all.push(item);
        });
        const kw = (keyword || '').toLowerCase();
        const rank = item => {
            const n = (item.vod_name || '').toLowerCase();
            if (!kw) return 3;
            if (n === kw) return 0;
            if (n.startsWith(kw)) return 1;
            if (n.includes(kw)) return 2;
            return 3;
        };
        all.sort((a, b) =>
            rank(a) - rank(b) ||
            (a.vod_name || '').localeCompare(b.vod_name || '') ||
            (a.source_name || '').localeCompare(b.source_name || ''));
        return all;
    }

    // 黄色内容过滤关键词（与上游 app.js 一致）
    const YELLOW_BANNED = ['伦理片', '福利', '里番动漫', '门事件', '萝莉少女', '制服诱惑', '国产传媒', 'cosplay', '黑丝诱惑', '无码', '日本无码', '有码', '日本有码', 'SWAG', '网红主播', '色情片', '同性片', '福利视频', '福利片'];

    function applyYellowFilter(list) {
        if (localStorage.getItem('yellowFilterEnabled') !== 'true') return list;
        return list.filter(item => {
            const typeName = item.type_name || '';
            return !YELLOW_BANNED.some(kw => typeName.includes(kw));
        });
    }

    // 用户是否已经把焦点挪进了结果网格：是的话流式更新就别在他脚下重排（会让焦点丢失）
    const focusInResults = () => !!(current && current.closest && current.closest('#searchResults'));

    // 复用主项目 searchByAPIAndKeyWord（js/search.js：支持自定义源与多页抓取），多源合并。
    // onBatch：每个源一回来就把它拿到的条目送出去（流式渲染），不再等最慢的源。
    // 搜索时打几个源：先出结果比穷举所有源重要得多（20 个源里大半要等超时）。
    // 可在设置页切换：快速（3）/ 均衡（6）/ 全部。想看更多源也可以进详情页切「播放源」。
    const SEARCH_SRC_MODES = [
        { key: 'fast',     n: 3, label: '快速 3 个源' },
        { key: 'balanced', n: 6, label: '均衡 6 个源' },
        { key: 'all',      n: 0, label: '全部源' },
    ];
    const SEARCH_SRC_KEY = 'searchSourceMode';

    function searchSrcMode() {
        let k = null;
        try { k = localStorage.getItem(SEARCH_SRC_KEY); } catch (e) {}
        return SEARCH_SRC_MODES.find(m => m.key === k) || SEARCH_SRC_MODES[0];
    }

    function setSearchSrcMode(key) {
        try { localStorage.setItem(SEARCH_SRC_KEY, key); } catch (e) {}
    }

    function searchSrcLimit() {
        const n = searchSrcMode().n;
        return n > 0 ? n : Infinity;
    }

    /** 按健康度排序：有体检记录的越快越前，没测过的居中，判死的排最后 */
    function rankSourcesByHealth(list) {
        return list.slice().sort((a, b) => {
            const sa = healthScore(a), sb = healthScore(b);
            const wa = sa === null ? 5e5 : sa;
            const wb = sb === null ? 5e5 : sb;
            return wa - wb;
        });
    }

    async function searchAll(query, signal, onBatch) {
        // 正在冷却的源直接跳过，连请求都不发。
        // 安全阀：若健康源一个不剩（多半是本机断网导致集体误判），就全部放行，
        // 别让一次网络抖动把用户锁在“无可用源”里 5 分钟。
        let sources = getSources();
        if (window.sourceHealth) {
            const healthy = sources.filter(src => window.sourceHealth.isSourceAvailable(src));
            if (healthy.length) sources = healthy;
        }
        if (!sources.length) return [];
        // 只取健康度最好的前 N 个（N 由设置页的搜索模式决定），几秒内先出结果
        sources = rankSourcesByHealth(sources).slice(0, searchSrcLimit());
        const results = await Promise.all(sources.map(async src => {
            const list = await searchByAPIAndKeyWord(src, query, signal).catch(() => []);
            const usable = applyYellowFilter(list);
            if (usable.length && onBatch) onBatch(usable);
            return usable;
        }));
        return results.flat();
    }

    // ---------- 搜索历史（videoSearchHistory，与主项目 ui.js 同键同格式） ----------
    function getSearchHistory() {
        const parsed = store.get(SEARCH_HISTORY_KEY, []);
        if (!Array.isArray(parsed)) return [];
        return parsed
            .map(i => typeof i === 'string' ? { text: i, timestamp: 0 } : i)
            .filter(i => i && i.text);
    }

    function saveSearchHistory(query) {
        query = query.trim().substring(0, 50).replace(/</g, '&lt;').replace(/>/g, '&gt;');
        if (!query) return;
        const now = Date.now();
        let history = getSearchHistory()
            .filter(i => i.timestamp && now - i.timestamp < 5184000000)  // 2 个月有效期
            .filter(i => i.text !== query);
        history.unshift({ text: query, timestamp: now });
        store.set(SEARCH_HISTORY_KEY, history.slice(0, MAX_HISTORY_ITEMS));
        renderSearchHistoryChips();
    }

    function renderSearchHistoryChips() {
        const box = document.getElementById('recentSearches');
        if (!box) return;
        box.innerHTML = '';
        const history = getSearchHistory();
        if (!history.length) return;
        const label = document.createElement('span');
        label.className = 'chips-label';
        label.textContent = '最近搜索：';
        box.appendChild(label);
        history.forEach(h => box.appendChild(chipBtn(h.text, () => {
            state.query = h.text;
            pyBuf = '';
            renderQuery();
            runSearch();
        })));
        box.appendChild(chipBtn('清除记录', () => {
            localStorage.removeItem(SEARCH_HISTORY_KEY);
            renderSearchHistoryChips();
            setFocus(document.querySelector('#keyboard .key'));
        }, 'warn', 'del'));
    }

    function chipBtn(text, fn, cls, ic) {
        const el = document.createElement('div');
        el.className = 'chip focusable' + (cls ? ' ' + cls : '');
        if (ic) el.innerHTML = icon(ic) + (text ? ' ' + esc(text) : '');
        else el.textContent = text;
        el.onclick = fn;
        return el;
    }

    // opts.focus === false：流式更新的后续批次，不要抢焦点
    function renderSearchResults(list, guessed, opts) {
        const box = document.getElementById('searchResults');
        box.innerHTML = '';
        if (!list.length) {
            const tip = hasCJK(state.query)
                ? '换个片名或到「设置」里多选几个采集源试试'
                : ((guessed && guessed.length)
                    ? '已试过联想片名：' + esc(guessed.join('、')) + '；可点上方「猜你想搜」选正确的片名'
                    : '采集源只能按中文片名搜索；请点上方「猜你想搜」里的候选词');
            box.innerHTML = `<div style="grid-column:1/-1;color:var(--text-dim);padding:2vw;line-height:1.8">`
                + `未找到「${esc(state.query)}」相关结果<br><span style="font-size:.85em">${tip}</span></div>`;
            return;
        }
        // 字母输入时告知实际用的中文关键词，避免用户以为搜的是自己打的字母
        if (guessed && guessed.length) {
            const note = document.createElement('div');
            note.style.cssText = 'grid-column:1/-1;color:var(--text-dim);font-size:.85em;padding:0 0 1vw';
            note.textContent = '按「' + guessed.join('、') + '」搜索到以下结果';
            box.appendChild(note);
        }
        // 按片名聚合：一部影片一张卡（与首页豆瓣卡片一致），点进详情后再切换播放源，
        // 避免同一部片在 N 个源里出现 N 张重复卡
        const groups = new Map();
        list.forEach(item => {
            const key = (item.vod_name || '').trim();
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key).push(item);
        });
        groups.forEach(items => {
            // 多源命中时用最健康的那个做代表（封面/清晰度/备注都取它的），
            // 这样点进去默认落在能播的源上，而不是随机某个半死的源
            const ranked = items.slice().sort((a, b) => {
                const sa = healthScore(a.source_code || '');
                const sb = healthScore(b.source_code || '');
                const wa = sa === null ? 5e5 : sa, wb = sb === null ? 5e5 : sb;
                return wa - wb;
            });
            const rep = ranked.find(i => i.vod_pic) || ranked[0];
            const tile = document.createElement('div');
            tile.className = 'tv-tile portrait focusable';
            const title = esc(rep.vod_name);
            const allDead = items.every(i => healthScore(i.source_code || '') === Infinity);
            const badge = allDead ? '源不可用'
                : (items.length > 1 ? items.length + ' 个源' : (rep.source_name || ''));
            const quality = bestQualityOf(items);
            const subParts = [];
            if (quality) subParts.push(`<span class="q-badge">${quality}</span>`);
            if (rep.vod_remarks) subParts.push(esc(rep.vod_remarks));
            const sub = subParts.join(' ');
            tile.innerHTML = `
                <div class="thumb">
                    <img src="${esc(proxyImg(rep.vod_pic))}" loading="lazy"
                         onerror="this.onerror=null;this.style.display='none';this.nextElementSibling.style.display='flex';this.parentElement.classList.add('noimg');">
                    <div class="fallback" style="display:none">${title}</div>
                    <div class="badge" style="color:${allDead ? '#ff7b76' : '#9cc2ff'}">${badge}</div>
                    <div class="cap"><div class="cap-title">${title}</div>${sub ? `<div class="cap-sub">${sub}</div>` : ''}</div>
                </div>`;
            tile.onclick = () => openDetail(items, 0);
            box.appendChild(tile);
        });
        if (!opts || opts.focus !== false) {
            setTimeout(() => setFocus(box.querySelector('.tv-tile')), 50);
        }
    }

    // ============================================================
    //  6. 详情 + 选集（复用 /api/detail）
    // ============================================================
    function sourceLabel(code) {
        if ((code || '').startsWith('custom_')) {
            const c = getCustomApiInfo(code.replace('custom_', ''));
            return (c && c.name) || '自定义源';
        }
        return (window.API_SITES && window.API_SITES[code] && window.API_SITES[code].name) || code;
    }

    // ---------- 清晰度 / 线路测速探测（方案 B：读 m3u8 主播放列表的 RESOLUTION）----------
    // 只探当前选中源的第一个 m3u8，异步、可取消、失败静默；按 URL 缓存 10 分钟。
    // 聚合源里单码率占多数，探不到就继续用 vod_remarks 的猜测结果。
    const QUALITY_PROBE_TTL = 10 * 60 * 1000;
    const QUALITY_PROBE_TIMEOUT = 4000;
    const SPEED_PROBE_TIMEOUT = 6000;
    const SPEED_PROBE_BYTES = 256 * 1024;   // 读 256KB 足够估速；服务器忽略 Range 也不至于拖全片
    const qualityProbeCache = new Map();   // url -> { label, speedBps, ts }
    let qualityProbeCtrl = null;

    function abortQualityProbe() {
        if (qualityProbeCtrl) {
            try { qualityProbeCtrl.abort(); } catch (e) {}
            qualityProbeCtrl = null;
        }
    }

    function parseQualityFromMaster(text) {
        const s = String(text || '');
        if (!s || !/#EXT-X-STREAM-INF/i.test(s)) return '';
        const heights = new Set();
        const re = /#EXT-X-STREAM-INF:([^\r\n]+)/gi;
        let m;
        while ((m = re.exec(s))) {
            const res = /(?:^|,)\s*RESOLUTION=(\d+)x(\d+)/i.exec(m[1]);
            const h = res ? parseInt(res[2], 10) : 0;
            if (h > 0) heights.add(h);
        }
        if (!heights.size) return '';
        const labels = [...heights]
            .sort((a, b) => b - a)
            .map(h => h >= 2160 ? '4K' : h + 'P');
        return labels.length === 1
            ? labels[0]
            : labels.join(' / ') + `（${labels.length} 档）`;
    }

    function qualityOf(r) {
        const probed = state.detail && state.detail.probeQuality
            ? state.detail.probeQuality[r.source_code || ''] : '';
        return probed || extractQuality(r.vod_remarks);
    }

    function speedOf(r) {
        const bps = state.detail && state.detail.probeSpeed
            ? state.detail.probeSpeed[r.source_code || ''] : 0;
        if (!Number.isFinite(bps) || bps <= 0) return null;
        if (bps >= 1500000) return { text: '快', cls: 'fast' };
        if (bps >= 400000) return { text: '中', cls: 'mid' };
        return { text: '慢', cls: 'slow' };
    }

    function sourceTabHtml(r, quality, speed, on, index) {
        const base = r.source_name || '源' + (index + 1);
        // 剧集数是最强的“能不能看”信号：0 集=这个源搜到了片子但拉不到播放列表
        const n = state.detail && state.detail.epCount
            ? state.detail.epCount[r.source_code || ''] : undefined;
        const epBadge = n === 0 ? ' <span class="s-badge slow">无剧集</span>'
            : (typeof n === 'number' && n > 0 ? ` <span class="s-badge fast">${n}集</span>` : '');
        const label = esc(base)
            + epBadge
            + (quality ? ` <span class="q-badge">${quality}</span>` : '')
            + (speed ? ` <span class="s-badge ${speed.cls}">${esc(speed.text)}</span>` : '')
            + (r.vod_remarks ? ' · ' + esc(r.vod_remarks) : '');
        // 选中的那个带播放图标：提示「再按一次 OK 就开播」
        return (on ? icon('play') + ' ' : '') + label;
    }

    // 只改选中 tab 的 innerHTML，不重绘整排（否则焦点会丢）
    function applyProbedQuality(sourceCode, label, speedBps, token) {
        if (token !== detailToken || !state.detail) return;
        const idx = state.detail.selectedIdx;
        const r = state.detail.results[idx];
        if (!r || (r.source_code || '') !== (sourceCode || '')) return;
        state.detail.probeQuality = state.detail.probeQuality || {};
        state.detail.probeQuality[sourceCode || ''] = label;
        state.detail.probeSpeed = state.detail.probeSpeed || {};
        state.detail.probeSpeed[sourceCode || ''] = speedBps || 0;
        const tab = document.querySelector('#sourceTabs .source-tab.selected');
        if (tab) tab.innerHTML = sourceTabHtml(r, label || qualityOf(r), speedOf(r), true, idx);
    }

    // 拿播放列表里第一个非注释行：媒体清单 = 首个分片地址，主清单 = 首个变体地址
    function firstPlaylistUri(text) {
        const lines = String(text || '').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
            const t = lines[i].trim();
            if (t && !t.startsWith('#')) return t;
        }
        return '';
    }

    // 分片测速：直连源站 CDN（hls.js 播放时分片也是直连抓的，能播就能测）。
    // Range 限 256KB、读满即断流；CORS 失败只是拿不到速度，静默返回 0。
    async function probeSegmentSpeed(segUrl, ctrl, setTimer) {
        try {
            setTimer(SPEED_PROBE_TIMEOUT);
            const t0 = performance.now();
            const res = await fetch(segUrl, {
                headers: { 'Range': 'bytes=0-' + (SPEED_PROBE_BYTES - 1) },
                signal: ctrl.signal
            });
            if (!res.ok) return 0;
            let bytes = 0;
            if (res.body && res.body.getReader) {
                const reader = res.body.getReader();
                try {
                    while (bytes < SPEED_PROBE_BYTES) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        bytes += value.byteLength;
                    }
                } finally {
                    try { reader.cancel(); } catch (e) {}
                }
            } else {
                const buf = await res.arrayBuffer();
                bytes = Math.min(buf.byteLength, SPEED_PROBE_BYTES);
            }
            const ms = performance.now() - t0;
            return ms > 0 ? Math.round(bytes * 1000 / ms) : 0;
        } catch (e) {
            return 0;   // 超时 / 取消 / CORS：速度未知，不算探测失败
        }
    }

    async function probeQuality(url, sourceCode, token) {
        if (!/^https?:\/\//i.test(url) || !/\.m3u8(?:[?#]|$)/i.test(url)) return;
        const hit = qualityProbeCache.get(url);
        if (hit && Date.now() - hit.ts < QUALITY_PROBE_TTL) {
            if (hit.label || hit.speedBps) applyProbedQuality(sourceCode, hit.label, hit.speedBps, token);
            return;
        }
        abortQualityProbe();
        const ctrl = new AbortController();
        qualityProbeCtrl = ctrl;
        let timer = setTimeout(() => ctrl.abort(), QUALITY_PROBE_TIMEOUT);
        const setTimer = ms => { clearTimeout(timer); timer = setTimeout(() => ctrl.abort(), ms); };
        try {
            // 直连会被 CORS 挡，清单要走 /proxy/（带鉴权参数）
            const proxied = await withProxyAuth(PROXY_URL + encodeURIComponent(url));
            const res = await fetch(proxied, { signal: ctrl.signal });
            if (!res.ok) return;
            let text = await res.text();
            let baseUrl = url;
            let label = parseQualityFromMaster(text);
            // 主播放列表：跟进第一个变体才有可测速的真实分片
            const variant = firstPlaylistUri(text);
            if (/#EXT-X-STREAM-INF/i.test(text) && variant) {
                text = '';   // 主清单本身没有分片；变体拿不到就放弃测速
                setTimer(QUALITY_PROBE_TIMEOUT);
                const vUrl = new URL(variant, baseUrl).href;
                const vRes = await fetch(await withProxyAuth(PROXY_URL + encodeURIComponent(vUrl)), { signal: ctrl.signal });
                if (vRes.ok) {
                    const vText = await vRes.text();
                    label = label || parseQualityFromMaster(vText);
                    if (/#EXTINF/i.test(vText)) {
                        text = vText;
                        baseUrl = vUrl;
                    }
                }
            }
            let speedBps = 0;
            const seg = text ? firstPlaylistUri(text) : '';
            if (seg) {
                speedBps = await probeSegmentSpeed(new URL(seg, baseUrl).href, ctrl, setTimer);
            }
            if (qualityProbeCache.size >= 100) {
                qualityProbeCache.delete(qualityProbeCache.keys().next().value);
            }
            qualityProbeCache.set(url, { label, speedBps, ts: Date.now() });
            if (label || speedBps) applyProbedQuality(sourceCode, label, speedBps, token);
        } catch (e) {
            // 失败静默：保留 vod_remarks 的猜测结果
        } finally {
            clearTimeout(timer);
            if (qualityProbeCtrl === ctrl) qualityProbeCtrl = null;
        }
    }

    // 通过标题搜索后进入详情（用于豆瓣卡片）；cover 为豆瓣封面，详情页优先复用其高清版
    // 立即进入详情页：每个源先显示灰色加载中药丸，各自搜索完成后变为可选，无结果则移除
    let detailToken = 0;
    // resumeIndex: 上次看到第几集（历史入口传入，用于标记并把焦点落上去）
    // preferSource: 优先选中的源（历史入口传入，即上次看的那个源）
    async function openDetailByTitle(title, cover, resumeIndex, preferSource) {
        state.query = title || '';
        pyBuf = '';   // 没选完的拼音别跟着片名一起留在搜索框里
        if (!ensureVerified()) return;
        const sources = getSources();
        if (!sources.length) { toast('没有可用采集源，请到「设置」中选择'); return; }
        goView('detail');

        const token = ++detailToken;
        abortQualityProbe();
        // 换一部片子就真正中止上一轮的按标题搜索，别再让旧请求占连接
        if (detailAbort) detailAbort.abort();
        detailAbort = new AbortController();
        const signal = detailAbort.signal;
        state.detail = {
            results: [], selectedIdx: -1,
            doubanCover: hdCover(cover) || '',
            pendingSources: sources.map(sourceLabel),
            fuzzy: [],  // 非精确同名结果，全部源无精确匹配时兜底
            resumeIndex: typeof resumeIndex === 'number' ? resumeIndex : -1,
            preferSource: (preferSource && sources.includes(preferSource)) ? preferSource : '',
            waitFor: (preferSource && sources.includes(preferSource)) ? preferSource : '',
            probeQuality: {},   // source_code -> 探测到的清晰度标签
            probeSpeed: {},      // source_code -> 分片测速 bytes/s（0 = 未知）
            epCount: {},         // source_code -> 剧集数（undefined=未探测，0=该源没有剧集）
            epCache: {},         // source_code -> /api/detail 原始响应（预取的结果直接复用）
            userPicked: false,   // 用户是否手动点过源标签（点过就不再自动切源）
        };
        // 先用豆瓣信息占位，剧集区等首个源返回后填充
        document.getElementById('detailPoster').src = proxyImg(hdCover(cover) || '');
        document.getElementById('detailTitle').textContent = title || '';
        document.getElementById('detailMeta').innerHTML = '';
        document.getElementById('detailDesc').textContent = '正在查找片源…';
        document.getElementById('episodes').innerHTML = '';
        updateEpOrderBtn();
        renderSourceTabs();

        sources.forEach(src => {
            searchByAPIAndKeyWord(src, title, signal).catch(() => []).then(list => {
                if (token !== detailToken) return;   // 已打开其他详情或离开
                const d = state.detail;
                if (d.waitFor === src) d.waitFor = '';   // 想等的那个源已经有结论了（有结果或没结果）
                const li = d.pendingSources.indexOf(sourceLabel(src));
                if (li >= 0) d.pendingSources.splice(li, 1);
                const usable = applyYellowFilter(list || []);
                const exact = usable.filter(i => titleMatches(i.vod_name, title));
                if (exact.length) { addDetailResults(exact); prefetchEpCounts(token); }
                else d.fuzzy.push(...usable);
                // 全部源返回后仍无精确结果 → 回退到模糊结果（与原 searchAll 行为一致）
                if (!d.pendingSources.length && !d.results.length) {
                    if (d.fuzzy.length) addDetailResults(d.fuzzy);
                    else {
                        document.getElementById('detailDesc').textContent = '未找到可播放的片源';
                        toast('未找到可播放的片源');
                    }
                }
                // 想等的源没等来（超时/无结果），别干等着：用先到的源顶上
                if (d.selectedIdx === -1 && d.results.length && !d.waitFor) {
                    d.selectedIdx = 0;
                    loadEpisodes(0);
                }
                renderSourceTabs();
            });
        });
    }

    // 追加结果药丸；首批到达时自动选中并加载剧集。
    // 从历史进来时指定了源：先到的别的源先不认（免得刚进页面加载了别的源的剧集，
    // 等想要的源返回又跳一次），等它返回或确定没结果再决定
    function addDetailResults(items) {
        const d = state.detail;
        d.results.push(...items);
        if (d.selectedIdx === -1) {
            const at = d.preferSource
                ? d.results.findIndex(i => (i.source_code || '') === d.preferSource)
                : 0;
            if (at >= 0) { d.selectedIdx = at; loadEpisodes(at); }
            else if (!d.waitFor) { d.selectedIdx = 0; loadEpisodes(0); }
        }
        renderSourceTabs();
    }

    // results: 同一影片的多个源结果，作为「播放源」切换（搜索结果页入口）
    async function openDetail(results, idx, doubanCover) {
        detailToken++;   // 使仍在进行的按标题搜索失效
        abortQualityProbe();
        if (detailAbort) { detailAbort.abort(); detailAbort = null; }   // 从搜索结果进来：停掉按标题搜索
        state.detail = { results, selectedIdx: idx, doubanCover: doubanCover || '', pendingSources: [], fuzzy: [],
                         resumeIndex: -1, preferSource: '', waitFor: '', probeQuality: {}, probeSpeed: {},
                         epCount: {}, epCache: {}, userPicked: false };
        goView('detail');
        renderSourceTabs();
        prefetchEpCounts(detailToken);
        await loadEpisodes(idx);
    }

    function renderSourceTabs() {
        const tabs = document.getElementById('sourceTabs');
        const { results, selectedIdx, pendingSources } = state.detail;
        // 各源是流式返回的，每回一个都会重建 tab。若焦点正停在某个源标签上，
        // 必须先记下它，重建后按 source_code 放回去，否则焦点节点被删、
        // 下一次按键会跳到页面首个可聚焦元素。
        const focusedTab = current && current.isConnected && tabs.contains(current) ? current : null;
        const focusedCode = focusedTab ? (focusedTab.dataset.sourceCode || '') : null;
        const focusedIndex = focusedTab
            ? [...tabs.querySelectorAll('.source-tab')].indexOf(focusedTab) : -1;
        tabs.innerHTML = '';
        results.forEach((r, i) => {
            const t = document.createElement('div');
            const on = i === selectedIdx;
            t.className = 'source-tab focusable' + (on ? ' selected' : '');
            t.dataset.sourceCode = r.source_code || '';
            t.innerHTML = sourceTabHtml(r, qualityOf(r), speedOf(r), on, i);
            t.onclick = () => {
                // 已选中的源再按一次 OK 就直接开播；原来会重新拉一遍同一个源的剧集，
                // 界面上看着像没反应（详情页打开后焦点默认就停在这里）
                if (on) { playFromDetail(); return; }
                if (state.detail) state.detail.userPicked = true;   // 用户自己选了，别再自动切
                state.detail.selectedIdx = i;
                renderSourceTabs();
                loadEpisodes(i);
            };
            tabs.appendChild(t);
        });
        // 尚未返回结果的源：灰色不可选
        (pendingSources || []).forEach(name => {
            const t = document.createElement('div');
            t.className = 'source-tab loading';
            t.textContent = name;
            tabs.appendChild(t);
        });
        // 焦点原在源标签区：重建后放回同一个源（找不到就按原序号回退）
        if (focusedTab) {
            const now = [...tabs.querySelectorAll('.source-tab')];
            const again = (focusedCode && now.find(el => el.dataset.sourceCode === focusedCode))
                || now[focusedIndex];
            if (again) setFocus(again, false);
        }
    }

    /** 构造 /api/detail 的查询串；自定义源与 player.js 同约定 */
    function detailParamsFor(r) {
        let p = '&source=' + encodeURIComponent(r.source_code || '');
        if ((r.source_code || '').startsWith('custom_')) {
            const c = getCustomApiInfo(r.source_code.replace('custom_', ''));
            if (!c) return null;
            p = '&customApi=' + encodeURIComponent(c.url) +
                (c.detail ? '&customDetail=' + encodeURIComponent(c.detail) : '') +
                '&source=custom';
        }
        return p;
    }

    /**
     * 并行预取所有源的剧集列表，只为拿到“这个源有几集”。
     * 用户以前得挨个点标签才知道哪个源是空的——这就是“不知道该选哪个”的根源。
     * 现在点进详情后几秒内所有标签自带集数，且自动选中第一个真有剧集的源。
     */
    async function prefetchEpCounts(token) {
        const d = state.detail;
        if (!d) return;
        d.epCount = d.epCount || {};
        d.epCache = d.epCache || {};
        const todo = d.results.filter(r => d.epCount[r.source_code || ''] === undefined);
        if (!todo.length) return;
        let i = 0;
        const worker = async () => {
            while (i < todo.length) {
                const r = todo[i++];
                if (token !== detailToken) return;
                const key = r.source_code || '';
                const params = detailParamsFor(r);
                if (!params) { d.epCount[key] = 0; continue; }
                let eps = [];
                try {
                    const ctrl = new AbortController();
                    const tm = setTimeout(() => ctrl.abort(), 6000);
                    const res = await fetch(`/api/detail?id=${encodeURIComponent(r.vod_id)}${params}`,
                        { signal: ctrl.signal });
                    clearTimeout(tm);
                    const data = await res.json();
                    if (token !== detailToken) return;
                    d.epCache[key] = data;                 // 顺手缓存，选中时不用再请求一遍
                    eps = (data && data.episodes) || [];
                } catch (e) {
                    if (token !== detailToken) return;
                }
                d.epCount[key] = eps.length;
                onEpCountReady(token);
            }
        };
        await Promise.all([worker(), worker(), worker(), worker()]);
    }

    /** 某个源的集数探到了：刷新标签，必要时自动切到真有剧集的源 */
    function onEpCountReady(token) {
        if (token !== detailToken) return;
        const d = state.detail;
        if (!d) return;
        renderSourceTabs();
        if (d.userPicked) return;                      // 用户自己选过了，尊重他
        const curN = d.results[d.selectedIdx]
            ? (d.epCount[d.results[d.selectedIdx].source_code || ''] || 0) : 0;
        if (curN > 0) return;                          // 当前源本来就有剧集
        const pending = d.results.some(x => d.epCount[x.source_code || ''] === undefined);
        const better = d.results.findIndex(x => (d.epCount[x.source_code || ''] || 0) > 0);
        if (!pending && better < 0 && !d.allEmptyWarned) {
            // 每个源都搜到了这部片、但谁也给不出播放列表：说清楚，别让人以为卡住了
            d.allEmptyWarned = true;
            document.getElementById('detailDesc').textContent =
                '这部片在 ' + d.results.length + ' 个源里都有条目，但没有一个能给出播放列表。' +
                '可以换别的源再试，或在搜索页换一部同名影片。';
            toast('所有源都没有播放列表');
        }
        if (better < 0 || better === d.selectedIdx) return;
        d.selectedIdx = better;
        renderSourceTabs();
        loadEpisodes(better);
        toast('已自动切到有剧集的源：' + sourceLabel(d.results[better].source_code));
    }

    async function loadEpisodes(idx) {
        const r = state.detail.results[idx];
        const token = detailToken;
        abortQualityProbe();   // 切源/重载剧集：上一轮的探测立即作废
        const wrap = document.getElementById('episodes');
        wrap.innerHTML = `<div style="grid-column:1/-1;color:var(--text-dim)">加载剧集…</div>`;
        try {
            const apiParams = detailParamsFor(r);
            if (!apiParams) throw new Error('自定义源信息不存在');
            // 预取阶段已经拉过就直接用，避免同一次点击打两遍源站
            const cached = state.detail.epCache && state.detail.epCache[r.source_code || ''];
            const data = cached || await (async () => {
                const res = await fetch(`/api/detail?id=${encodeURIComponent(r.vod_id)}${apiParams}`);
                return res.json();
            })();
            // 期间已切换到其他源/其他详情，丢弃过期响应
            if (token !== detailToken || state.detail.selectedIdx !== idx) return;
            const episodes = data.episodes || [];
            const info = data.videoInfo || {};
            state.detail.episodes = episodes;
            state.detail.videoInfo = info;

            // 头部信息：优先复用豆瓣高清封面（Billboard 已下载过同一张，直接命中缓存），回退采集源图
            document.getElementById('detailPoster').src =
                proxyImg(state.detail.doubanCover || info.cover || r.vod_pic);
            document.getElementById('detailTitle').textContent = info.title || r.vod_name || state.query;
            document.getElementById('detailMeta').innerHTML =
                [info.year, info.area, info.type, r.source_name].filter(Boolean)
                    .map(x => `<span>${esc(x)}</span>`).join('　');
            document.getElementById('detailDesc').textContent =
                (info.desc || '').replace(/<[^>]+>/g, '') || '暂无简介';

            renderEpisodes(episodes, r);
            if (episodes.length) probeQuality(episodes[0], r.source_code || '', token);
        } catch (e) {
            if (token === detailToken && state.detail.selectedIdx === idx) {
                wrap.innerHTML = `<div style="grid-column:1/-1;color:var(--text-dim)">剧集加载失败</div>`;
            }
            toast('剧集加载失败：' + e.message);
        }
    }

    function renderEpisodes(episodes, r) {
        const wrap = document.getElementById('episodes');
        wrap.innerHTML = '';
        updateEpOrderBtn();
        if (!episodes.length) {
            wrap.innerHTML = `<div style="grid-column:1/-1;color:var(--text-dim)">该源暂无可播放剧集</div>`;
            return;
        }
        const order = [...episodes.keys()];
        if (epReversed) order.reverse();
        const resumeIdx = (state.detail && state.detail.resumeIndex);
        // 详情页停留期间就把「最可能起播的那一集」的播放列表拉热（用户选集通常要几秒）
        warmupPlayback(episodes[resumeIdx > 0 && resumeIdx < episodes.length ? resumeIdx : 0]);
        let resumeEl = null;
        order.forEach(i => {
            const ep = document.createElement('div');
            ep.className = 'ep focusable';
            if (episodes.length === 1) ep.innerHTML = icon('play') + ' 播放';
            else ep.textContent = '第' + (i + 1) + '集';
            if (i === resumeIdx) { ep.classList.add('resume'); resumeEl = ep; }
            ep.onclick = () => play(i, r);
            wrap.appendChild(ep);
        });
        // 从历史进来的：焦点直接落在上次看到的那一集，按 OK 就接着看
        setTimeout(() => setFocus(resumeEl
            || document.querySelector('#sourceTabs .source-tab.selected') || wrap.querySelector('.ep')), 50);
    }

    function updateEpOrderBtn() {
        const btn = document.getElementById('btnEpOrder');
        if (btn) btn.innerHTML = icon(epReversed ? 'arrowUp' : 'arrowDown') + (epReversed ? ' 正序排列' : ' 倒序排列');
    }

    function toggleEpisodeOrder() {
        epReversed = !epReversed;
        localStorage.setItem('episodesReversed', String(epReversed));   // player.js 同键，播放页选集同步倒序
        if (state.detail && Array.isArray(state.detail.episodes)) {
            renderEpisodes(state.detail.episodes, state.detail.results[state.detail.selectedIdx]);
            setTimeout(() => setFocus(document.getElementById('btnEpOrder')), 60);
        } else updateEpOrderBtn();
    }

    /** 通用复制：优先 Clipboard API，失败回退 textarea */
    function copyText(text, doneMsg) {
        const done = () => toast(doneMsg || '已复制');
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed'; ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                ok ? done() : toast('复制失败，当前环境不支持剪贴板');
            } catch (e) { toast('复制失败，当前环境不支持剪贴板'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, fallback);
        } else fallback();
    }

    function copyEpisodeLinks() {
        const eps = (state.detail && state.detail.episodes) || [];
        if (!eps.length) { toast('暂无可复制的链接'); return; }
        const text = eps.join('\n');
        const done = () => toast('已复制 ' + eps.length + ' 条播放链接');
        const fallback = () => {
            try {
                const ta = document.createElement('textarea');
                ta.value = text;
                ta.style.position = 'fixed'; ta.style.opacity = '0';
                document.body.appendChild(ta);
                ta.select();
                const ok = document.execCommand('copy');
                document.body.removeChild(ta);
                ok ? done() : toast('复制失败，当前环境不支持剪贴板');
            } catch (e) { toast('复制失败，当前环境不支持剪贴板'); }
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(done, fallback);
        } else fallback();
    }

    // ============================================================
    //  7. 播放（复用 player.html，完全一致的播放底层）
    // ============================================================
    // 详情页「直接开播」：接着上次看过的那集，没有记录就从第一集开始
    function playFromDetail() {
        const d = state.detail;
        const r = d && d.results[d.selectedIdx];
        const eps = (d && d.episodes) || [];
        if (!r) return;
        if (!eps.length) { toast('该源暂无可播放剧集，剧集还在加载或此源无内容'); return; }
        const title = (d.videoInfo && d.videoInfo.title) || r.vod_name || state.query;
        let idx = 0;
        // 从历史进来的：那条记录看到第几集是最准的，直接用
        if (eps.length > 1 && d.resumeIndex > 0 && d.resumeIndex < eps.length) {
            idx = d.resumeIndex;
            toast('继续播放 第' + (idx + 1) + '集');
        } else if (eps.length > 1) {
            const last = store.get('viewingHistory', [])
                .filter(h => h && h.title === title && typeof h.episodeIndex === 'number')
                .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))[0];
            if (last && last.episodeIndex > 0 && last.episodeIndex < eps.length) {
                idx = last.episodeIndex;
                toast('继续播放 第' + (idx + 1) + '集');
            }
        }
        play(idx, r);
    }

    function play(index, r) {
        const { episodes, videoInfo } = state.detail;
        const title = (videoInfo && videoInfo.title) || r.vod_name || state.query;
        // 与主项目 player.js 约定一致：localStorage + URL 参数
        try {
            localStorage.setItem('currentEpisodes', JSON.stringify(episodes));
            localStorage.setItem('currentVideoTitle', title);
            localStorage.setItem('currentEpisodeIndex', String(index));
        } catch (e) {}
        const pic = state.detail.doubanCover || (videoInfo && videoInfo.cover) || r.vod_pic || '';
        const showIdentifier = showIdentifierOf(r.source_code, r.vod_id, episodes);
        // 历史里这部剧刚好停在这一集：带上断点接着看（原生播放器优先用本机断点，
        // 这个参数是给网页播放器兜底用的）
        const hist = store.get('viewingHistory', []);
        const prev = Array.isArray(hist)
            ? hist.find(h => sameShow(h, { title, sourceCode: r.source_code || '', showIdentifier }))
            : null;
        const position = (prev && prev.episodeIndex === index)
            ? Math.floor(prev.playbackPosition || 0) : 0;
        state.detail.resumeIndex = index;   // 播完回到本页时「上次看到」标记就落在这一集
        recordHistory({
            title, episodes, episodeIndex: index,
            sourceCode: r.source_code, vodId: r.vod_id, pic, position, showIdentifier,
        });
        const params = new URLSearchParams({
            url: episodes[index],
            title: title,
            index: String(index),
            position: String(position),
            source: r.source_code || '',
            id: r.vod_id || '',
            pic,
            returnUrl: 'index.html'
        });
        // 点 OK 这一下再补一次：覆盖「在详情页停很久，预热已过期」的情况
        warmupPlayback(episodes[index]);
        window.location.href = 'player.html?' + params.toString();
    }

    // ============================================================
    //  8. 通用弹层：文本输入（软键盘）与选项选择
    // ============================================================
    function getPromptOverlay() {
        let el = document.getElementById('promptOverlay');
        if (!el) {
            el = document.createElement('div');
            el.id = 'promptOverlay';
            el.className = 'tv-center hidden';
            document.body.appendChild(el);
        }
        return el;
    }

    // 软键盘文本输入：promptGate.open(标题, {charset:'text'|'url'}) → Promise<string|null>
    const promptGate = {
        active: false, value: '', upper: false, charset: 'text', resolve: null,
        open(label, opts = {}) {
            return new Promise(res => {
                this.active = true;
                this.value = opts.value || '';
                this.charset = opts.charset || 'text';
                this.upper = false;
                this.resolve = res;
                const el = getPromptOverlay();
                el.classList.remove('hidden');

                // 网页/桌面：用真 input —— 可粘贴、可选中、可调系统输入法
                if (!NATIVE_TV()) {
                    el.innerHTML = `
                        <div class="prompt-label">${esc(label)}</div>
                        <input class="prompt-input" id="promptInput" type="text" spellcheck="false"
                               autocomplete="off" autocapitalize="off" autocorrect="off">
                        <div class="chips" id="promptActions"></div>`;
                    this._prevOverlay = overlayEl;
                    overlayEl = el;
                    const inp = document.getElementById('promptInput');
                    inp.value = opts.value || '';
                    inp.addEventListener('input', () => { this.value = inp.value; });
                    inp.addEventListener('keydown', ev => {
                        if (ev.key === 'Enter') { ev.preventDefault(); this.close(this.value.trim()); }
                        else if (ev.key === 'Escape') { ev.preventDefault(); this.close(null); }
                    });
                    const act = document.getElementById('promptActions');
                    act.appendChild(chipBtn('粘贴', () => this.paste(), null, 'copy'));
                    act.appendChild(chipBtn('清空', () => { this.value = ''; this.render(); }));
                    act.appendChild(chipBtn('取消', () => this.close(null), 'warn'));
                    act.appendChild(chipBtn('确定', () => this.close(this.value.trim()), 'on', 'check'));
                    setTimeout(() => { inp.focus(); inp.select(); }, 60);
                    return;
                }

                el.innerHTML = `
                    <div class="prompt-label">${esc(label)}</div>
                    <div class="search-box" id="promptBox" style="min-width:46vw"></div>
                    <div class="tv-keyboard" id="promptKb" style="max-width:66vw;margin-bottom:0"></div>
                    <div class="msg" style="font-size:1vw">支持物理键盘直接输入 · 返回键删除</div>`;
                this._prevOverlay = overlayEl;   // 支持从筛选浮层等其他弹层内打开
                overlayEl = el;
                this.buildKb();
                this.render();
                setTimeout(() => setFocus(document.querySelector('#promptKb .key')), 50);
            });
        },
        buildKb() {
            const kb = document.getElementById('promptKb');
            kb.innerHTML = '';
            let chars;
            if (this.charset === 'url') {
                chars = [...'abcdefghijklmnopqrstuvwxyz0123456789', ...':/.-_?&=%#@+~'];
                if (this.upper) chars = chars.map(c => c.toUpperCase());
            } else {
                chars = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'];
            }
            chars.forEach(k => kb.appendChild(keyBtn(k, 'key focusable', () => { this.value += k; this.render(); })));
            if (this.charset === 'url') {
                kb.appendChild(keyBtn(this.upper ? 'abc' : 'ABC', 'key focusable', () => {
                    this.upper = !this.upper;
                    this.buildKb();
                    setTimeout(() => setFocus(document.querySelector('#promptKb .key')), 30);
                }));
            }
            kb.appendChild(keyBtn('空格', 'key focusable', () => { this.value += ' '; this.render(); }));
            kb.appendChild(keyBtn('', 'key focusable', () => { this.value = this.value.slice(0, -1); this.render(); }, 'backspace'));
            // TV 上没法用系统粘贴，提供一个读剪贴板的入口（成功/失败都提示，不静默失败）
            kb.appendChild(keyBtn('粘贴', 'key focusable', () => this.paste()));
            kb.appendChild(keyBtn('清空', 'key focusable', () => { this.value = ''; this.render(); }));
            kb.appendChild(keyBtn('取消', 'key focusable act', () => this.close(null)));
            kb.appendChild(keyBtn('确定', 'key focusable wide act', () => this.close(this.value.trim()), 'check'));
        },
        async paste() {
            try {
                const t = await navigator.clipboard.readText();
                if (!t) { toast('剪贴板是空的'); return; }
                this.value += t;
                this.render();
                toast('已粘贴');
            } catch (e) {
                toast(NATIVE_TV() ? '系统不允许读剪贴板，请用物理键盘输入' : '浏览器不允许读剪贴板，请按 Ctrl/⌘+V');
            }
        },
        render() {
            const inp = document.getElementById('promptInput');
            if (inp) { if (inp.value !== this.value) inp.value = this.value; return; }
            const b = document.getElementById('promptBox');
            if (b) b.innerHTML = esc(this.value) + '<span class="cursor">|</span>';
        },
        close(result) {
            this.active = false;
            overlayEl = this._prevOverlay || null;
            this._prevOverlay = null;
            getPromptOverlay().classList.add('hidden');
            const r = this.resolve;
            this.resolve = null;
            if (r) r(result);
        },
        onKey(e) {
            // 真 input 自己会处理编辑键，这里只拦 Esc；否则退格/回车会被抢走
            const inp = document.getElementById('promptInput');
            if (inp && document.activeElement === inp) {
                if (e.key === 'Escape') { e.preventDefault(); this.close(null); }
                return;
            }
            switch (e.key) {
                case 'ArrowUp':    e.preventDefault(); navigate('up'); break;
                case 'ArrowDown':  e.preventDefault(); navigate('down'); break;
                case 'ArrowLeft':  e.preventDefault(); navigate('left'); break;
                case 'ArrowRight': e.preventDefault(); navigate('right'); break;
                case 'Enter':      e.preventDefault(); if (current) current.click(); break;
                case 'Backspace':  e.preventDefault(); this.value = this.value.slice(0, -1); this.render(); break;
                case 'Escape': case 'GoBack': case 'BrowserBack':
                    e.preventDefault(); this.close(null); break;
                default:
                    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                        this.value += e.key;
                        this.render();
                    }
            }
        }
    };

    // 选项选择：optGate.open(标题HTML, [{text,value}], {dismissable}) → Promise<value|null>
    const optGate = {
        active: false, resolve: null, dismissable: true,
        open(labelHtml, options, opts = {}) {
            return new Promise(res => {
                this.active = true;
                this.resolve = res;
                this.dismissable = opts.dismissable !== false;
                const el = getPromptOverlay();
                el.classList.remove('hidden');
                el.innerHTML = `
                    <div class="prompt-label">${labelHtml}</div>
                    <div class="chips" id="optChips" style="justify-content:center"></div>`;
                const box = el.querySelector('#optChips');
                options.forEach(o => box.appendChild(chipBtn(o.text, () => this.close(o.value), o.cls)));
                this._prevOverlay = overlayEl;
                overlayEl = el;
                setTimeout(() => setFocus(box.querySelector('.chip')), 50);
            });
        },
        close(v) {
            this.active = false;
            overlayEl = this._prevOverlay || null;
            this._prevOverlay = null;
            getPromptOverlay().classList.add('hidden');
            const r = this.resolve;
            this.resolve = null;
            if (r) r(v);
        },
        onKey(e) {
            switch (e.key) {
                case 'ArrowUp':    e.preventDefault(); navigate('up'); break;
                case 'ArrowDown':  e.preventDefault(); navigate('down'); break;
                case 'ArrowLeft':  e.preventDefault(); navigate('left'); break;
                case 'ArrowRight': e.preventDefault(); navigate('right'); break;
                case 'Enter':      e.preventDefault(); if (current) current.click(); break;
                case 'Backspace': case 'Escape': case 'GoBack': case 'BrowserBack':
                    e.preventDefault(); if (this.dismissable) this.close(null); break;
            }
        }
    };

    // ============================================================
    //  9. 发现页（豆瓣多维筛选：形态 × 类型 × 地区 × 标签，可组合）
    //     使用 new_search_subjects 接口，genres/countries/tags 参数可叠加
    // ============================================================
    const DISC_FORMS = ['电影', '电视剧', '综艺', '动画', '纪录片'];
    const DISC_SORTS = [['U', '近期热度'], ['S', '高分优先'], ['R', '最新上映']];
    const DISC_GENRES = ['剧情', '喜剧', '动作', '爱情', '科幻', '悬疑', '惊悚', '恐怖', '犯罪', '奇幻', '冒险', '战争', '传记', '历史', '音乐', '家庭'];
    const DISC_COUNTRIES = ['中国大陆', '中国香港', '中国台湾', '美国', '韩国', '日本', '英国', '法国', '德国', '泰国', '印度'];

    // 自定义标签沿用主项目键名（userMovieTags/userTvTags），作为可叠加的附加筛选
    function tagStoreKey() { return state.discover.form === '电影' ? 'userMovieTags' : 'userTvTags'; }
    function getUserTags() {
        const saved = store.get(tagStoreKey(), null);
        return Array.isArray(saved) ? saved : [];
    }
    function saveUserTags(tags) { store.set(tagStoreKey(), tags); }

    // 筛选浮层：网格深处按返回时弹出，滚动位置与数据都不动；
    // 在最下排继续按「下」＝不改筛选收起，焦点落回原卡片；
    // 浮层里按返回＝回主页。之前返回也是「收起回卡片」，结果卡片上再按返回又弹浮层，
    // 用户在发现页无论按多少次返回都出不去。
    const filterGate = {
        active: false, returnEl: null,
        open() {
            this.active = true;
            this.returnEl = current;
            const panel = document.getElementById('discFilters');
            panel.classList.add('overlay');
            overlayEl = panel;
            setFocus(document.querySelector('#discForm .chip'), false);
        },
        close(refocus = true) {
            this.active = false;
            overlayEl = null;
            document.getElementById('discFilters').classList.remove('overlay');
            // 筛选没变 → 原卡片还在，焦点直接落回去；变了（网格已重建）→ 回到新结果第一张
            if (refocus) {
                if (this.returnEl && document.contains(this.returnEl)) setFocus(this.returnEl);
                else setFocus(document.querySelector('#discResults .tv-tile') || document.querySelector('#discForm .chip'));
            }
            this.returnEl = null;
        },
        // 返回键：收起浮层并离开发现页，回到进发现页之前那一页
        leave() {
            this.close(false);
            if (!popView()) showView('home');
        },
        onKey(e) {
            switch (e.key) {
                case 'ArrowUp':    e.preventDefault(); navigate('up'); break;
                case 'ArrowLeft':  e.preventDefault(); navigate('left'); break;
                case 'ArrowRight': e.preventDefault(); navigate('right'); break;
                case 'ArrowDown': {
                    e.preventDefault();
                    const prev = current;
                    navigate('down');
                    if (current === prev) this.close();   // 最下排再按「下」＝收起回到网格
                    break;
                }
                case 'Enter': e.preventDefault(); if (current) current.click(); break;
                case 'Backspace': case 'Escape': case 'GoBack': case 'BrowserBack':
                    e.preventDefault(); this.leave(); break;
            }
        }
    };

    function renderDiscover() {
        const d = state.discover;
        const label = t => {
            const s = document.createElement('span');
            s.className = 'chips-label';
            s.textContent = t;
            return s;
        };
        const reload = () => {
            const focusText = current && current.textContent;   // 重渲染后焦点回到同一个 chip
            d.pageStart = 0;
            renderDiscover();
            loadDiscover();
            if (focusText) {
                const same = [...document.querySelectorAll('#discFilters .chip')]
                    .find(c => c.textContent === focusText);
                if (same) setFocus(same, false);
            }
        };

        // 形态 + 排序 + 换一批
        const form = document.getElementById('discForm');
        form.innerHTML = '';
        form.appendChild(label('形态'));
        DISC_FORMS.forEach(f => form.appendChild(chipBtn(f, () => {
            if (d.form === f) return;
            d.form = f;
            d.tags = [];
            d.delMode = false;
            reload();
        }, d.form === f ? 'on' : '')));
        const spacer = document.createElement('span');
        spacer.className = 'chips-spacer';
        form.appendChild(spacer);
        form.appendChild(label('排序'));
        DISC_SORTS.forEach(([key, name]) => form.appendChild(chipBtn(name, () => {
            if (d.sort === key) return;
            d.sort = key;
            reload();
        }, d.sort === key ? 'on' : '')));

        // 类型（与地区/标签可任意组合）
        const g = document.getElementById('discGenre');
        g.innerHTML = '';
        g.appendChild(label('类型'));
        g.appendChild(chipBtn('全部', () => { if (d.genre) { d.genre = ''; reload(); } }, d.genre === '' ? 'on' : ''));
        DISC_GENRES.forEach(x => g.appendChild(chipBtn(x, () => {
            d.genre = d.genre === x ? '' : x;
            reload();
        }, d.genre === x ? 'on' : '')));

        // 地区
        const c = document.getElementById('discCountry');
        c.innerHTML = '';
        c.appendChild(label('地区'));
        c.appendChild(chipBtn('全部', () => { if (d.country) { d.country = ''; reload(); } }, d.country === '' ? 'on' : ''));
        DISC_COUNTRIES.forEach(x => c.appendChild(chipBtn(x, () => {
            d.country = d.country === x ? '' : x;
            reload();
        }, d.country === x ? 'on' : '')));

        // 自定义标签（多选叠加，如：治愈 / 烧脑 / 高智商）
        const t = document.getElementById('discTags');
        t.innerHTML = '';
        t.appendChild(label('标签'));
        getUserTags().forEach(tag => {
            const selected = d.tags.includes(tag);
            t.appendChild(chipBtn(tag, () => {
                if (d.delMode) {
                    saveUserTags(getUserTags().filter(x => x !== tag));
                    const wasSelected = d.tags.includes(tag);
                    d.tags = d.tags.filter(x => x !== tag);
                    if (!getUserTags().length) d.delMode = false;
                    renderDiscover();
                    setTimeout(() => setFocus(document.querySelector('#discTags .chip')), 60);
                    if (wasSelected) { d.pageStart = 0; loadDiscover(); }
                    toast('已删除标签：' + tag);
                    return;
                }
                d.tags = selected ? d.tags.filter(x => x !== tag) : d.tags.concat(tag);
                reload();
            }, d.delMode ? 'warn' : (selected ? 'on' : ''), d.delMode ? 'close' : null));
        });
        t.appendChild(chipBtn('添加标签', async () => {
            const tag = await promptGate.open('输入自定义标签（如：治愈 / 烧脑 / 高分；中文可用物理键盘输入）');
            if (!tag) return;
            const tags = getUserTags();
            if (tags.includes(tag)) { toast('标签已存在'); return; }
            tags.push(tag);
            saveUserTags(tags);
            d.tags.push(tag);   // 添加即选中参与筛选
            reload();
            toast('已添加标签：' + tag);
        }, null, 'add'));
        if (getUserTags().length) {
            t.appendChild(chipBtn(d.delMode ? '完成' : '删除标签', () => {
                d.delMode = !d.delMode;
                renderDiscover();
                setTimeout(() => setFocus(document.querySelector('#discTags .chip')), 60);
                if (d.delMode) toast('点击标签即可删除');
            }, d.delMode ? 'warn' : '', d.delMode ? 'check' : 'del'));
        }

        // 首次进入自动加载
        if (!document.getElementById('discResults').children.length) loadDiscover();
    }

    // 追加式加载：append=true 时把下一批 20 条接到网格尾部（焦点滚到底自动触发）。
    // 防累计卡顿：按 id 去重、数量硬上限、CSS content-visibility 跳过屏外渲染。
    const DISC_MAX_ITEMS = 240;

    /**
     * 发现页的请求地址：走 search_subjects（标签维度）。
     * 筛选条件 → 标签的映射：类型 > 地区 > 自定义标签，取第一个非空的当标签。
     * 豆瓣的 search_subjects 只认 tags + sort=recommend，没有 genres/countries 参数。
     */
    // 豆瓣「类型榜」接口的 type id（老接口，匿名可用且数据齐全）
    const DISC_GENRE_TYPE = {
        剧情: 11, 喜剧: 24, 动作: 5, 爱情: 13, 科幻: 17, 悬疑: 10, 惊悚: 19, 恐怖: 20,
        犯罪: 3, 奇幻: 16, 冒险: 15, 战争: 22, 传记: 2, 历史: 4, 音乐: 14, 家庭: 28,
    };

    /**
     * 发现页两类数据源，各有所长，按筛选条件路由：
     *   选了「类型」→ 豆瓣类型榜 chart/top_list
     *       因为 search_subjects 的类型标签大多已废（喜剧 0 条、恐怖 0 条、动作 2 条）
     *   其它（地区 / 形态 / 排序）→ search_subjects，标签接口（华语/韩国/电影…都正常）
     */
    // 剧集只有这几个标签能用（实测：最新/经典/豆瓣高分 都是 0 条）
    const TV_COUNTRY_TAG = {
        中国大陆: '国产剧', 中国香港: '港剧', 韩国: '韩剧', 日本: '日剧', 美国: '美剧',
    };

    function discoverTagUrl(d) {
        const isTV = d.form === '电视剧';
        const type = isTV ? 'tv' : 'movie';
        // 剧集不能拿「电视剧」当标签（会返回 0 条），只能用它的固定标签集
        const tag = isTV
            ? (TV_COUNTRY_TAG[d.country] || '热门')
            : (d.country || d.tags[0] || d.form || '热门');
        return 'https://movie.douban.com/j/search_subjects' +
            '?type=' + type +
            '&tag=' + encodeURIComponent(tag) +
            '&sort=recommend' +
            '&page_limit=20&page_start=' + d.pageStart;
    }

    function discoverChartUrl(d, start, limit) {
        const typeId = DISC_GENRE_TYPE[d.genre] || 11;
        // 榜单只按评分排名，区间越宽越容易包含近年作品；排序在本地做
        const interval = d.sort === 'S' ? '100:90' : '90:80';
        return 'https://movie.douban.com/j/chart/top_list?type=' + typeId +
            '&interval_id=' + interval +
            '&action=&start=' + (start || 0) + '&limit=' + (limit || 100);
    }

    /** 榜单条目 → 卡片需要的字段（makeCard 用 title/cover/rate） */
    function mapChartItem(x) {
        return {
            id: x.id,
            title: x.title,
            cover: x.cover_url,
            rate: x.score,
            url: x.url,
            year: (x.release_date || '').slice(0, 4),
        };
    }

    async function loadDiscover(append) {
        const d = state.discover;
        const box = document.getElementById('discResults');
        if (d.loading) return;
        d.loading = true;
        // append 时不亮遮罩（滚到底自动续加载），也就无从取消
        let gen = null;
        if (!append) {
            d.pageStart = 0;
            d.done = false;
            d.seen = new Set();
            document.getElementById('viewDiscover').scrollTop = 0;   // 新筛选从头看
            gen = beginLoading(d.genre ? '加载豆瓣类型榜（' + d.genre + '）…' : '加载豆瓣推荐…');
        }
        try {
            // 豆瓣已对匿名访问 new_search_subjects 全面风控（返回「异常请求」），
            // 加 Cookie/Referer/UA 都无效。所以按条件走两个仍可用的老接口：
            //   选了类型 → 类型榜（标签接口的类型标签大多已废）
            //   其它     → 标签接口（地区/形态都正常）
            // 类型榜只有电影；剧集/综艺的类型标签豆瓣已停用（实测 0 条）
            const useChart = !!d.genre && d.form === '电影';
            let raw;
            if (useChart) {
                // 榜单按评分排名，近年片往往在 100 名开外，所以一次拉 100 条到本地池，
                // 排完序再分页展示（「最新上映」才可能看到 2023+ 的片）
                if (!append) { d.chartPool = []; d.chartIdx = 0; d.chartFetched = 0; }
                d.chartPool = d.chartPool || [];
                d.chartIdx = d.chartIdx || 0;
                if (d.chartIdx >= d.chartPool.length) {
                    const data = await fetchDoubanData(discoverChartUrl(d, d.chartFetched || 0, 100));
                    if (gen !== null && loadingCancelled(gen)) return;
                    const batch = (Array.isArray(data) ? data : []).map(mapChartItem);
                    if (d.sort === 'S') {
                        batch.sort((a, b) => parseFloat(b.rate || 0) - parseFloat(a.rate || 0));
                    } else if (d.sort === 'R') {
                        batch.sort((a, b) => String(b.year || '').localeCompare(String(a.year || '')));
                    }
                    d.chartPool = d.chartPool.concat(batch);
                    d.chartFetched = (d.chartFetched || 0) + 100;
                }
                raw = d.chartPool.slice(d.chartIdx, d.chartIdx + 20);
                d.chartIdx += raw.length;
            } else {
                const data = await fetchDoubanData(discoverTagUrl(d));
                if (gen !== null && loadingCancelled(gen)) return;
                raw = (data && (data.subjects || data.data)) || [];
            }
            const subs = raw.filter(it => {
                const key = it.id || it.title;
                if (!key || d.seen.has(key)) return false;
                d.seen.add(key);
                return true;
            });
            if (!append) {
                box.innerHTML = '';
                // 明确告诉用户这次「哪个条件生效、哪个被忽略了」，别让人以为筛选坏了
                const notes = [];
                if (useChart && d.country) notes.push('类型榜不支持地区筛选，已忽略「' + d.country + '」');
                if (!useChart && d.genre) notes.push('豆瓣已停用「' + d.form + ' · ' + d.genre + '」筛选，这里按「' + (d.country || d.form) + '」列出');
                if (notes.length) {
                    const tip = document.createElement('div');
                    tip.style.cssText = 'grid-column:1/-1;color:var(--gold);font-size:.85em;padding:0 0 1vw';
                    tip.textContent = notes.join('；');
                    box.appendChild(tip);
                }
            }
            if (!subs.length) {
                d.done = true;
                if (!append) {
                    box.innerHTML = `<div style="grid-column:1/-1;color:var(--text-dim);padding:2vw">该筛选组合暂无内容，换个条件试试</div>`;
                } else toast('已加载全部内容');
                return;
            }
            if (!useChart) d.pageStart += 20;
            subs.forEach(item => box.appendChild(makeCard({
                ...item,
                mediaType: d.form === '电视剧' ? 'tv' : 'movie',
            }, true)));
            if (box.children.length >= DISC_MAX_ITEMS) {
                d.done = true;
                toast(`已加载 ${box.children.length} 条，建议用筛选缩小范围`);
            }
        } catch (e) {
            if (!append) {
                box.innerHTML = `<div style="grid-column:1/-1;color:var(--text-dim);padding:2vw">加载失败（网络/代理问题），换个条件或稍后再试</div>`;
            } else toast('加载更多失败，稍后再试');
        } finally {
            d.loading = false;
            if (!append) hideLoading();
        }
    }

    // ============================================================
    //  10. 设置页（采集源 / 自定义源 / 开关 / 历史与配置）
    // ============================================================
    function renderSettings() {
        renderSrcChips();
        renderCustomChips();
        renderSubChips();
        renderToggleChips();
        renderProxyChips();
        renderDataChips();
    }

    // ---------- 网络代理端点（本地 / 自建远程）----------
    function renderProxyChips() {
        const box = document.getElementById('proxyChips');
        if (!box) return;
        box.innerHTML = '';
        // 显示用「用户配置的端点」，不是 PROXY_URL：APK 里 PROXY_URL 恒为同源 /proxy/
        const configured = window.VelioraProxyBase.get();
        const base = configured;
        const remote = !!window.VelioraProxyBase.isRemote();

        const info = chipBtn(remote ? '远程：' + base : '本地转发（默认）', () => {
            toast(remote
                ? '采集源 API 由该服务器发起，视频分片仍直连 CDN'
                : '采集源与播放列表由本机转发（Android 端为原生 OkHttp）');
        }, remote ? 'on' : '');
        box.appendChild(info);

        box.appendChild(chipBtn('设置远程代理', async () => {
            const v = await promptGate.open('代理服务器地址（留空恢复本地）', {
                charset: 'url',
                value: remote ? base : '',
            });
            if (v === null) return;
            const n = window.VelioraProxyBase.set(v.trim());
            if (!n) { toast('地址格式不对，示例：https://proxy.example.com'); return; }
            renderProxyChips();
            toast(n === window.VelioraProxyBase.DEFAULT
                ? '已恢复本地转发'
                : '已切换代理端点，搜一次试试');
        }, null, 'settings'));

        if (remote) {
            const hasAuth = /^[a-f0-9]{64}$/i.test(window.VelioraProxyBase.getAuthHash());
            box.appendChild(chipBtn(hasAuth ? '代理密码已设置' : '设置代理密码', async () => {
                const pwd = await promptGate.open('服务器的访问密码（部署脚本里设的 PASSWORD）', {
                    charset: 'url',
                });
                if (pwd === null) return;
                if (!pwd.trim()) {
                    window.VelioraProxyBase.setAuthHash('');
                    renderProxyChips();
                    toast('已清除代理密码（服务器无密码时才适用）');
                    return;
                }
                const hash = await sha256Hex(pwd.trim());
                window.VelioraProxyBase.setAuthHash(hash);
                renderProxyChips();
                toast('代理密码已保存');
            }, hasAuth ? 'on' : null, 'lock'));
        }

        box.appendChild(chipBtn('测试代理连通', async () => {
            toast('正在测试代理端点…');
            // 用「真实采集源接口」当探测目标：白名单开着时也只有它能通
            const probeTarget = (() => {
                const k = getSources()[0];
                const base = k ? sourceBaseOf(k) : '';
                if (!base) return '';
                return base.replace(/\/$/, '') + '/?ac=videolist&wd=' + encodeURIComponent('爱情');
            })();
            const r = await window.VelioraProxyBase.probe('', 8000, probeTarget || undefined);
            if (r.ok) { toast('代理正常：' + r.ms + 'ms（经 ' + (remote ? '远程服务器' : '本机') + '）'); return; }
            if (r.status === 401) toast('鉴权失败：' + (r.detail || '代理密码不对，请重新输入'));
            else if (r.status === 403) toast('代理拒绝：' + (r.detail || '目标域名不在服务器白名单'));
            else toast('代理不可用：' + r.error + (r.detail ? ' · ' + r.detail : '') + (remote ? '，检查地址与服务器状态' : ''));
        }, null, 'check'));

        // 白名单：让代理只能抓你自己的采集站。密码万一泄露也当不了梯子。
        box.appendChild(chipBtn('生成域名白名单', () => {
            const list = buildAllowHostsArg();
            const real = list.split(',').filter(h => h && !/douban(io)?\.com$/i.test(h));
            if (!real.length) {
                toast('没找到采集源域名：请先在「设置 → 自定义源」添加源，再生成白名单');
                return;
            }
            const cmd = "cd /opt/veliora && " +
                "(grep -q '^ALLOW_HOSTS=' .env " +
                "&& sed -i 's|^ALLOW_HOSTS=.*|ALLOW_HOSTS=" + list + "|' .env " +
                "|| echo 'ALLOW_HOSTS=" + list + "' >> .env) " +
                "&& systemctl restart veliora-proxy && systemctl is-active veliora-proxy";
            copyText(cmd, '白名单命令已复制：' + real.length + ' 个源域名 + 豆瓣，到 VPS 上以 root 执行');
        }, null, 'shield'));

        if (remote) {
            box.appendChild(chipBtn('恢复本地代理', () => {
                window.VelioraProxyBase.set('');
                renderProxyChips();
                toast('已恢复本地转发');
            }, 'warn', 'close'));
        }
    }

    // ---------- 源健康分（体检结果持久化）----------
    // 体检以前只弹一次结果就没了，下次照样不知道哪个源能用。
    // 存下来后：源列表直接显示延迟、可一键只留健康源、搜索结果优先用健康源。
    const HEALTH_KEY = 'sourceHealthV1';
    const HEALTH_STALE_MS = 7 * 24 * 60 * 60 * 1000;   // 超过 7 天视为过期

    function getHealthMap() {
        try { return JSON.parse(localStorage.getItem(HEALTH_KEY) || '{}') || {}; }
        catch (e) { return {}; }
    }

    function saveHealth(key, rec) {
        const m = getHealthMap();
        m[key] = Object.assign({ ts: Date.now() }, rec);
        try { localStorage.setItem(HEALTH_KEY, JSON.stringify(m)); } catch (e) {}
    }

    /** 健康分：越小越好；未体检=null；体检失败=Infinity */
    function healthScore(key) {
        const h = getHealthMap()[key];
        if (!h) return null;
        if (Date.now() - (h.ts || 0) > HEALTH_STALE_MS) return null;
        return h.ok ? (h.ms || 0) : Infinity;
    }

    function healthBadge(key) {
        const h = getHealthMap()[key];
        if (!h || Date.now() - (h.ts || 0) > HEALTH_STALE_MS) return '';
        if (!h.ok) return ' ✘';
        const ms = h.ms || 0;
        return ms > 4000 ? ' 慢' : (ms > 1500 ? ' ' + (ms / 1000).toFixed(1) + 's' : ' 快');
    }

    // 订阅源与手工源都落在 customAPIs，用 subscriptionId 区分：
    // 「自定义源」区只管手工源，订阅源在「TVBOX 订阅」区单独管理。
    function isManualCustom(api) { return !api || !api.subscriptionId; }


    /**
     * 从当前所有源地址里提取主机名，拼成服务端白名单参数。
     * 用途：VPS 上设了 ALLOW_HOSTS 后就只能抓这些站——即使密码泄露也当不了梯子。
     * 顺带把豆瓣（走本机代理，但同一份名单留着不冲突）也算进去。
     */
    function buildAllowHostsArg() {
        // 除源域名外，这几个是功能必需：豆瓣（图床+接口）、爱奇艺/百度（拼音联想）。
        // 旧版生成器只带豆瓣，结果一开白名单首字母搜索就全空。
        const hosts = new Set([
            'douban.com', 'doubanio.com',
            'suggest.video.iqiyi.com', 'suggestion.baidu.com',
        ]);
        const addHost = (api) => {
            if (!api) return;
            try {
                const h = new URL(api).hostname.toLowerCase().replace(/^www\./, '');
                if (!h || /(^|\.)example\.(com|org|net)$/i.test(h)) return;   // 模板占位符
                hosts.add(h);
            } catch (e) { /* 非法地址忽略 */ }
        };
        Object.values(window.API_SITES || {}).forEach(s => { if (s && s.api) addHost(s.api); });
        // 真正在用的源（自定义源 + TVBOX 订阅导入的）都在 customAPIs 里
        (getCustomAPIs() || []).forEach(c => { if (c && c.url) addHost(c.url); });
        return Array.from(hosts).sort().join(',');
    }

    function renderSrcChips() {
        const sel = new Set(getSelected());
        const entries = Object.entries(window.API_SITES || {}).filter(([k]) => k !== 'custom');
        const act = document.getElementById('srcActions');
        act.innerHTML = '';
        act.appendChild(chipBtn('全选普通源', () => {
            const normal = entries.filter(([, s]) => !s.adult).map(([k]) => k);
            setSelected(normal.concat(getSelected().filter(k => k.startsWith('custom_'))));
            renderSettings();
        }, null, 'check'));
        act.appendChild(chipBtn('全不选', () => {
            setSelected([]);
            renderSettings();
        }, null, 'close'));
        // 每次搜索打几个源：直接影响出结果速度，所以放在最显眼的位置
        const mode = searchSrcMode();
        act.appendChild(chipBtn('搜索' + mode.label, () => {
            const i = SEARCH_SRC_MODES.findIndex(m => m.key === mode.key);
            const next = SEARCH_SRC_MODES[(i + 1) % SEARCH_SRC_MODES.length];
            setSearchSrcMode(next.key);
            renderSrcChips();
            toast(next.n ? '搜索改为' + next.label + '，出结果更快' : '搜索改为全部源，会更慢但更全');
        }, mode.key === 'all' ? 'warn' : null, 'settings'));

        // 源太多时的正解：先体检，再一键把坏的剔掉，别让人对着 20 个开关瞎勾
        const checked = Object.keys(getHealthMap()).length;
        if (checked) {
            act.appendChild(chipBtn('只留健康源', () => {
                const keep = getSelected().filter(k => {
                    const sc = healthScore(k);
                    return sc === null || sc !== Infinity;    // 没体检过的保留，坏源剔除
                });
                const dropped = getSelected().length - keep.length;
                setSelected(keep);
                renderSettings();
                toast(dropped ? `已剔除 ${dropped} 个不可用源` : '当前选中的源都是健康的');
            }, null, 'shield'));
        }

        const box = document.getElementById('srcChips');
        box.innerHTML = '';
        entries.forEach(([key, site]) => {
            if (site.adult && (typeof HIDE_BUILTIN_ADULT_APIS !== 'undefined') && HIDE_BUILTIN_ADULT_APIS) return;
            box.appendChild(chipBtn(
                site.name + healthBadge(key) + (site.adult ? ' ⚠18+' : ''),
                () => toggleSource(key),
                sel.has(key) ? 'on' : '',
                sel.has(key) ? 'check' : null));
        });
        document.getElementById('srcCount').textContent = `（已选 ${getSources().length} 个）`;
    }

    function toggleSource(key) {
        const sel = getSelected();
        setSelected(sel.includes(key) ? sel.filter(k => k !== key) : sel.concat(key));
        syncYellowFilterWithAdult();
        renderSettings();
        setTimeout(() => {   // 重渲染后焦点回到该源
            const target = [...document.querySelectorAll('#srcChips .chip, #customChips .chip')]
                .find(c => c.textContent.trim().startsWith(
                    key.startsWith('custom_') ? (getCustomAPIs()[+key.slice(7)] || {}).name || '' : API_SITES[key].name));
            if (target) setFocus(target);
        }, 60);
    }

    let customDelMode = false;
    function renderCustomChips() {
        const box = document.getElementById('customChips');
        box.innerHTML = '';
        const sel = new Set(getSelected());
        const customs = getCustomAPIs();
        customs.forEach((api, i) => {
            if (!isManualCustom(api)) return;   // 订阅源在「TVBOX 订阅」区渲染
            const key = 'custom_' + i;
            box.appendChild(chipBtn(
                api.name + (api.isAdult ? ' ⚠18+' : ''),
                () => {
                    if (customDelMode) {
                        removeCustomSource(i);
                        toast('已删除：' + api.name);
                        return;
                    }
                    toggleSource(key);
                },
                customDelMode ? 'warn' : (sel.has(key) ? 'on' : ''),
                customDelMode ? 'close' : (sel.has(key) ? 'check' : null)));
        });
        box.appendChild(chipBtn('添加自定义源', addCustomSource, null, 'add'));
        if (manualCountOf(customs) > 0) box.appendChild(chipBtn('源体检', healthCheckSources, null, 'check'));
        const manualCount = customs.filter(isManualCustom).length;
        if (manualCount) {
            box.appendChild(chipBtn(customDelMode ? '完成' : '删除源', () => {
                customDelMode = !customDelMode;
                renderCustomChips();
                setTimeout(() => setFocus(document.querySelector('#customChips .chip')), 60);
            }, customDelMode ? 'warn' : '', customDelMode ? 'check' : 'del'));
        } else if (!manualCount && !customDelMode) {
            const hint = document.createElement('span');
            hint.className = 'chips-label';
            hint.textContent = '未添加自定义源';
            box.appendChild(hint);
        }
    }

    function manualCountOf(customs) {
        return (customs || []).filter(isManualCustom).length;
    }

    /**
     * 源体检：对每个已选源发一次真实搜索，报告「结果条数 / 错误原因」。
     * 用于回答「为什么加了源还是搜不到」——区分网络不通、鉴权失败、不支持搜索、无结果。
     */

    // ---------- 片名归一化 ----------
    // 豆瓣叫「小猪佩奇 第八季」，采集站常写「小猪佩奇第8季」「小猪佩奇 第8季 国语」。
    // 严格字符串相等会让「明明有却一个都匹配不上」，所以比较前先归一化。
    const CN_NUM = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };

    function cnSeasonToDigits(t) {
        return t.replace(/第([一二三四五六七八九十]{1,3})(?=[季部集])/g, (m, cn) => {
            if (cn.length === 1) return '第' + (CN_NUM[cn] || cn);
            if (cn === '十') return '第10';
            if (cn[0] === '十') return '第1' + CN_NUM[cn[1]];               // 十一~十九
            if (cn[1] === '十' && cn.length === 2) return '第' + CN_NUM[cn[0]] + '0';  // 二十/三十
            if (cn[1] === '十') return '第' + CN_NUM[cn[0]] + CN_NUM[cn[2]];           // 二十一
            return m;
        });
    }

    function normTitle(s) {
        let t = String(s || '');
        t = t.replace(/[０-９]/g, c => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));  // 全角数字
        t = cnSeasonToDigits(t);
        t = t.replace(/[\s\u3000]+/g, '');
        // 去掉标点与括号本身（保留括号里的内容，否则「（第八季）」会被整段丢掉）
        t = t.replace(/[()（）【】\[\]〈〉《》·・:：\-—_.,，。!！?？'"“”‘’、|\/\\]/g, '');
        // 去掉与片名无关的版本后缀
        t = t.replace(/(国语|粤语|普通话|中文字幕|中字|高清|超清|蓝光|完整版|未删减|无删减|全集|连载|更新至第?\d+[集话期]?)/g, '');
        return t.toLowerCase();
    }

    /** 两个片名是否指同一部片：归一化后相等，或仅差一个「第 N 季/部/集」 */
    function titleMatches(a, b) {
        const na = normTitle(a), nb = normTitle(b);
        if (!na || !nb) return false;
        if (na === nb) return true;
        const long = na.length >= nb.length ? na : nb;
        const short = na.length >= nb.length ? nb : na;
        if (long.startsWith(short) && /^第\d+[季部集]$/.test(long.slice(short.length))) return true;
        return false;
    }

    async function healthCheckSources() {
        const keys = getSources();
        if (!keys.length) { toast('没有已选中的源'); return; }
        const q = (state.query || '').trim() || '爱情';
        const rows = new Array(keys.length);
        const t0 = Date.now();
        const BUDGET_MS = 15000;    // 整轮总预算：到点就收，绝不让用户干等
        const PER_TIMEOUT = 5000;   // 单个源上限
        const CONCURRENCY = 8;      // 20 个源约 3 轮，正常 10s 内出结果
        let next = 0, done = 0;
        const gen = beginLoading('正在体检 ' + keys.length + ' 个源…');
        showLoading('正在体检 0/' + keys.length + ' 个源（关键词：' + q + '）…');

        const worker = async () => {
            while (true) {
                const i = next++;
                if (i >= keys.length) return;
                if (loadingCancelled(gen)) return;
                const k = keys[i];
                const obj = sourceObjOf(k);
                const name = obj.name || k;
                const base = sourceBaseOf(k);
                if (!base) { rows[i] = [name, '✘ 源地址缺失']; continue; }
                const left = BUDGET_MS - (Date.now() - t0);
                if (left <= 500) { rows[i] = [name, '— 跳过（本轮超预算）']; continue; }
                const r = await probeOneSource(base, q, Math.min(PER_TIMEOUT, left));
                rows[i] = r.ok ? [name, '✔ ' + r.n + ' 条 · ' + r.ms + 'ms'] : [name, '✘ ' + r.msg];
                saveHealth(k, { ok: !!r.ok, ms: r.ms || 0, n: r.n || 0, msg: r.msg || '' });
                done++;
                if (!loadingCancelled(gen)) {
                    showLoading('正在体检 ' + done + '/' + keys.length + ' 个源…');
                }
            }
        };
        await Promise.all(Array.from({ length: Math.min(CONCURRENCY, keys.length) }, worker));
        if (loadingCancelled(gen)) return;
        hideLoading();
        const okCount = rows.filter(r => r && r[1] && r[1].charAt(0) === '✔').length;
        const html = '<div style="text-align:left">' +
            '<div style="margin-bottom:0.6em;font-weight:800">' + okCount + '/' + keys.length +
            ' 个源可用 · 用时 ' + Math.round((Date.now() - t0) / 1000) + 's</div>' +
            rows.map(function (r) {
                if (!r) return '';
                return '<div style="margin:0.25em 0"><b>' + esc(r[0]) + '</b>　' + esc(r[1]) + '</div>';
            }).join('') +
            '<div style="margin-top:0.8em;color:var(--text-dim);font-size:0.85em">经 ' +
            (isRemoteProxy() ? '远程代理' : '本机代理') + ' · 关键词「' + esc(q) + '」</div></div>';
        renderSettings();   // 让源列表上的健康标记立刻生效
        await optGate.open(html, [{ text: '关闭', value: true }]);
    }

    /** 取源的配置对象（内置源在 API_SITES，自定义源在 customAPIs） */
    function sourceObjOf(key) {
        if (String(key).startsWith('custom_')) {
            return getCustomAPIs()[+String(key).slice(7)] || {};
        }
        return (window.API_SITES || {})[key] || {};
    }

    /** 取源的接口基地址 */
    function sourceBaseOf(key) {
        const obj = sourceObjOf(key);
        return String(key).startsWith('custom_') ? (obj.url || '') : (obj.api || '');
    }

    async function probeOneSource(base, q, timeoutMs) {
        const url = base + '?ac=videolist&wd=' + encodeURIComponent(q);
        const limit = timeoutMs || 8000;
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), limit);
        const t0 = Date.now();
        try {
            const res = await fetch(await withProxyAuth(proxyBase() + encodeURIComponent(url)), { signal: ctrl.signal });
            const ms = Date.now() - t0;
            if (!res.ok) {
                const body = await res.text().catch(() => '');
                return { ok: false, ms: ms, msg: 'HTTP ' + res.status + (body ? ' · ' + body.slice(0, 40) : '') };
            }
            const text = await res.text();
            try {
                const j = window.VelioraTVBox.parseLenientJson(text);
                if (j && Array.isArray(j.list)) return { ok: true, n: j.list.length, ms: ms, msg: '' };
            } catch (e) {}
            if (/暂不支持|not\s*support/i.test(text)) return { ok: false, ms: ms, msg: '不支持关键词搜索' };
            return { ok: false, ms: ms, msg: '返回非 API 数据: ' + text.slice(0, 40).replace(/\s+/g, ' ') };
        } catch (e) {
            const msg = (e && e.name === 'AbortError') ? '超时' : ((e && e.message) || '请求失败');
            return { ok: false, ms: Date.now() - t0, msg: msg + '（上限 ' + Math.round(limit / 1000) + 's）' };
        } finally {
            clearTimeout(timer);
        }
    }

    async function addCustomSource() {
        const max = (typeof CUSTOM_API_CONFIG !== 'undefined' && CUSTOM_API_CONFIG.maxSources) || 5;
        // 订阅导入的源不占用手工源名额
        if (getCustomAPIs().filter(isManualCustom).length >= max) {
            toast(`最多支持 ${max} 个手工自定义源（订阅导入的不占用名额）`);
            return;
        }
        // 先问地址：用户手里拿到的就是一条 URL；名称留空自动取域名
        let url = await promptGate.open('API 地址（粘贴后按确定）', { charset: 'url' });
        if (url === null) return;
        url = String(url).trim().replace(/\/+$/, '');
        if (!url) { toast('地址不能为空'); return; }
        if (!/^https?:\/\/.+/i.test(url)) { toast('地址需以 http:// 或 https:// 开头，收到：' + url.slice(0, 36)); return; }
        let derived = '';
        try { derived = new URL(url).hostname.replace(/^www\./, ''); } catch (e) {}
        let name = await promptGate.open('源名称（留空则用 ' + (derived || '域名') + '）');
        if (name === null) return;
        name = String(name || '').trim() || derived || ('自定义源' + (getCustomAPIs().length + 1));
        const isAdult = await optGate.open('该源的内容类型？', [
            { text: '普通资源站', value: false },
            { text: '成人资源站 ⚠', value: true, cls: 'warn' },
        ]);
        if (isAdult === null) return;
        const apis = getCustomAPIs();
        apis.push({ name, url, isAdult });
        store.set('customAPIs', apis);
        setSelected(getSelected().concat('custom_' + (apis.length - 1)));
        syncYellowFilterWithAdult();
        renderSettings();
        setTimeout(() => setFocus(document.querySelector('#customChips .chip')), 60);

        // 加完立刻实测一次，直接告诉用户这个源到底能不能用（比“加了没变化”有用）
        toast('已添加：' + name + '，正在实测…');
        const q = (state.query || '').trim() || '爱情';
        const r = await probeOneSource(url, q);
        if (r.ok) toast('源可用：' + name + ' 返回 ' + r.n + ' 条（' + r.ms + 'ms）');
        else toast('已添加但实测失败：' + r.msg + '（可到「源体检」复查）');
    }

    function removeCustomSource(idx) {
        const apis = getCustomAPIs();
        apis.splice(idx, 1);
        store.set('customAPIs', apis);
        // 删除后 custom_N 序号前移，重新映射 selectedAPIs
        const sel = [];
        getSelected().forEach(k => {
            if (!k.startsWith('custom_')) { sel.push(k); return; }
            const i = parseInt(k.slice(7), 10);
            if (i < idx) sel.push(k);
            else if (i > idx) sel.push('custom_' + (i - 1));
        });
        setSelected(sel);
        if (!apis.length) customDelMode = false;
        renderSettings();
        setTimeout(() => setFocus(document.querySelector('#customChips .chip')), 60);
    }

    // ---------- TVBOX 订阅（订阅层：解析/缓存/自动刷新都在 js/subscription.js） ----------
    function fmtDateTime(ts) {
        if (!ts) return '从未';
        const d = new Date(ts);
        const p = n => String(n).padStart(2, '0');
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
    }

    function subLabel(sub) {
        return sub.name || (() => { try { return new URL(sub.url).hostname; } catch (e) { return sub.url; } })();
    }

    function renderSubChips() {
        const box = document.getElementById('subChips');
        if (!box) return;
        const V = window.VelioraSubscriptions;
        if (!V) {
            box.innerHTML = '<span class="chips-label">订阅模块未加载</span>';
            return;
        }
        box.innerHTML = '';
        const subs = V.getSubscriptions();
        if (!subs.length) {
            const hint = document.createElement('span');
            hint.className = 'chips-label';
            hint.textContent = '未添加 TVBOX 订阅';
            box.appendChild(hint);
        }

        subs.forEach(sub => {
            const refreshing = V.isRefreshing(sub.id);
            const label = document.createElement('span');
            label.className = 'chips-label';
            label.textContent = subLabel(sub);
            box.appendChild(label);

            box.appendChild(chipBtn(sub.enabled === false ? '已停用' : '已启用', () => {
                V.setEnabled(sub.id, sub.enabled === false);
                renderSubChips();
                setTimeout(() => setFocus(document.querySelector('#subChips .chip')), 60);
            }, sub.enabled === false ? 'warn' : 'on', sub.enabled === false ? 'close' : 'check'));

            box.appendChild(chipBtn(refreshing ? '正在刷新…' : '立即刷新', () => refreshSubscriptionFlow(sub.id),
                refreshing ? 'disabled' : '', refreshing ? null : 'upload'));

            box.appendChild(chipBtn('删除订阅', async () => {
                const ok = await optGate.open(`确定删除订阅「${subLabel(sub)}」？`, [
                    { text: '取消', value: null },
                    { text: '删除', value: true, cls: 'warn' },
                ]);
                if (!ok) return;
                V.removeSubscription(sub.id);
                toast('订阅已删除，手工源不受影响');
                renderSubChips();
                setTimeout(() => setFocus(document.querySelector('#subChips .chip')), 60);
            }, 'warn', 'del'));

            const status = document.createElement('span');
            status.className = 'chips-label';
            status.style.flexBasis = '100%';
            let text = `最后刷新：${fmtDateTime(sub.lastRefreshAt)}`;
            if (sub.lastSuccessAt) text += ` ・ 最后成功：${fmtDateTime(sub.lastSuccessAt)}`;
            if (sub.counts && typeof sub.counts.imported === 'number' && window.VelioraTVBox) {
                text += ' ・ ' + window.VelioraTVBox.describeStats(sub.counts);
            } else if (sub.counts && typeof sub.counts.imported === 'number') {
                text += ` ・ 导入 ${sub.counts.imported} 个可用源`;
            }
            if (sub.lastError) text += ` ・ 失败：${sub.lastError}`;
            status.textContent = text;
            box.appendChild(status);

            // 该订阅当前导入的源（可单独启用/停用，不影响手工源）
            V.getSubscriptionSources(sub.id).forEach(src => {
                const el = chipBtn(src.name + (src.isAdult ? ' ⚠18+' : ''), null,
                    src.selected ? 'on' : '', src.selected ? 'check' : null);
                el.onclick = () => {
                    const cur = getSelected();
                    const on = cur.includes(src.key);
                    setSelected(on ? cur.filter(k => k !== src.key) : cur.concat(src.key));
                    syncYellowFilterWithAdult();
                    el.classList.toggle('on', !on);
                    el.innerHTML = (on ? '' : icon('check')) + ' ' + esc(src.name + (src.isAdult ? ' ⚠18+' : ''));
                    renderSrcCount();
                };
                box.appendChild(el);
            });
        });

        box.appendChild(chipBtn('添加订阅', addSubscriptionFlow, null, 'add'));
    }

    function renderSrcCount() {
        const el = document.getElementById('srcCount');
        if (el) el.textContent = `（已选 ${getSources().length} 个）`;
    }

    async function addSubscriptionFlow() {
        const V = window.VelioraSubscriptions;
        if (!V) { toast('订阅模块未加载'); return; }
        const url = await promptGate.open('TVBOX 订阅地址（如 …/tvbox.json）', { charset: 'url' });
        if (!url) return;
        let sub;
        try {
            sub = V.addSubscription(url);
        } catch (e) {
            toast('添加失败：' + e.message);
            return;
        }
        await refreshSubscriptionFlow(sub.id, true);
    }

    async function refreshSubscriptionFlow(id, isNew) {
        const V = window.VelioraSubscriptions;
        if (!V) { toast('订阅模块未加载'); return; }
        if (V.isRefreshing(id)) { toast('正在刷新，请稍候…'); return; }
        const gen = beginLoading(isNew ? '正在导入订阅…' : '正在刷新订阅…');
        renderSubChips();
        try {
            const r = await V.refreshSubscription(id, { manual: true });
            if (loadingCancelled(gen)) return;
            const stats = r && r.stats;
            let msg = `刷新成功，共导入 ${r.imported} 个可用源`;
            if (stats && stats.skipped) msg += `，跳过 ${stats.skipped} 个不支持/无效的条目`;
            toast(msg);
        } catch (e) {
            if (loadingCancelled(gen)) return;
            toast('刷新失败，已保留上次成功的数据');
        } finally {
            hideLoading();
            renderSubChips();
        }
    }

    function renderToggleChips() {
        const box = document.getElementById('toggleChips');
        box.innerHTML = '';
        const adult = hasAdultSelected();

        const yellowOn = localStorage.getItem('yellowFilterEnabled') === 'true';
        box.appendChild(chipBtn(`黄色内容过滤：${yellowOn ? '开' : '关'}`, () => {
            if (adult) { toast('已选择成人源，过滤功能不可用'); return; }
            localStorage.setItem('yellowFilterEnabled', yellowOn ? 'false' : 'true');
            renderToggleChips();
            setTimeout(() => setFocus(document.querySelector('#toggleChips .chip')), 60);
        }, (yellowOn ? 'on' : '') + (adult ? ' disabled' : '')));

        const adOn = localStorage.getItem(PLAYER_CONFIG.adFilteringStorage) !== 'false';
        box.appendChild(chipBtn(`分片广告过滤：${adOn ? '开' : '关'}`, () => {
            localStorage.setItem(PLAYER_CONFIG.adFilteringStorage, adOn ? 'false' : 'true');
            renderToggleChips();
            setTimeout(() => setFocus(document.querySelectorAll('#toggleChips .chip')[1]), 60);
        }, adOn ? 'on' : ''));

        const dbOn = localStorage.getItem('doubanEnabled') !== 'false';
        box.appendChild(chipBtn(`首页豆瓣推荐：${dbOn ? '开' : '关'}`, () => {
            localStorage.setItem('doubanEnabled', dbOn ? 'false' : 'true');
            state.homeStale = true;
            renderToggleChips();
            setTimeout(() => setFocus(document.querySelectorAll('#toggleChips .chip')[2]), 60);
        }, dbOn ? 'on' : ''));
    }

    function renderDataChips() {
        const box = document.getElementById('dataChips');
        box.innerHTML = '';
        box.appendChild(chipBtn('清空观看历史', async () => {
            const ok = await optGate.open('确定清空全部观看历史？', [
                { text: '取消', value: null },
                { text: '清空', value: true, cls: 'warn' },
            ]);
            if (!ok) return;
            localStorage.removeItem('viewingHistory');
            localStorage.removeItem(LAST_PLAYED_KEY);
            lastPlayed = null;
            toast('观看历史已清空');
        }, 'warn', 'del'));
        box.appendChild(chipBtn('清空搜索历史', () => {
            localStorage.removeItem(SEARCH_HISTORY_KEY);
            renderSearchHistoryChips();
            toast('搜索历史已清空');
        }, 'warn', 'del'));
        // 某些源被短时网络抖动误判进冷却后，用户可一键恢复，不用等 5 分钟
        box.appendChild(chipBtn('重置采集源健康状态', () => {
            if (window.sourceHealth) window.sourceHealth.resetSourceHealth();
            toast('已重置，下次搜索会重试全部采集源');
        }, 'warn', 'del'));
        box.appendChild(chipBtn('导出配置', exportConfig, null, 'download'));
        box.appendChild(chipBtn('从 URL 导入配置', importConfigFromUrl, null, 'upload'));
        box.appendChild(chipBtn('导入配置文件', () => {
            const input = document.getElementById('importFileInput');
            if (input) input.click();
        }, null, 'upload'));
    }

    // ---------- 配置导入 / 导出（格式与上游 app.js 完全兼容） ----------
    async function sha256Hex(str) {
        if (window._jsSha256) return window._jsSha256(str);
        return await window.sha256(str);
    }

    async function exportConfig() {
        const items = {};
        ['selectedAPIs', 'customAPIs', 'yellowFilterEnabled', 'adFilteringEnabled',
         'doubanEnabled', 'hasInitializedDefaults', 'viewingHistory', SEARCH_HISTORY_KEY,
         'veliora_subscriptions_v1', 'veliora_subscription_cache_v1',
         'searchSourceMode',
         // 代理配置必须一起带：端点 + 密码哈希。换设备后不重新输密码就能直接用。
         // 注意这里存的是 SHA-256 哈希（64 位十六进制），不是明文密码。
         (window.VelioraProxyBase && window.VelioraProxyBase.KEY) || 'velioraProxyBase',
         'velioraProxyAuth',
         // 老版本把密码哈希写在这里（proxy-auth.js 的站点密码路径），一起导出才不会丢
         'proxyAuthHash', 'passwordHash', 'passwordVerified']
            .forEach(key => {
                const v = localStorage.getItem(key);
                if (v !== null) items[key] = v;
            });
        const times = Date.now().toString();
        const config = { name: 'Veliora-Settings', time: times, cfgVer: '1.0.0', data: items };
        config.hash = await sha256Hex(JSON.stringify(config.data));
        const fileName = 'Veliora-Settings_' + times + '.json';
        const text = JSON.stringify(config);
        // 明确告知：文件里有凭证哈希，别随手外传
        const hasCred = !!(items.velioraProxyAuth || items.proxyAuthHash || items.passwordHash);
        const credNote = hasCred ? '（含代理端点与密码哈希，勿外传）' : '（未设置代理密码）';

        // Android TV：WebView 不处理 blob: 下载，<a download> 点下去会被静默丢弃
        // （以前只弹「已导出」但什么都没发生）。走原生桥写真实文件，并把路径提示出来。
        if (window.AndroidTV && typeof window.AndroidTV.saveTextFile === 'function') {
            let saved = '';
            try { saved = window.AndroidTV.saveTextFile(fileName, text) || ''; } catch (e) {}
            if (saved) { toast('配置已导出到：' + saved + credNote); return; }
        }

        const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
        const url = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = fileName;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        toast('配置已导出（浏览器下载目录）' + credNote);
    }

    async function applyImportedConfig(config) {
        // 兼容改名前导出的 LibreTV-Settings 备份
        if (!config || !['Veliora-Settings', 'LibreTV-Settings'].includes(config.name)) throw new Error('配置文件格式不正确');
        const dataHash = await sha256Hex(JSON.stringify(config.data));
        if (dataHash !== config.hash) throw new Error('配置文件哈希值不匹配');
        for (const item in config.data) localStorage.setItem(item, config.data[item]);
        toast('配置导入成功，即将刷新页面');
        setTimeout(() => window.location.reload(), 1500);
    }

    // ---------- 配置导入：URL 抓取（Android 走原生桥绕开 CORS） ----------
    const androidFetchPending = new Map();
    // 原生抓完文本后回调这里；没有这个全局函数的旧 APK / 网页版自然回退 fetch
    window.__velioraFetchText = function (id, text) {
        const cb = androidFetchPending.get(id);
        if (cb) cb(text || '');   // 删除/去重交给 done，这里不要先删，否则 done 里的判断会落空
    };
    function androidFetchText(url) {
        return new Promise((resolve) => {
            const id = 'f' + Date.now() + '_' + Math.floor(Math.random() * 1e6);
            const done = (t) => {
                if (!androidFetchPending.has(id)) return;   // 回调与超时只会resolve一次
                androidFetchPending.delete(id);
                resolve(t);
            };
            androidFetchPending.set(id, done);
            try { window.AndroidTV.fetchText(url, id); }
            catch (e) { done(''); }
            setTimeout(() => done(''), 20000);   // 原生没回就放弃，别一直挂着
        });
    }

    /**
     * 取配置文本：Android 优先原生桥（浏览器 fetch 受同源策略限制，局域网静态
     * 服务器一般不带 CORS 头，会被拦成 Failed to fetch）；失败或网页版再回退 fetch。
     */
    async function fetchConfigText(url) {
        if (window.AndroidTV && typeof window.AndroidTV.fetchText === 'function') {
            const text = await androidFetchText(url);
            if (text) return text;
        }
        const res = await fetch(url, { mode: 'cors', headers: { 'Accept': 'application/json' } });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        return await res.text();
    }

    // 从 URL 导入配置时的默认地址：局域网里的配置文件服务器，起手预填好，
    // 电视遥控器输入一长串 URL 很费劲，多数情况下直接按「确定」就行
    const DEFAULT_CONFIG_URL = 'http://192.168.3.15:8005/1.json';

    async function importConfigFromUrl() {
        const url = await promptGate.open('配置文件 URL', { charset: 'url', value: DEFAULT_CONFIG_URL });
        if (!url) return;
        const gen = beginLoading('正在导入配置…');
        try {
            const text = await fetchConfigText(url);
            if (loadingCancelled(gen)) return;         // 取消了就不落盘，也不 reload
            let json;
            try { json = JSON.parse(text); }
            catch (e) { throw new Error('文件内容不是合法 JSON'); }
            await applyImportedConfig(json);
        } catch (e) {
            const msg = (e && e.message) || '未知错误';
            if (/Failed to fetch|NetworkError|Load failed/i.test(msg)) {
                // 网页版没原生桥时，服务器缺 CORS 头会走到这里
                toast('导入失败：读不到该地址（网页版服务器需返回 Access-Control-Allow-Origin: *）');
            } else {
                toast('导入失败：' + msg);
            }
        } finally { hideLoading(); }
    }

    function bindImportFile() {
        const input = document.getElementById('importFileInput');
        if (!input) return;
        input.addEventListener('change', async () => {
            const file = input.files && input.files[0];
            input.value = '';
            if (!file) return;
            try {
                if (file.size > 1024 * 1024 * 10) throw new Error('文件大小超过 10MB');
                const text = await file.text();
                await applyImportedConfig(JSON.parse(text));
            } catch (e) {
                toast('导入失败：' + (e.message || '文件格式错误'));
            }
        });
    }

    // ============================================================
    //  11. 免责声明（首次使用展示，hasSeenDisclaimer 与上游同键）
    // ============================================================
    async function maybeShowDisclaimer() {
        if (localStorage.getItem('hasSeenDisclaimer')) return;
        await optGate.open(`
            <div class="disclaimer-text">
                <h3>使用声明</h3>
                <p><b>服务性质：</b>Veliora 仅提供视频搜索服务，不直接提供、存储或上传任何视频内容，所有搜索结果均来自第三方公开接口。</p>
                <p><b>用户责任：</b>使用本服务时须遵守相关法律法规，不得利用搜索结果从事侵权行为。</p>
                <p><b>内容过滤：</b>可在「设置」中开启黄色内容过滤与广告过滤。</p>
            </div>`,
            [{ text: '我已阅读并同意', value: true }],
            { dismissable: false });
        localStorage.setItem('hasSeenDisclaimer', 'true');
    }

    // ============================================================
    //  12. 密码门（遥控器可操作，复用 password.js）
    // ============================================================
    const pwGate = {
        active: false,
        value: '',
        upper: false,
        onKey() {},
        open() {
            if (!window.isPasswordProtected || !isPasswordProtected()) return;
            if (isPasswordVerified && isPasswordVerified()) return;
            this.active = true;
            this.value = '';
            this.upper = false;
            const c = document.getElementById('loading');
            overlayEl = c;
            c.classList.remove('hidden');

            // 网页/桌面：真 input 才能粘贴密码（遥控器场景继续用软键盘）
            if (!NATIVE_TV()) {
                c.innerHTML = `
                    <div style="font-size:1.6vw;font-weight:800">需要访问密码</div>
                    <input class="prompt-input" id="pwInput" type="password" spellcheck="false"
                           autocomplete="current-password" style="text-align:center">
                    <div class="chips" id="pwActions"></div>`;
                const inp = document.getElementById('pwInput');
                inp.addEventListener('input', () => { this.value = inp.value; });
                inp.addEventListener('keydown', ev => {
                    if (ev.key === 'Enter') { ev.preventDefault(); this.submit(); }
                });
                const act = document.getElementById('pwActions');
                act.appendChild(chipBtn('粘贴', async () => {
                    try {
                        const t = await navigator.clipboard.readText();
                        if (t) { this.value += t; this.render(); toast('已粘贴'); }
                    } catch (e) { toast('浏览器不允许读剪贴板，请按 Ctrl/⌘+V'); }
                }, null, 'copy'));
                act.appendChild(chipBtn('确定', () => this.submit(), 'on', 'check'));
                this.onKey = (e) => {
                    if (document.activeElement === inp) {
                        if (e.key === 'Escape') { e.preventDefault(); }
                        return;   // 其余编辑键交给真 input
                    }
                };
                setTimeout(() => inp.focus(), 60);
                return;
            }

            c.innerHTML = `
                <div style="font-size:1.6vw;font-weight:800">需要访问密码</div>
                <div class="search-box" id="pwBox" style="min-width:40vw;text-align:center">
                    <span class="cursor">|</span></div>
                <div class="msg" style="font-size:1vw">遥控器软键盘 / 键盘直接输入 · ABC 键切换大小写</div>
                <div class="tv-keyboard" id="pwKb" style="max-width:60vw"></div>`;
            buildPwKeyboard();
            setTimeout(() => setFocus(document.querySelector('#pwKb .key')), 50);
            this.onKey = (e) => {
                switch (e.key) {
                    case 'ArrowUp': e.preventDefault(); navigate('up'); break;
                    case 'ArrowDown': e.preventDefault(); navigate('down'); break;
                    case 'ArrowLeft': e.preventDefault(); navigate('left'); break;
                    case 'ArrowRight': e.preventDefault(); navigate('right'); break;
                    case 'Enter': e.preventDefault(); if (current) current.click(); break;
                    case 'Backspace': case 'Escape': case 'GoBack': case 'BrowserBack':
                        e.preventDefault(); this.value = this.value.slice(0, -1); this.render(); break;
                    default:
                        // 物理键盘/蓝牙遥控可直接输入，密码大小写敏感，不做任何转换
                        if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                            e.preventDefault();
                            this.value += e.key;
                            this.render();
                        }
                }
            };
        },
        render() {
            const inp = document.getElementById('pwInput');
            if (inp) { if (inp.value !== this.value) inp.value = this.value; return; }
            const b = document.getElementById('pwBox');
            if (b) b.innerHTML = (this.value ? '•'.repeat(this.value.length) : '') + '<span class="cursor">|</span>';
        },
        async submit() {
            const ok = await verifyPassword(this.value);
            if (ok) {
                this.active = false;
                overlayEl = null;
                document.dispatchEvent(new CustomEvent('passwordVerified'));
                const c = document.getElementById('loading');
                c.classList.add('hidden');
                c.innerHTML = LOADING_HTML;   // 还原 spinner 结构，showLoading 才有 #loadingMsg 可用
                toast('验证成功');
                boot();
            } else {
                this.value = '';
                this.render();
                toast(NATIVE_TV() ? '密码错误（密码区分大小写，可用 ABC 键切换）' : '密码错误（区分大小写）');
            }
        }
    };
    function buildPwKeyboard() {
        const kb = document.getElementById('pwKb');
        if (!kb) return;
        kb.innerHTML = '';
        // 字母按当前大小写状态输入；此前固定 toLowerCase()，导致大写密码永远登不上（ABC123 只能输成 abc123）
        [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].forEach(ch => {
            const label = pwGate.upper ? ch : ch.toLowerCase();
            const el = document.createElement('div');
            el.className = 'key focusable';
            el.textContent = label;
            el.onclick = () => { pwGate.value += label; pwGate.render(); };
            kb.appendChild(el);
        });
        [...'0123456789'].forEach(d => {
            const el = document.createElement('div');
            el.className = 'key focusable';
            el.textContent = d;
            el.onclick = () => { pwGate.value += d; pwGate.render(); };
            kb.appendChild(el);
        });
        kb.appendChild(keyBtn(pwGate.upper ? 'abc' : 'ABC', 'key focusable', () => {
            pwGate.upper = !pwGate.upper;
            buildPwKeyboard();
            setTimeout(() => setFocus(document.querySelector('#pwKb .key')), 30);
        }));
        kb.appendChild(keyBtn('', 'key focusable', () => { pwGate.value = pwGate.value.slice(0, -1); pwGate.render(); }, 'backspace'));
        kb.appendChild(keyBtn('确定', 'key focusable wide act', () => pwGate.submit(), 'check'));
    }

    function ensureVerified() {
        if (window.isPasswordProtected && isPasswordProtected() &&
            !(isPasswordVerified && isPasswordVerified())) {
            pwGate.open();
            return false;
        }
        return true;
    }

    // ============================================================
    //  13. 工具：加载 / 提示 / 时钟
    // ============================================================
    // 注意：#loading 容器被密码门借用过（pwGate.open 会把里面的 spinner 结构整体换成密码键盘），
    // 验证成功前 #loadingMsg 是不存在的。这里必须容错重建，否则 showLoading 抛 TypeError，
    // 会把调用它的搜索/发现/详情整条流程静默中断（此前搜索点了没反应就是这个原因）。
    // 加载遮罩是全屏的（.tv-center 铺满 inset:0），但它此前不吃按键：转圈期间按方向键是在
    // 看不见的界面上挪焦点，按返回更是直接把底下那层界面退掉了 —— 用户看到的就是
    // 「遮罩没关，被遮住的界面自己返回了」。所以比照 optGate / pwGate 把它也做成一道门。
    const loadingGate = {
        active: false,
        // 取消时自增：仍在飞的请求回来后一对号，发现这轮已被放弃就不再渲染，
        // 免得用户已经退出去了，几秒后结果又把界面顶掉
        token: 0,
        // 遮罩是不是真盖着：active 标志万一被异常路径漏掉，以 DOM 为准，别把 App 按死
        isUp() {
            const c = document.getElementById('loading');
            return this.active && !!c && !c.classList.contains('hidden');
        },
        onKey(e) {
            if (!this.isUp()) { this.active = false; return false; }   // 交还按键
            e.preventDefault();
            if (e.key === 'Backspace' || e.key === 'Escape' ||
                e.key === 'GoBack' || e.key === 'BrowserBack') {
                cancelLoading();
            }
            return true;   // 其余键一律吞掉：遮罩盖着时不该操作底下的界面
        }
    };
    // 本轮搜索/详情在飞的请求控制器：取消或换关键词时真正 abort 掉，
    // 否则旧请求会继续占着同源连接（只有 ~6 条），新一轮只能排队
    let searchAbort = null;
    let detailAbort = null;
    function beginLoading(msg) {
        loadingGate.token++;   // 新的一轮开始即作废旧一轮，旧结果回来一对号就被丢弃
        showLoading(msg);
        return loadingGate.token;
    }
    function loadingCancelled(gen) { return gen !== loadingGate.token; }
    function cancelLoading() {
        loadingGate.token++;
        if (searchAbort) { searchAbort.abort(); searchAbort = null; }
        if (detailAbort) { detailAbort.abort(); detailAbort = null; }
        hideLoading();
    }

    const LOADING_HTML = '<div class="tv-spinner"></div><div class="msg" id="loadingMsg">加载中…</div>';
    function showLoading(msg) {
        if (pwGate.active) return;                 // 密码门正开着，别把它盖掉
        const c = document.getElementById('loading');
        if (!c) return;
        let m = document.getElementById('loadingMsg');
        if (!m) { c.innerHTML = LOADING_HTML; m = document.getElementById('loadingMsg'); }
        if (m) m.textContent = msg || '加载中…';
        c.classList.remove('hidden');
        loadingGate.active = true;
    }
    function hideLoading() {
        loadingGate.active = false;   // 早退分支也要落，否则按键会被一直吞掉
        if (pwGate.active) return;
        const c = document.getElementById('loading');
        if (c) c.classList.add('hidden');
    }

    let toastTimer;
    function toast(msg) {
        const t = document.getElementById('toast');
        t.textContent = msg;
        t.classList.add('show');
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
    }

    function tickClock() {
        const d = new Date();
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        document.getElementById('clock').textContent = `${hh}:${mm}`;
    }

    // ============================================================
    //  14. 顶部导航绑定 + 启动
    // ============================================================
    function bindNav() {
        document.querySelectorAll('#navMenu .focusable').forEach(btn => {
            btn.onclick = () => goView(btn.dataset.nav);
        });
    }

    // 图片加载兜底：① 直连失败 → 改走代理（带签名）；② 代理失败 → 用当前分钟重签一次
    // （懒加载到几分钟后才请求时 t 已过期）；③ 还不行就放弃，绝不循环。
    window.__velioraReproxy = (target) => proxiedImageUrl(target);
    document.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG') return;
        const src = img.getAttribute('src') || '';
        if (!/^https?:\/\//i.test(src)) return;
        const marker = '/proxy/';
        const at = src.indexOf(marker);

        if (at < 0) {
            if (img.dataset.viaProxy) return;
            img.dataset.viaProxy = '1';
            const via = window.__velioraReproxy(src);
            if (via && via !== src) img.src = via;
            return;
        }
        if (img.dataset.freshTried) return;
        img.dataset.freshTried = '1';
        let target = '';
        try { target = decodeURIComponent(src.slice(at + marker.length).split('?')[0]); }
        catch (err) { return; }
        if (!/^https?:\/\//i.test(target)) return;
        const fresh = window.__velioraReproxy(target);
        if (fresh && fresh !== src) img.src = fresh;
    }, true);

    function boot() {
        loadHome();
    }

    window.addEventListener('DOMContentLoaded', async () => {
        initDefaults();
        tickClock();
        setInterval(tickClock, 30000);
        bindNav();
        buildKeyboard();
        renderQuery();
        bindImportFile();
        // 订阅层：先用缓存同步恢复源列表（不阻塞），再后台刷新；订阅异常不影响启动
        if (window.VelioraSubscriptions) {
            window.VelioraSubscriptions.init({ onChange: renderSubChips });
        }
        const orderBtn = document.getElementById('btnEpOrder');
        if (orderBtn) orderBtn.onclick = toggleEpisodeOrder;
        const copyBtn = document.getElementById('btnCopyLinks');
        if (copyBtn) copyBtn.onclick = copyEpisodeLinks;
        setFocus(document.getElementById('heroPlay'), false);

        await maybeShowDisclaimer();

        // 首页豆瓣推荐用注入的密码哈希即可加载，直接展示（更像流媒体首屏）；
        // 真正需要鉴权的搜索 / 播放会在触发时按需弹出遥控器密码框。
        boot();
    });
})();
