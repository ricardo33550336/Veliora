// lib/proxy-core.mjs
//
// Serverless / Edge 代理的共享核心，行为对齐 server.mjs 的 /proxy/：
//   - UA 伪装、豆瓣图床 Referer
//   - 单次请求超时 + 总时间预算 + 只重试瞬时错误
//   - 按 host 熔断（含半开）+ 上游并发上限
//   - 敏感响应头过滤、二进制原样透传（不再 text() 破坏图片）
//   - m3u8 原样透传（与 server.mjs 一致，不在代理层改写/降码率）
//
// 只使用 Web 标准 API（fetch / AbortController / crypto.subtle / TextEncoder），
// 因此 Node 18+（Vercel / Netlify）和 Cloudflare Workers 都能直接复用。

const RETRYABLE_CODES = new Set([
    'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'ECONNABORTED',
    'EAI_AGAIN', 'EPIPE', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_SOCKET',
]);
const FATAL_CODES = new Set([
    'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT',
    'SELF_SIGNED_CERT_IN_CHAIN', 'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);
const HARD_HOST_FAILURES = new Set([
    'ENOTFOUND', 'ECONNREFUSED', 'CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
    'DEPTH_ZERO_SELF_SIGNED_CERT', 'SELF_SIGNED_CERT_IN_CHAIN',
    'ERR_TLS_CERT_ALTNAME_INVALID', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY',
]);
const FILTERED_HEADERS = new Set([
    'content-security-policy', 'cookie', 'set-cookie', 'x-frame-options',
    'access-control-allow-origin', 'content-encoding', 'content-length',
    'transfer-encoding', 'connection',
]);

const MAX_BODY_BYTES = 20 * 1024 * 1024;   // 代理只走图片/JSON/m3u8，视频分片不经过这里
const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

// 模块级状态：在同一个 Lambda/Worker 实例内共享；跨实例不共享，属于尽力而为的熔断。
const breakers = new Map();   // host -> { fails, openUntil, probing }
let activeUpstream = 0;
const upstreamQueue = [];
let maxUpstreamSeen = 16;

function intEnv(env, key, fallback) {
    const n = parseInt(env[key], 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function positiveIntEnv(env, key, fallback) {
    const n = parseInt(env[key], 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

function csvEnv(env, key, fallback) {
    const raw = env[key] == null ? fallback : env[key];
    return String(raw).split(',').map(s => s.trim()).filter(Boolean);
}

export function readConfig(env) {
    return {
        password: env.PASSWORD || '',
        timeout: positiveIntEnv(env, 'REQUEST_TIMEOUT', 8000),
        totalTimeout: positiveIntEnv(env, 'REQUEST_TOTAL_TIMEOUT', 10000),
        maxRetries: intEnv(env, 'MAX_RETRIES', 2),
        // 16 太容易排队（一次聚合搜索几十个源同时打进来），排队即超时即“源变少”
        maxUpstream: positiveIntEnv(env, 'MAX_UPSTREAM_CONCURRENCY', 48),
        breakerThreshold: positiveIntEnv(env, 'BREAKER_THRESHOLD', 4),
        breakerCooldown: positiveIntEnv(env, 'BREAKER_COOLDOWN', 60) * 1000,
        userAgent: env.USER_AGENT ||
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
            '(KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36',
        debug: env.DEBUG === 'true',
        blockedHosts: new Set(csvEnv(env, 'BLOCKED_HOSTS', 'localhost,127.0.0.1,0.0.0.0,::1,[::1]')),
        // 保留给“额外要挡的域名/前缀”，内网网段改由 isBlockedHost() 按 IP 判定
        blockedPrefixes: csvEnv(env, 'BLOCKED_IP_PREFIXES', ''),
        // 目标白名单（逗号分隔，含子域）。非空时只允许白名单内的 host。
        allowHosts: csvEnv(env, 'ALLOW_HOSTS', ''),
        // 仅测试/自建内网调试用：允许访问私有网段
        allowPrivateTargets: env.ALLOW_PRIVATE_TARGETS === 'true',
        // 时间签名窗口（±秒）。客户端每 15s 刷新、签名按分钟分桶，90s 足够
        authWindow: positiveIntEnv(env, 'AUTH_WINDOW', 90) * 1000,
        maxRedirects: intEnv(env, 'MAX_REDIRECTS', 4),
        // 每个来源 IP 每分钟请求上限，0 = 不限
        ratePerMin: intEnv(env, 'RATE_PER_MIN', 0),
    };
}

function log(cfg, ...args) {
    if (cfg.debug) console.log('[VelioraProxy]', ...args);
}

// ---------- 鉴权 ----------

let cachedPassword = '';
let cachedPasswordHash = '';

async function sha256Hex(text) {
    if (!globalThis.crypto || !globalThis.crypto.subtle) {
        throw new Error('当前运行时缺少 crypto.subtle，无法校验代理鉴权');
    }
    const digest = await globalThis.crypto.subtle.digest(
        'SHA-256', new TextEncoder().encode(text)
    );
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
}

async function passwordHash(cfg) {
    if (cachedPassword !== cfg.password) {
        cachedPasswordHash = await sha256Hex(cfg.password);
        cachedPassword = cfg.password;
    }
    return cachedPasswordHash;
}

// HMAC-SHA256 十六进制。key 用「密码哈希的 ASCII 字节」= 与 js/hash.js、
// ProxyHandler.kt（HmacSHA256 + SecretKeySpec(hash.getBytes())）完全一致。
async function hmacSha256Hex(keyStr, msg) {
    const key = await globalThis.crypto.subtle.importKey(
        'raw', new TextEncoder().encode(keyStr),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const raw = new Uint8Array(await globalThis.crypto.subtle.sign(
        'HMAC', key, new TextEncoder().encode(msg)
    ));
    return [...raw].map(b => b.toString(16).padStart(2, '0')).join('');
}

// 定长比较：字符串 !== 会在第一个不同字节处提前返回，等价于泄漏前缀
function timingSafeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

/**
 * 时间签名校验（唯一被接受的鉴权方式）：
 *     sig = HMAC-SHA256(sha256(PASSWORD), "v1|<分钟桶>")
 * 静态 auth=sha256(PASSWORD) 是永久钥匙，一律拒绝。
 */
async function validateSig(sig, timestamp, cfg) {
    if (!cfg.password) return false;
    if (!sig || !/^[a-f0-9]{64}$/i.test(sig)) return false;
    if (!timestamp) return false;                       // 必须带 t，否则等于永久有效
    const t = parseInt(timestamp, 10);
    if (!Number.isFinite(t)) return false;
    if (Math.abs(Date.now() - t) > cfg.authWindow) return false;   // 过去和未来都卡

    const hash = await passwordHash(cfg);
    const nowBucket = Math.floor(Date.now() / 60000);
    const tBucket = Math.floor(t / 60000);
    const buckets = new Set([nowBucket - 1, nowBucket, nowBucket + 1, tBucket]);
    for (const bucket of buckets) {
        if (timingSafeEqualHex(sig.toLowerCase(),
            await hmacSha256Hex(hash, 'v1|' + bucket))) return true;
    }
    return false;
}

// ---------- 目标地址防护（SSRF）----------
// 不用字符串前缀：先认出「这串到底是不是 IP」，再按网段判断。
const BLOCKED_V4_RANGES = [
    [0x00000000, 8],    // 0.0.0.0/8
    [0x0a000000, 8],    // 10/8
    [0x64400000, 10],   // 100.64/10 CGNAT
    [0x7f000000, 8],    // 127/8
    [0xa9fe0000, 16],   // 169.254/16 链路本地（云元数据 169.254.169.254）
    [0xac100000, 12],   // 172.16/12（不再误封整个 172/8）
    [0xc0000000, 24],   // 192.0.0/24
    [0xc0a80000, 16],   // 192.168/16
    [0xc6120000, 15],   // 198.18/15 benchmark
    [0xe0000000, 4],    // 224/4 组播
    [0xf0000000, 4],    // 240/4 保留 + 255.255.255.255
];

function ipv4ToInt(host) {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    let n = 0;
    for (const part of parts) {
        if (!/^\d{1,3}$/.test(part)) return null;
        const v = Number(part);
        if (v > 255) return null;
        n = n * 256 + v;
    }
    return n >>> 0;
}

function isBlockedV4(host) {
    const ip = ipv4ToInt(host);
    if (ip === null) return false;       // 不是字面量 IPv4（交给 DNS，见文档的残余风险）
    return BLOCKED_V4_RANGES.some(([net, bits]) => {
        const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
        return ((ip & mask) >>> 0) === net;
    });
}

function hexGroupToV4(hi, lo) {
    const n = ((parseInt(hi, 16) << 16) | parseInt(lo, 16)) >>> 0;
    return [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');
}

/** 从 IPv6 里取出被映射的 IPv4（::ffff:127.0.0.1 / ::ffff:7f00:1 / ::127.0.0.1） */
function mappedV4(host) {
    let rest = null;
    if (host.startsWith('::ffff:')) rest = host.slice(7);
    else if (host.startsWith('::')) rest = host.slice(2);
    if (!rest) return null;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(rest)) return rest;
    const groups = rest.split(':');
    if (groups.length === 2 && groups.every(g => /^[0-9a-f]{1,4}$/.test(g))) {
        return hexGroupToV4(groups[0], groups[1]);
    }
    if (groups.length === 1 && /^[0-9a-f]{1,4}$/.test(groups[0])) {
        return hexGroupToV4('0', groups[0]);
    }
    return null;
}

function isBlockedV6(host) {
    if (host === '::' || host === '::1') return true;
    const mapped = mappedV4(host);
    if (mapped) return isBlockedV4(mapped);      // 关键：IPv4-mapped 必须先展开成 IPv4
    const first = parseInt(host.split(':')[0] || '0', 16);
    if (!Number.isFinite(first)) return false;
    if ((first & 0xffc0) === 0xfe80) return true;   // fe80::/10
    if ((first & 0xfe00) === 0xfc00) return true;   // fc00::/7
    if ((first & 0xff00) === 0xff00) return true;   // ff00::/8
    return false;
}

function isBlockedHost(hostname, cfg) {
    const host = String(hostname || '').toLowerCase()
        .replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (!host) return true;
    if (cfg.blockedHosts.has(host)) return true;
    if (host === 'localhost' || host.endsWith('.localhost') ||
        host.endsWith('.local') || host.endsWith('.internal') ||
        host.endsWith('.home.arpa')) return true;
    if (cfg.blockedPrefixes.some(p => host.startsWith(p))) return true;
    if (!cfg.allowPrivateTargets) {
        if (host.includes(':')) return isBlockedV6(host);
        if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return isBlockedV4(host);
    }
    return false;
}

function isAllowedHost(host, cfg) {
    if (!cfg.allowHosts.length) return true;
    return cfg.allowHosts.some(a => host === a || host.endsWith('.' + a));
}

export function decodeTargetUrl(encodedPath) {
    if (!encodedPath) return '';
    let decoded = '';
    try { decoded = decodeURIComponent(encodedPath); }
    catch { decoded = String(encodedPath); }
    return /^https?:\/\//i.test(decoded) ? decoded : '';
}

export function isValidTargetUrl(targetUrl, cfg) {
    let u;
    try { u = new URL(targetUrl); }
    catch { return false; }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (isBlockedHost(host, cfg)) return false;
    return isAllowedHost(host.replace(/\.$/, ''), cfg);
}

// ---------- 每 IP 限速 ----------
const rateBuckets = new Map();   // ip -> { win, n }

function rateAllow(ip, cfg) {
    if (!cfg.ratePerMin || !ip) return true;
    const win = Math.floor(Date.now() / 60000);
    const cur = rateBuckets.get(ip);
    if (!cur || cur.win !== win) {
        if (rateBuckets.size > 5000) {
            for (const [k, v] of rateBuckets) if (v.win !== win) rateBuckets.delete(k);
        }
        rateBuckets.set(ip, { win, n: 1 });
        return true;
    }
    cur.n += 1;
    return cur.n <= cfg.ratePerMin;
}

// ---------- host 熔断 ----------

function hostOf(url) {
    try { return new URL(url).host; } catch { return ''; }
}

function breakerAllow(host) {
    const b = breakers.get(host);
    if (!b) return true;
    if (b.openUntil && Date.now() < b.openUntil) return false;
    if (b.openUntil) {
        if (b.probing) return false;
        b.probing = true;
    }
    return true;
}

function breakerReleaseProbe(host) {
    const b = host && breakers.get(host);
    if (b) b.probing = false;
}

function breakerDone(host, ok, cfg) {
    const b = breakers.get(host);
    if (ok) {
        if (b) breakers.delete(host);
        return;
    }
    const cur = b || { fails: 0, openUntil: 0, probing: false };
    cur.fails += 1;
    cur.probing = false;
    if (cur.fails >= cfg.breakerThreshold) {
        cur.openUntil = Date.now() + cfg.breakerCooldown;
        cur.fails = 0;
        log(cfg, `熔断 host ${host}，冷却 ${cfg.breakerCooldown / 1000}s`);
    }
    breakers.set(host, cur);
}

// ---------- 上游并发 ----------

function acquireUpstream(max) {
    maxUpstreamSeen = max;
    if (activeUpstream < maxUpstreamSeen) {
        activeUpstream++;
        return Promise.resolve();
    }
    return new Promise(resolve => upstreamQueue.push(resolve));
}

function releaseUpstream() {
    const next = upstreamQueue.shift();
    if (next) next();
    else activeUpstream--;
}

// ---------- 请求与重试 ----------

function networkErrorInfo(error) {
    const cause = error && error.cause ? error.cause : error;
    return {
        code: (cause && cause.code) || (error && error.code) || '',
        message: String((error && error.message) || '') + ' ' +
            String((cause && cause.message) || ''),
    };
}

function isRetryableNetworkError(error) {
    if (error && error.name === 'AbortError') return true;   // 单次请求超时
    const { code, message } = networkErrorInfo(error);
    if (code && FATAL_CODES.has(code)) return false;
    if (code && RETRYABLE_CODES.has(code)) return true;
    return /socket hang up|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|network|timeout|fetch failed/i
        .test(message);
}

function isBreakerWorthy(error, status) {
    if (status) return status === 401 || status === 403;
    if (!error) return false;
    const { code } = networkErrorInfo(error);
    return HARD_HOST_FAILURES.has(code);
}

// 豆瓣风控要求带匿名 bid cookie；11 位小写字母数字，与浏览器侧一致
function randomBid() {
    const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
    let out = '';
    for (let i = 0; i < 11; i++) out += chars[Math.floor(Math.random() * chars.length)];
    return out;
}

function upstreamHeaders(targetUrl, cfg) {
    const headers = { 'user-agent': cfg.userAgent };
    // 豆瓣：图床有防盗链（缺 Referer 返回 418）；接口则会因为没有 Cookie 被判「异常请求」。
    // bid 是豆瓣的匿名标识 cookie，随机生成一个就能显著降低风控命中率。
    if (/douban(io)?\.com/i.test(targetUrl)) {
        headers['referer'] = 'https://movie.douban.com/';
        headers['accept-language'] = 'zh-CN,zh;q=0.9';
        if (!headers['cookie']) headers['cookie'] = 'bid=' + randomBid();
    }
    return headers;
}

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * 手动跟跳转：每一跳都重新过一遍 SSRF 校验。
 * 用 redirect:'follow' 时，外部站点可以 302 到内网，等于把防护绕开。
 */
async function fetchSafe(targetUrl, cfg, signal) {
    let current = targetUrl;
    for (let hop = 0; hop <= cfg.maxRedirects; hop++) {
        if (!isValidTargetUrl(current, cfg)) {
            throw Object.assign(new Error('无效的 URL'), { code: 'INVALID_TARGET', status: 400 });
        }
        const response = await fetch(current, {
            method: 'GET',
            headers: upstreamHeaders(current, cfg),
            redirect: 'manual',
            signal,
        });
        if (!REDIRECT_CODES.has(response.status)) return response;
        const location = response.headers.get('location');
        try { await response.body?.cancel(); } catch {}
        if (!location) {
            throw Object.assign(new Error('上游返回了空跳转地址'), { status: 502 });
        }
        current = new URL(location, current).toString();
        log(cfg, `跟随跳转 (${hop + 1}/${cfg.maxRedirects}): ${current}`);
    }
    throw Object.assign(new Error('跳转次数过多'), { status: 502 });
}

async function fetchWithRetry(targetUrl, cfg, method) {
    const deadline = Date.now() + cfg.totalTimeout;
    let lastError = null;

    for (let attempt = 0; attempt <= cfg.maxRetries; attempt++) {
        const remaining = deadline - Date.now();
        if (remaining <= 0) {
            const err = new Error(`代理请求超时（总预算 ${cfg.totalTimeout}ms）`);
            err.code = 'ETIMEDOUT_TOTAL';
            throw err;
        }

        const controller = new AbortController();
        // 计时器要覆盖「拿响应头 + 读响应体」全过程，否则上游发完头就挂住时
        // arrayBuffer() 会一直等到平台超时。
        const timer = setTimeout(
            () => controller.abort(),
            Math.min(cfg.timeout, remaining)
        );
        try {
            const response = await fetchSafe(targetUrl, cfg, controller.signal);

            // 429 / 5xx 是瞬时/被限流，值得退避重试；4xx 一律不重试
            if ((response.status === 429 || response.status >= 500) &&
                attempt < cfg.maxRetries) {
                try { await response.body?.cancel(); } catch {}
                lastError = Object.assign(new Error(`上游 HTTP ${response.status}`), {
                    status: response.status,
                });
            } else {
                const body = method === 'HEAD'
                    ? new Uint8Array(0)
                    : await readBody(response, cfg);
                return { response, body };
            }
        } catch (error) {
            lastError = error;
            if (!isRetryableNetworkError(error) || attempt >= cfg.maxRetries) throw error;
        } finally {
            clearTimeout(timer);
        }

        const delay = Math.min(150 * Math.pow(2, attempt), 800) +
            Math.floor(Math.random() * 100);
        if (Date.now() + delay >= deadline) break;
        log(cfg, `重试请求 (${attempt + 1}/${cfg.maxRetries}, ${delay}ms 后): ${targetUrl}`);
        await sleep(delay);
    }

    throw lastError || new Error('代理请求失败');
}

// ---------- 响应 ----------

function textResponse(status, message, extraHeaders = {}) {
    const body = new TextEncoder().encode(`请求失败: ${message}`);
    return {
        status,
        headers: {
            'content-type': 'text/plain; charset=utf-8',
            'content-length': String(body.byteLength),
            'access-control-allow-origin': '*',
            'access-control-allow-methods': 'GET, HEAD, OPTIONS',
            'access-control-allow-headers': '*',
            ...extraHeaders,
        },
        body,
    };
}

function responseHeaders(upstream, bodyLength) {
    const headers = {};
    upstream.headers.forEach((value, key) => {
        const lower = key.toLowerCase();
        if (FILTERED_HEADERS.has(lower) || lower.startsWith('access-control-')) return;
        headers[lower] = value;
    });
    headers['content-length'] = String(bodyLength);
    if (!headers['content-type']) headers['content-type'] = 'application/octet-stream';
    headers['access-control-allow-origin'] = '*';
    headers['access-control-allow-methods'] = 'GET, HEAD, OPTIONS';
    headers['access-control-allow-headers'] = '*';
    return headers;
}

async function readBody(response, cfg) {
    const declared = parseInt(response.headers.get('content-length') || '', 10);
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
        try { await response.body?.cancel(); } catch {}
        throw Object.assign(new Error('响应体过大'), { code: 'BODY_TOO_LARGE', status: 502 });
    }
    const buffer = new Uint8Array(await response.arrayBuffer());
    if (buffer.byteLength > MAX_BODY_BYTES) {
        throw Object.assign(new Error('响应体过大'), { code: 'BODY_TOO_LARGE', status: 502 });
    }
    return buffer;
}

function statusForError(error) {
    const code = error && error.code;
    if (code === 'INVALID_TARGET') return 400;
    if (code === 'RATE_LIMITED') return 429;
    if (code === 'ETIMEDOUT_TOTAL') return 504;
    if (error && error.name === 'AbortError') return 504;
    return 502;
}

/**
 * 处理一次代理请求。
 *
 * @param {object} opts
 * @param {string} opts.targetUrl 已解码的目标 URL
 * @param {string} [opts.sig]    时间签名 HMAC-SHA256(sha256(PASSWORD), "v1|<分钟桶>")
 * @param {string|number} [opts.timestamp] 签名对应的毫秒时间戳
 * @param {string} [opts.clientIp] 来源 IP（用于限速；取自 x-forwarded-for / cf-connecting-ip）
 * @param {object} [opts.env]    环境变量（Node 传 process.env，Cloudflare 传 env）
 * @param {string} [opts.method] 只支持 GET / HEAD
 * @returns {Promise<{status:number, headers:Record<string,string>, body:Uint8Array}>}
 */
export async function handleProxyRequest({
    targetUrl,
    sig,
    timestamp,
    clientIp = '',
    env = {},
    method = 'GET',
} = {}) {
    const cfg = readConfig(env);

    if (method !== 'GET' && method !== 'HEAD') {
        return textResponse(405, '只支持 GET / HEAD');
    }

    if (!rateAllow(clientIp, cfg)) {
        return textResponse(429, '请求过于频繁，请稍后再试', {
            'retry-after': '60',
        });
    }

    if (!(await validateSig(sig, timestamp, cfg))) {
        return textResponse(401, '代理访问未授权：签名无效或已过期');
    }

    if (!targetUrl || !isValidTargetUrl(targetUrl, cfg)) {
        return textResponse(400, '无效的 URL');
    }

    const host = hostOf(targetUrl);
    if (host && !breakerAllow(host)) {
        return textResponse(503, `上游 ${host} 近期连续失败，已临时熔断`, {
            'retry-after': String(Math.ceil(cfg.breakerCooldown / 1000)),
        });
    }

    await acquireUpstream(cfg.maxUpstream);
    try {
        const { response, body } = await fetchWithRetry(targetUrl, cfg, method);

        if (response.status === 401 || response.status === 403) {
            if (host) breakerDone(host, false, cfg);
        } else if (response.ok) {
            if (host) breakerDone(host, true, cfg);
        } else {
            if (host) breakerReleaseProbe(host);
        }

        return {
            status: response.status,
            headers: responseHeaders(response, body.byteLength),
            body,
        };
    } catch (error) {
        if (host) {
            if (isBreakerWorthy(error, error && error.status)) {
                breakerDone(host, false, cfg);
            } else {
                breakerReleaseProbe(host);
            }
        }
        log(cfg, `代理失败: ${targetUrl} | ${error && error.message}`);
        return textResponse(statusForError(error), (error && error.message) || '代理请求失败');
    } finally {
        releaseUpstream();
    }
}
