// ------------------------------------------------------------
//  环境变量注入（替代内联 <script>window.__ENV__.PASSWORD = "…"</script>）
//  CSP 收紧到 script-src 'self' 之后页面里不能再有内联脚本，改用 <meta>：
//    - 服务端 / 边缘函数：把 {{PASSWORD}} 换成 sha256(密码)
//    - APK 构建脚本：换成内部哈希，并把 veliora-seed-password 置为 1
//      （等价于原来注入的 SEED_SCRIPT：预写 localStorage，用户无感）
//  读不到 meta 时 PASSWORD 为空串 → isPasswordProtected() 为 false → 强制设密码。
// ------------------------------------------------------------
(function () {
    const readMeta = (name) => {
        const el = document.querySelector(`meta[name="${name}"]`);
        return el ? (el.getAttribute('content') || '') : '';
    };
    const hash = readMeta('veliora-password-hash');
    window.__ENV__ = Object.assign({}, window.__ENV__, { PASSWORD: hash });
    if (hash && readMeta('veliora-seed-password') === '1') {
        try {
            localStorage.setItem('passwordVerified', JSON.stringify({
                verified: true,
                timestamp: Date.now(),
                passwordHash: hash
            }));
        } catch (e) {
            console.warn('预写密码验证状态失败:', e);
        }
    }
})();

// 全局常量配置
// 网页/浏览器端允许选中与复制文本；APK 里的 TV 端保持禁用（遥控器导航不该带出选区高亮）。
// AndroidTV 这个 JS 接口由原生壳注入，浏览器里不存在。
try {
    if (typeof window.AndroidTV === 'undefined') {
        document.documentElement.classList.add('tv-selectable');
    }
} catch (e) {}

// ------------------------------------------------------------
//  代理端点 PROXY_URL
//   - 默认 '/proxy/'（同源）：Android 端由 ProxyHandler.kt 用 OkHttp 原生转发，
//     Web 端由 server.mjs / Vercel / Netlify 重写转发。
//   - 可改成自建远程代理：'https://proxy.example.com/proxy/'
//     改由服务器发起抓取，绕开家宽链路上对采集源 API 的封锁；
//     视频分片仍由播放器直连 CDN，不经服务器，所以 1C1G 的小机器也扛得住。
//   - 值存 localStorage，改完即时生效（所有调用点都是「用时读取」）。
// ------------------------------------------------------------
const PROXY_BASE_KEY = 'velioraProxyBase';
const PROXY_BASE_DEFAULT = '/proxy/';

/**
 * 规范化用户输入的代理地址：
 *   '' / 空         → 默认同源 '/proxy/'
 *   'proxy.x.com'   → https://proxy.x.com/proxy/
 *   'http://a:81'   → http://a:81/proxy/
 *   非法            → null（调用方提示用户）
 */
function normalizeProxyBase(raw) {
    let v = String(raw == null ? '' : raw).trim();
    if (!v) return PROXY_BASE_DEFAULT;
    // 用了别的协议（ftp:// 等）直接拒绝，不能让后面的补 https 把它拼成怪东西
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v) && !/^https?:\/\//i.test(v)) return null;
    if (!/^https?:\/\//i.test(v) && !v.startsWith('/')) v = 'https://' + v;
    // 同源相对路径必须以 /proxy/ 结尾，否则请求会落到静态文件上
    if (v.startsWith('/')) return /^\/proxy\/$/.test(v) ? v : null;
    let u;
    try { u = new URL(v); } catch (e) { return null; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (!u.hostname) return null;
    let path = u.pathname.replace(/\/+$/, '');
    // 只填了域名/前缀时自动补 /proxy
    if (!/\/proxy$/i.test(path)) path = path + '/proxy';
    return u.origin + path + '/';
}

function getProxyBase() {
    try {
        const stored = localStorage.getItem(PROXY_BASE_KEY);
        if (stored) {
            const n = normalizeProxyBase(stored);
            if (n) return n;
        }
    } catch (e) {}
    return PROXY_BASE_DEFAULT;
}

// 是否运行在 APK 原生壳（有 JS 桥）
function hasNativeBridge() {
    return typeof window.AndroidTV !== 'undefined'
        && typeof window.AndroidTV.setProxyEndpoint === 'function';
}

/** 把「出网方式」推给原生层；网页端无桥时什么都不做 */
function pushProxyToNative(remoteBase, authHash) {
    if (!hasNativeBridge()) return;
    try { window.AndroidTV.setProxyEndpoint(remoteBase || '', authHash || ''); } catch (e) {}
}

// 用户配置的远程端点（空串 = 本机直连）
let PROXY_REMOTE = '';
// 页面实际使用的请求前缀：网页端直接打远程地址；APK 里恒为同源 /proxy/
//（否则 https://appassets 的页面请 http:// 会被 WebView 当混合内容拦掉）
let PROXY_URL = PROXY_BASE_DEFAULT;

/** 根据 localStorage + 是否原生壳，重算 PROXY_URL / PROXY_REMOTE，并同步给原生 */
function refreshProxyState() {
    const configured = getProxyBase();
    PROXY_REMOTE = configured === PROXY_BASE_DEFAULT ? '' : configured;
    if (PROXY_REMOTE && hasNativeBridge()) {
        PROXY_URL = PROXY_BASE_DEFAULT;            // 交给原生转发
        pushProxyToNative(PROXY_REMOTE, getProxyAuthHash());
    } else {
        PROXY_URL = configured;                    // 网页端直连远程
        pushProxyToNative('', '');                 // 确保原生不残留旧配置
    }
    return PROXY_REMOTE;
}

/** 写入代理端点，返回规范化后的值；非法返回 null（此时不改动当前值） */
function setProxyBase(raw) {
    const n = normalizeProxyBase(raw);
    if (!n) return null;
    try {
        if (n === PROXY_BASE_DEFAULT) localStorage.removeItem(PROXY_BASE_KEY);
        else localStorage.setItem(PROXY_BASE_KEY, n);
    } catch (e) {}
    refreshProxyState();
    return n;
}

// 始终指向本机/同源代理（不经远程服务器）
const PROXY_URL_LOCAL = '/proxy/';

/**
 * 国内可达的域名（豆瓣 + 图床）：**不走远程服务器**。
 * 理由：豆瓣本身在国内直连就通，绕美国一圈既慢又可能被豆瓣按海外 IP 拒绝。
 * 远程代理只用来解决"采集源被墙"这一个问题。
 */
function isDomesticHost(url) {
    const u = String(url || '');
    // 豆瓣之外，拼音/首字母联想用的爱奇艺、百度建议接口也都是国内服务：
    // 它们走境外 IP 常被拒绝或降级，且完全没必要绕一圈美国。
    return /(^|\.)(douban\.com|doubanio\.com|douban\.fm|iqiyi\.com|baidu\.com)(\/|:|$)/i.test(u);
}

/**
 * 拼一条走本机代理的 URL（带时间签名，APK 里原生会忽略鉴权）。
 * 注意：静态 auth=sha256(密码) 是永久钥匙，服务端已拒绝，这里必须同步用 sig。
 */
function localProxyUrl(target) {
    const sig = (window.ProxyAuth && window.ProxyAuth.bucketSigSync)
        ? window.ProxyAuth.bucketSigSync() : '';
    return PROXY_URL_LOCAL + encodeURIComponent(target)
        + '?sig=' + encodeURIComponent(sig) + '&t=' + Date.now();
}

/**
 * 同步取「当前应该用的鉴权哈希」：图片这类同步拼 URL 的路径没法 await，
 * 但用错哈希就会 401（远程代理的密码和站点登录密码是两把钥匙）。
 */
function proxyAuthHashSync() {
    if (PROXY_REMOTE) {
        const h = getProxyAuthHash();
        if (/^[a-f0-9]{64}$/i.test(h)) return h;
    }
    return (window.__ENV__ && window.__ENV__.PASSWORD) || '';
}

function isRemoteProxy() {
    return !!PROXY_REMOTE;
}

// 远程代理的鉴权哈希（sha256(服务器 PASSWORD)）。
// 单独存：APK 里没有服务端注入的 __ENV__.PASSWORD（会剩下字面量），
// 且远程端点密码与站点密码可以不同。
const PROXY_AUTH_KEY = 'velioraProxyAuth';

function getProxyAuthHash() {
    try { return localStorage.getItem(PROXY_AUTH_KEY) || ''; } catch (e) { return ''; }
}

function setProxyAuthHash(hash) {
    try {
        if (hash) localStorage.setItem(PROXY_AUTH_KEY, hash);
        else localStorage.removeItem(PROXY_AUTH_KEY);
    } catch (e) {}
    if (window.ProxyAuth && window.ProxyAuth.clearAuthCache) window.ProxyAuth.clearAuthCache();
    // 密码变了要同步给原生（它在转发时自己拼 ?auth=）
    if (hasNativeBridge()) pushProxyToNative(PROXY_REMOTE, hash || '');
    return hash || '';
}

/**
 * 探测代理端点是否通：请求一个体积极小、且不含任何采集源地址的公开接口。
 * 返回 { ok, ms, status, error }。
 */
async function probeProxyBase(base, timeoutMs, probeTarget) {
    // 传空/不传 = 测「实际请求链路」（APK 里是同源 /proxy/，由原生转发）
    const root = (base === '' || base === undefined || base === null)
        ? PROXY_URL
        : (normalizeProxyBase(base) || PROXY_URL);
    // 探测目标默认用豆瓣接口：它一定在服务端白名单里（如果配了白名单），
    // 且国内可达。以前写死 api.github.com —— 一旦启用了目标白名单，
    // github 会被 403，界面却报成「鉴权失败：请先设置密码」，误导性极强。
    const probeUrl = probeTarget || 'https://movie.douban.com/j/search_tags?type=movie';
    const target = root + encodeURIComponent(probeUrl);
    const ctrl = new AbortController();
    const timer = setTimeout(function () { ctrl.abort(); }, timeoutMs || 8000);
    const t0 = Date.now();
    try {
        const url = (window.ProxyAuth && window.ProxyAuth.addAuthToProxyUrl)
            ? await window.ProxyAuth.addAuthToProxyUrl(target)
            : target;
        const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
        const ms = Date.now() - t0;
        if (!res.ok) {
            // 把服务端的错误原文带出来：是「签名无效」还是「域名不在白名单」，一眼能分辨
            let detail = '';
            try {
                const txt = await res.text();
                try { detail = JSON.parse(txt).error || ''; } catch (e2) { detail = txt; }
            } catch (e2) {}
            return { ok: false, ms: ms, status: res.status, error: 'HTTP ' + res.status, detail: (detail || '').slice(0, 80) };
        }
        return { ok: true, ms: ms, status: res.status, error: null, detail: '' };
    } catch (e) {
        return { ok: false, ms: Date.now() - t0, status: 0, error: (e && e.name === 'AbortError') ? '超时' : ((e && e.message) || '请求失败') };
    } finally {
        clearTimeout(timer);
    }
}

// 到这里 PROXY_AUTH_KEY / getProxyAuthHash 都已就绪，可以安全地初始化一次
refreshProxyState();

window.VelioraProxyBase = {
    get: getProxyBase,
    set: setProxyBase,
    normalize: normalizeProxyBase,
    isRemote: isRemoteProxy,
    getAuthHash: getProxyAuthHash,
    authHashSync: proxyAuthHashSync,
    localUrl: localProxyUrl,
    isDomestic: isDomesticHost,
    setAuthHash: setProxyAuthHash,
    probe: probeProxyBase,
    KEY: PROXY_BASE_KEY,
    DEFAULT: PROXY_BASE_DEFAULT,
};
// const HOPLAYER_URL = 'https://hoplayer.com/index.html';
const SEARCH_HISTORY_KEY = 'videoSearchHistory';
const MAX_HISTORY_ITEMS = 5;

// 密码保护配置
// 注意：PASSWORD 环境变量是必需的，所有部署都必须设置密码以确保安全
const PASSWORD_CONFIG = {
    localStorageKey: 'passwordVerified',  // 存储验证状态的键名
    verificationTTL: 90 * 24 * 60 * 60 * 1000  // 验证有效期（90天，约3个月）
};

// 网站信息配置
const SITE_CONFIG = {
    name: 'Veliora',
    url: 'https://github.com/Z-wwwwww/Veliora',
    description: '免费影视聚合 Android TV 应用（基于 LibreTV）',
    logo: 'image/logo.png',
    version: '1.1.2'
};

// API站点配置
const API_SITES = {
    testSource: {
        api: 'https://www.example.com/api.php/provide/vod',
        name: '空内容测试源',
        adult: true
    }
    //ARCHIVE https://telegra.ph/APIs-08-12
};

// 定义合并方法
function extendAPISites(newSites) {
    Object.assign(API_SITES, newSites);
}

// 暴露到全局
window.API_SITES = API_SITES;
window.extendAPISites = extendAPISites;


// 添加聚合搜索的配置选项
const AGGREGATED_SEARCH_CONFIG = {
    enabled: true,             // 是否启用聚合搜索
    timeout: 8000,            // 单个源超时时间（毫秒）。有流式渲染后，慢源不再阻塞首屏，
                              // 所以给足时间，别把 4~8s 才回的正常源误判为坏源
    maxResults: 10000,          // 最大结果数量
    parallelRequests: true,   // 是否并行请求所有源
    showSourceBadges: true    // 是否显示来源徽章
};

// 抽象API请求配置
const API_CONFIG = {
    search: {
        // 只拼接参数部分，不再包含 /api.php/provide/vod/
        path: '?ac=videolist&wd=',
        pagePath: '?ac=videolist&wd={query}&pg={page}',
        // 最大获取页数。每页 20 条，1 页就够首屏用；取 5 时一次搜索会对每个源
        // 多发 4 个分页请求（多源 × 多关键词 = 上百个请求，挤在同源 6 条连接上直接卡几分钟）。
        // 真有需要再按结果数懒加载下一页，别默认开。
        maxPages: 1,
        // 这些头发给的是本站 /proxy/，不是采集源；UA 伪装由代理侧负责，
        // 而且 fetch 的 User-Agent 是 forbidden header，写了也会被浏览器丢弃
        headers: {
            'Accept': 'application/json'
        }
    },
    detail: {
        // 只拼接参数部分
        path: '?ac=videolist&ids=',
        headers: {
            'Accept': 'application/json'
        }
    }
};

// 优化后的正则表达式模式
const M3U8_PATTERN = /\$https?:\/\/[^"'\s]+?\.m3u8/g;

// 添加自定义播放器URL
const CUSTOM_PLAYER_URL = 'player.html'; // 使用相对路径引用本地player.html

// 增加视频播放相关配置
const PLAYER_CONFIG = {
    autoplay: true,
    allowFullscreen: true,
    width: '100%',
    height: '600',
    timeout: 15000,  // 播放器加载超时时间
    filterAds: true,  // 是否启用广告过滤
    autoPlayNext: true,  // 默认启用自动连播功能
    adFilteringEnabled: true, // 默认开启分片广告过滤
    adFilteringStorage: 'adFilteringEnabled' // 存储广告过滤设置的键名
};

// 增加错误信息本地化
const ERROR_MESSAGES = {
    NETWORK_ERROR: '网络连接错误，请检查网络设置',
    TIMEOUT_ERROR: '请求超时，服务器响应时间过长',
    API_ERROR: 'API接口返回错误，请尝试更换数据源',
    PLAYER_ERROR: '播放器加载失败，请尝试其他视频源',
    UNKNOWN_ERROR: '发生未知错误，请刷新页面重试'
};

// 添加进一步安全设置
const SECURITY_CONFIG = {
    enableXSSProtection: true,  // 是否启用XSS保护
    sanitizeUrls: true,         // 是否清理URL
    maxQueryLength: 100,        // 最大搜索长度
    // allowedApiDomains 不再需要，因为所有请求都通过内部代理
};

// 添加多个自定义API源的配置
const CUSTOM_API_CONFIG = {
    separator: ',',           // 分隔符
    maxSources: 5,            // 最大允许的自定义源数量
    testTimeout: 5000,        // 测试超时时间(毫秒)
    namePrefix: 'Custom-',    // 自定义源名称前缀
    validateUrl: true,        // 验证URL格式
    cacheResults: true,       // 缓存测试结果
    cacheExpiry: 5184000000,  // 缓存过期时间(2个月)
    adultPropName: 'isAdult' // 用于标记成人内容的属性名
};

// 隐藏内置黄色采集站API的变量
const HIDE_BUILTIN_ADULT_APIS = false;

// 读取自定义 API 源信息（原定义于已删除的 app.js；
// search.js / player.js / tv-remote.js 均依赖，故收敛到全局配置层）
function getCustomApiInfo(index) {
    try {
        const apis = JSON.parse(localStorage.getItem('customAPIs') || '[]');
        const i = parseInt(index, 10);
        if (isNaN(i) || i < 0 || i >= apis.length) return null;
        return apis[i];
    } catch (e) {
        return null;
    }
}
window.getCustomApiInfo = getCustomApiInfo;
