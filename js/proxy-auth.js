/**
 * 代理请求鉴权模块
 * 为代理请求添加基于 PASSWORD 的鉴权机制
 */

// 从全局配置获取密码哈希（如果存在）
let cachedPasswordHash = null;

/**
 * 获取当前会话的密码哈希
 */
async function getPasswordHash() {
    if (cachedPasswordHash) {
        return cachedPasswordHash;
    }

    // 0. 远程代理模式下优先用设置页单独保存的代理密码哈希：
    //    远程端点的 PASSWORD 与站点密码可以不同，且 APK 里拿不到服务端注入的 __ENV__.PASSWORD。
    if (window.VelioraProxyBase && window.VelioraProxyBase.isRemote && window.VelioraProxyBase.isRemote()) {
        const remoteHash = window.VelioraProxyBase.getAuthHash ? window.VelioraProxyBase.getAuthHash() : '';
        if (/^[a-f0-9]{64}$/i.test(remoteHash)) {
            cachedPasswordHash = remoteHash;
            return remoteHash;
        }
    }
    
    // 1. 优先从已存储的代理鉴权哈希获取
    const storedHash = localStorage.getItem('proxyAuthHash');
    if (storedHash) {
        cachedPasswordHash = storedHash;
        return storedHash;
    }
    
    // 2. 尝试从密码验证状态获取（password.js 验证后存储的哈希）
    const passwordVerified = localStorage.getItem('passwordVerified');
    const storedPasswordHash = localStorage.getItem('passwordHash');
    if (passwordVerified === 'true' && storedPasswordHash) {
        localStorage.setItem('proxyAuthHash', storedPasswordHash);
        cachedPasswordHash = storedPasswordHash;
        return storedPasswordHash;
    }
    
    // 3. 尝试从用户输入的密码生成哈希
    const userPassword = localStorage.getItem('userPassword');
    if (userPassword) {
        try {
            // 动态导入 sha256 函数
            const { sha256 } = await import('./sha256.js');
            const hash = await sha256(userPassword);
            localStorage.setItem('proxyAuthHash', hash);
            cachedPasswordHash = hash;
            return hash;
        } catch (error) {
            console.error('生成密码哈希失败:', error);
        }
    }
    
    // 4. 如果用户没有设置密码，尝试使用环境变量中的密码哈希
    if (window.__ENV__ && window.__ENV__.PASSWORD) {
        cachedPasswordHash = window.__ENV__.PASSWORD;
        return window.__ENV__.PASSWORD;
    }
    
    return null;
}

// ---------------------------------------------------------------- 时间签名
// 旧方案把 auth=sha256(密码) 直接放在 URL 里：那是**永久钥匙**，抓到一次就能
// 无限伪造新请求。改为按分钟桶签名：
//     sig = HMAC-SHA256(密码哈希, "v1|<分钟桶>")
// 每条 URL 只在它所属的那一分钟（±1 分钟容错）有效，泄露了也很快作废。
// 密钥仍是密码哈希本身，不需要额外配置——客户端和服务端各算一遍。
let _sigCache = { bucket: -1, sig: '' };

// 用 js/hash.js 的纯 JS 实现：crypto.subtle 只在安全上下文（localhost / https）
// 才存在，从局域网 IP 打开页面时它是 undefined，会导致签名算不出来 → 全部 401。
// 纯 JS 版没有这个限制，而且同步，模板里拼图片 URL 也能直接用。
function hmacSync(keyStr, msg) {
    if (window.VelioraHash && window.VelioraHash.hmacSha256Hex) {
        return window.VelioraHash.hmacSha256Hex(keyStr, msg);
    }
    return '';   // hash.js 未加载（不该发生）
}

/** 取当前分钟桶的签名（带缓存） */
async function bucketSig() {
    const bucket = Math.floor(Date.now() / 60000);
    if (_sigCache.bucket === bucket && _sigCache.sig) return _sigCache.sig;
    const hash = await getPasswordHash();
    if (!hash) return '';
    const sig = hmacSync(hash, 'v1|' + bucket);
    if (sig) _sigCache = { bucket: bucket, sig: sig };
    return sig;
}

/**
 * 同步版：图片 URL 是在字符串模板里拼的，没法 await。
 * 缓存没命中就当场算（纯 JS，几十微秒），绝不会返回空。
 */
function bucketSigSync() {
    const bucket = Math.floor(Date.now() / 60000);
    if (_sigCache.bucket === bucket && _sigCache.sig) return _sigCache.sig;
    // 同步路径拿不到 await 的哈希，用同步取法
    let hash = '';
    try {
        if (window.VelioraProxyBase && window.VelioraProxyBase.isRemote && window.VelioraProxyBase.isRemote()) {
            hash = window.VelioraProxyBase.getAuthHash ? window.VelioraProxyBase.getAuthHash() : '';
        }
        if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) hash = localStorage.getItem('proxyAuthHash') || '';
        if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) {
            const pv = localStorage.getItem('passwordVerified');
            hash = pv === 'true' ? (localStorage.getItem('passwordHash') || '') : '';
        }
        if (!hash && window.__ENV__ && window.__ENV__.PASSWORD) hash = window.__ENV__.PASSWORD;
    } catch (e) {}
    if (!hash || !/^[a-f0-9]{64}$/i.test(hash)) return '';
    const sig = hmacSync(hash, 'v1|' + bucket);
    if (sig) _sigCache = { bucket: bucket, sig: sig };
    return sig;
}

// 预热 + 定时刷新：跨分钟时提前把下一条签名算好
let _sigTimer = null;
function startSigRefresher() {
    if (_sigTimer) return;
    const tick = () => {
        bucketSig().catch(() => {});
        // 在每分钟的第 45 秒和下一分钟开头各算一次，保证切换瞬间不断档
    };
    tick();
    _sigTimer = setInterval(tick, 15000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
}

/**
 * 为代理请求URL添加鉴权参数
 */
async function addAuthToProxyUrl(url) {
    try {
        const hash = await getPasswordHash();
        if (!hash) {
            console.warn('无法获取密码哈希，代理请求可能失败');
            return url;
        }

        const timestamp = Date.now();
        const separator = url.includes('?') ? '&' : '?';

        // 只发时间签名。服务端已不接受静态 auth，所以算不出签名就直接报错，
        // 让问题显式暴露（而不是悄悄发出一堆必然 401 的请求）。
        const sig = await bucketSig();
        if (!sig) {
            console.error('无法计算时间签名：当前环境缺少 WebCrypto（需安全上下文）');
            throw new Error('当前环境不支持 WebCrypto，无法生成代理签名');
        }
        return `${url}${separator}sig=${sig}&t=${timestamp}`;
    } catch (error) {
        console.error('添加代理鉴权失败:', error);
        return url;
    }
}

/**
 * 验证代理请求的鉴权
 */
function validateProxyAuth(authHash, serverPasswordHash, timestamp) {
    if (!authHash || !serverPasswordHash) {
        return false;
    }
    
    // 验证哈希是否匹配
    if (authHash !== serverPasswordHash) {
        return false;
    }
    
    // 验证时间戳（10分钟有效期）
    const now = Date.now();
    const maxAge = 10 * 60 * 1000; // 10分钟
    
    if (timestamp && (now - parseInt(timestamp)) > maxAge) {
        console.warn('代理请求时间戳过期');
        return false;
    }
    
    return true;
}

/**
 * 清除缓存的鉴权信息
 */
function clearAuthCache() {
    cachedPasswordHash = null;
    localStorage.removeItem('proxyAuthHash');
}

// 监听密码变化，清除缓存
window.addEventListener('storage', (e) => {
    if (e.key === 'userPassword' || (window.PASSWORD_CONFIG && e.key === window.PASSWORD_CONFIG.localStorageKey)) {
        clearAuthCache();
    }
});

// 导出函数
window.ProxyAuth = {
    addAuthToProxyUrl,
    bucketSig,
    bucketSigSync,
    startSigRefresher,
    validateProxyAuth,
    clearAuthCache,
    getPasswordHash
};

// 页面加载后自动开始刷新时间签名（每 15 秒一次，代价可忽略）
if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', startSigRefresher);
} else {
    startSigRefresher();
}
