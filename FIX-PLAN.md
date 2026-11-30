# Veliora 修复方案（P0 → P3）

> 配套报告：`CODE-REVIEW-ELI5.html`（说人话版审查）
> 配套补丁：`docs/history/p0-auth-ssrf.patch`（已验证 `git apply --check` 通过，27 个测试全绿）。
> **状态：本方案已执行并应用到工作区**（补丁内容 + CI + Kotlin 加固 + CSP + 文档），保留补丁文件作为改动记录；重复 `git apply` 会失败属正常。
> 适用版本：1.1.1（`fa4914d`）

---

## 0. 一页纸摘要

| # | 问题 | 级别 | 方案 | 状态 |
|---|---|---|---|---|
| 1 | 服务端只认静态 `auth`，客户端只发 `sig` | P0 | `lib/proxy-core.mjs` 实现 `sig` 校验、删掉静态 `auth`；4 个入口改传 `sig`；豆瓣图片 URL 同步换签名 | ✅ 补丁内 |
| 2 | SSRF 黑名单可被 `[::ffff:127.0.0.1]` 绕过 | P1 | 改成 **IP 网段判定** + IPv4-mapped 展开 + 手动跳转逐跳校验 | ✅ 补丁内 |
| 3 | 采集源数据未转义进 `innerHTML` | P1 | 补全 5 字符 `esc()`、图片 URL 进属性必须转义、卡片标题用 `esc` | ✅ 补丁内（CSP / 原生桥另需人手） |
| 4 | `express.static(__dirname)` 全仓库公开 | P2 | 逐目录挂载白名单 | ✅ 补丁内 |
| 5 | 5 份代理实现各自漂移 | P2 | 共享契约测试向量 + 文档 | ✅ 向量测试在补丁内 |
| 6 | 测试只盖代理层、CI 不跑测试 | P2 | 新增 14 个用例，`npm test` 从 13 → 27；CI 加测试步骤 | ✅ 用例在补丁内（CI 需改 yml） |
| 7 | 巨型单文件 / 全局耦合 / 手写 `?v=72` | P2 | 分阶段抽纯函数到 ESM；构建时生成 hash | ⏳ 独立任务 |
| 8 | 密码门是篱笆、公开部署可当梯子 | P3 | 补 `RATE_PER_MIN` + `ALLOW_HOSTS`（已在补丁内）；文档说明前端密码定位 | ✅ 限速/白名单在补丁内 |
| 9 | 死代码 / 两套 SHA-256 | P3 | 删 4 个无引用文件、合并 SHA 实现 | ⏳ 独立任务 |
| 10 | 时间戳只查过去不查未来 | P3 | `Math.abs(now - t)` + **强制要求 t** + 定长比较 | ✅ 补丁内 |

**修复后本机实测**：

```
SSRF：127.0.0.1 / [::ffff:127.0.0.1] / [::ffff:7f00:1] / 169.254.169.254 / [::]  → 全部 400
鉴权：?sig=<正确签名> → 通过（404 = 上游豆瓣的响应）；?auth=<旧哈希> → 401
静态：/server.mjs 404  /lib/… 404  /test/… 404  /node_modules/… 404   /js/… 200  /index.html 200
测试：27 pass / 0 fail（原 13 个全部保留并改为新签名）
```

---

## 1. 执行顺序（有依赖，别乱）

```
① 应用补丁（P0 鉴权 + P1 SSRF/XSS + P2 静态/限速）
        │  必须与客户端同版本发布：老客户端只会发 sig，新服务端只认 sig —— 一致
        ▼
② CI 加 npm test（防止 ① 被回滚成旧行为）
        ▼
③ Kotlin 侧：原生桥守卫 + ProxyHandler 的 IP 网段判定 + Gradle 单测
        ▼
④ CSP（先清理内联 script/onerror，再加严格策略）
        ▼
⑤ 模块化 / 删死代码 / 缓存戳自动化（可长期做）
```

**关于 ① 的兼容性**：这不是破坏性升级，而是**补齐缺失的一侧**。客户端（`js/proxy-auth.js` / `tv-remote.js` / `ProxyHandler.kt`）早已只发 `sig`，仓库外的 `scripts/proxy-lite.go`（VPS 远程端点）也早已**只接受 `sig` 并拒绝静态 auth**。本次只是让 `lib/proxy-core.mjs`（本地 `server.mjs` + Vercel/Netlify/Cloudflare）追上它们。所以**不存在“新旧客户端同时在线”的过渡问题**，也不需要双读两种钥匙（双读会留下永久钥匙，安全上不可接受）。

---

## 2. P0-1 · 鉴权对齐（`sig` 时间签名）

### 2.1 改什么

| 文件 | 改动 |
|---|---|
| `lib/proxy-core.mjs` | 删除 `validateAuth()`；新增 `passwordHash()` / `hmacSha256Hex()` / `timingSafeEqualHex()` / `validateSig()`；`AUTH_MAX_AGE_MS` 换成可配置 `AUTH_WINDOW`（默认 90s） |
| `server.mjs` | `auth: req.query.auth` → `sig: req.query.sig`，并传 `clientIp` |
| `api/proxy/[...path].mjs` | 同上（Vercel） |
| `netlify/functions/proxy.mjs` | 同上（Netlify） |
| `functions/proxy/[[path]].js` | 同上（Cloudflare） |
| `js/config.js` | `localProxyUrl()` 的 `?auth=` → `?sig=`（豆瓣封面走这条路，之前是“唯一还能用”的通路，修完就一致了） |
| `test/proxy-core.test.mjs` | 13 个用例改用 `sig`；新增 7 个鉴权用例 |

### 2.2 核心实现（补丁内实际代码）

```js
// sig = HMAC-SHA256(sha256(PASSWORD), "v1|<分钟桶>")，key 是哈希字符串的 ASCII 字节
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

function timingSafeEqualHex(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

async function validateSig(sig, timestamp, cfg) {
    if (!cfg.password) return false;
    if (!sig || !/^[a-f0-9]{64}$/i.test(sig)) return false;
    if (!timestamp) return false;                                  // 缺 t 等于永久有效，直接拒
    const t = parseInt(timestamp, 10);
    if (!Number.isFinite(t)) return false;
    if (Math.abs(Date.now() - t) > cfg.authWindow) return false;    // 过去/未来都卡

    const hash = await passwordHash(cfg);
    const nowBucket = Math.floor(Date.now() / 60000);
    const tBucket = Math.floor(t / 60000);
    for (const bucket of new Set([nowBucket - 1, nowBucket, nowBucket + 1, tBucket])) {
        if (timingSafeEqualHex(sig.toLowerCase(), await hmacSha256Hex(hash, 'v1|' + bucket))) {
            return true;
        }
    }
    return false;
}
```

`handleProxyRequest()` 的入参也从 `auth` 改成 `sig`：

```js
export async function handleProxyRequest({
    targetUrl, sig, timestamp, clientIp = '', env = {}, method = 'GET',
} = {}) {
    const cfg = readConfig(env);
    if (method !== 'GET' && method !== 'HEAD') return textResponse(405, '只支持 GET / HEAD');
    if (!rateAllow(clientIp, cfg)) return textResponse(429, '请求过于频繁，请稍后再试', { 'retry-after': '60' });
    if (!(await validateSig(sig, timestamp, cfg))) {
        return textResponse(401, '代理访问未授权：签名无效或已过期');
    }
    // …原有 SSRF / 熔断 / 重试逻辑不变
}
```

### 2.3 客户端侧（`js/config.js`，补丁内）

```diff
 function localProxyUrl(target) {
-    const hash = (window.__ENV__ && window.__ENV__.PASSWORD) || '';
+    const sig = (window.ProxyAuth && window.ProxyAuth.bucketSigSync)
+        ? window.ProxyAuth.bucketSigSync() : '';
     return PROXY_URL_LOCAL + encodeURIComponent(target)
-        + '?auth=' + encodeURIComponent(hash) + '&t=' + Date.now();
+        + '?sig=' + encodeURIComponent(sig) + '&t=' + Date.now();
 }
```

### 2.4 为什么值得信：契约测试锁死三端

新增 `test/sig-contract.test.mjs`：用 `vm` 加载 **`js/hash.js` 的纯 JS HMAC**，与 Node `crypto.createHmac` 逐字节比较，并固定一个测试向量：

```js
const PASSWORD = 'test-password';
const passwordHash = createHash('sha256').update(PASSWORD).digest('hex');
// js/hash.js  vs  node:crypto
assert.equal(hmacSha256Hex(passwordHash, 'v1|29000000'),
             createHmac('sha256', passwordHash).update('v1|29000000').digest('hex'));
```

> 结论：客户端算法本身没问题（本机验证过与 Node 一致），问题只在服务端没实现。这个用例 + `ProxyHandler.kt` 的 `bucketSig()` 注释共同构成三端契约；建议后续把这个向量写进 `test/contract-vectors.json` 给 Kotlin / Go 复用。

### 2.5 验收

```bash
npm test                       # 27 pass
# 起服务后：
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:8080/proxy/<enc>?sig=<正确>&t=<now>"  # 非 401
curl -s -o /dev/null -w '%{http_code}\n' "http://localhost:8080/proxy/<enc>?auth=<旧哈希>&t=<now>" # 401
```

---

## 3. P1-2 · SSRF：从“字符串前缀”改成“IP 网段”

### 3.1 根因

旧实现：

```js
const host = u.hostname.toLowerCase();
if (cfg.blockedHosts.has(host)) return false;
return !cfg.blockedPrefixes.some(prefix => host.startsWith(prefix));   // '192.168.' '10.' '172.'
```

`[::ffff:127.0.0.1]` 不以 `127.` 开头 → 放行；`169.254.169.254` 不在任何前缀里 → 放行；`redirect: 'follow'` 之后不再校验 → 外部站点 302 到内网同样穿透。

### 3.2 新实现（补丁内）

```js
const BLOCKED_V4_RANGES = [
    [0x00000000, 8],    // 0/8
    [0x0a000000, 8],    // 10/8
    [0x64400000, 10],   // 100.64/10 CGNAT
    [0x7f000000, 8],    // 127/8
    [0xa9fe0000, 16],   // 169.254/16 链路本地（云元数据）
    [0xac100000, 12],   // 172.16/12（不再误封整个 172/8）
    [0xc0000000, 24],   // 192.0.0/24
    [0xc0a80000, 16],   // 192.168/16
    [0xc6120000, 15],   // 198.18/15
    [0xe0000000, 4],    // 224/4
    [0xf0000000, 4],    // 240/4 + 255.255.255.255
];

function isBlockedV6(host) {
    if (host === '::' || host === '::1') return true;
    const mapped = mappedV4(host);                 // ::ffff:7f00:1 → 127.0.0.1
    if (mapped) return isBlockedV4(mapped);        // ← 堵住本次绕过
    const first = parseInt(host.split(':')[0] || '0', 16);
    if ((first & 0xffc0) === 0xfe80) return true;  // fe80::/10
    if ((first & 0xfe00) === 0xfc00) return true;  // fc00::/7
    if ((first & 0xff00) === 0xff00) return true;  // ff00::/8
    return false;
}
```

跳转逐跳校验（替换 `redirect: 'follow'`）：

```js
async function fetchSafe(targetUrl, cfg, signal) {
    let current = targetUrl;
    for (let hop = 0; hop <= cfg.maxRedirects; hop++) {
        if (!isValidTargetUrl(current, cfg)) {
            throw Object.assign(new Error('无效的 URL'), { code: 'INVALID_TARGET', status: 400 });
        }
        const response = await fetch(current, {
            method: 'GET', headers: upstreamHeaders(current, cfg),
            redirect: 'manual', signal,
        });
        if (!REDIRECT_CODES.has(response.status)) return response;
        const location = response.headers.get('location');
        try { await response.body?.cancel(); } catch {}
        current = new URL(location, current).toString();   // 下一跳会再次过校验
    }
    throw Object.assign(new Error('跳转次数过多'), { status: 502 });
}
```

同时新增 **目标白名单** `ALLOW_HOSTS`（与 `proxy-lite.go --allow-hosts` 对齐）：

```bash
ALLOW_HOSTS=douban.com,doubanio.com,你的采集站.com
```

> 生产环境强烈建议配 `ALLOW_HOSTS`：它是唯一能抵挡 **DNS rebinding**（域名解析到内网 IP）的手段，因为 Workers/Serverless 层面拿不到“实际连到哪个 IP”。

### 3.3 验收（新增 `test/proxy-guard.test.mjs`，30 条矩阵）

```
拦截：127.0.0.1/8、::1、::、【::ffff:127.0.0.1】、【::ffff:7f00:1】、::ffff:169.254.169.254、
      169.254.169.254、10/8、172.16/12、192.168/16、100.64/10、0/8、224/4、255.255.255.255、
      fe80::/10、fc00::/7、localhost/.localhost/.local/.internal、file:/ftp:/javascript:
放行：douban/doubanio、普通 https、172.32.0.1（172/8 内但不在 172.16/12）、8.8.8.8
白名单：ALLOW_HOSTS=douban.com 时，img1.doubanio.com 被拒、movie.douban.com 放行
```

---

## 4. P1-3 · 采集源数据注入

### 4.1 补丁内已改（最小止血）

```diff
-const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
+const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;')
+                            .replace(/"/g,'&quot;').replace(/'/g,'&#39;');

-const safeTitle = (item.title || '').replace(/"/g, '&quot;');   // 只洗了引号
+const safeTitle = esc(item.title);

-<img src="${proxyImg(item.cover)}" …>
+<img src="${esc(proxyImg(item.cover))}" …>      // 743 / 846 / 1719 三处
-… `url("${proxyImg(cover)}")`
+… `url("${esc(proxyImg(cover))}")`              // 639 / 642 两处 CSS url()

-detailMeta.innerHTML = […].map(x => `<span>${x}</span>`)
+detailMeta.innerHTML = […].map(x => `<span>${esc(x)}</span>`)
```

改完的属性注入效果：

```
payload: x" onerror="alert(1)
输出:    <img src="x&quot; onerror=&quot;alert(1)">
```

### 4.2 还需人工完成（补丁不含，因为有取舍）

**A. 原生桥守卫（`MainActivity.kt`）** —— 现在桥对任何页面脚本开放，XSS 一旦成功就能改代理端点。加一行来源校验即可显著抬高门槛：

```kotlin
private fun bridgeAllowed(): Boolean {
    val url = webView.url ?: return false
    return url.startsWith("https://$HOST/")     // HOST = appassets.androidplatform.net
}

@JavascriptInterface
fun setProxyEndpoint(base: String?, auth: String?) {
    if (!bridgeAllowed()) return
    // …原有逻辑
}
```

对 `exitApp()` / `saveTextFile()` / `warmup()` 同样加 `if (!bridgeAllowed()) return`。

> 注意：`bridgeAllowed()` 只挡“外站页面导航进来”，挡不住同页 XSS。真正的根因是 4.1 的转义。

**B. CSP（必须分两步）**

现状：`index.html` 有 **3 处内联 `<script>`**，`tv-remote.js` 生成的模板里有 **4 处内联 `onerror=/onload=`**，`player.html` 有 1 处。直接上 `script-src 'self'` 会把界面打挂。

第一步（立刻可加，零风险，纯防御纵深）：

```html
<meta http-equiv="Content-Security-Policy" content="
  default-src 'self';
  img-src 'self' data: https:;
  connect-src 'self' https:;
  object-src 'none'; base-uri 'none'; form-action 'none';
  frame-ancestors 'none'">
```

第二步（清理内联之后）：

```html
<meta http-equiv="Content-Security-Policy" content="
  default-src 'self';
  script-src 'self';
  style-src 'self' 'unsafe-inline';
  img-src 'self' data: https:;
  connect-src 'self' https:
  object-src 'none'; base-uri 'none'; frame-ancestors 'none'">
```

清理清单：把 `onerror="this.onerror=null;…"` 改成在 JS 里 `img.addEventListener('error', …)`；3 处内联 `<script>` 移到 `js/boot.js`。

**C. 长期**：卡片渲染统一走 `textContent` / `img.src = …`（`makeCard` 已有一半这样），彻底摆脱字符串模板。

---

## 5. P2-4 · 静态资源收敛

```diff
-app.use(express.static(path.join(__dirname), { maxAge: config.cacheMaxAge }));
+for (const dir of ['js', 'css', 'image', 'libs']) {
+  app.use(`/${dir}`, express.static(path.join(__dirname, dir), { maxAge: config.cacheMaxAge }));
+}
+app.get(['/manifest.json', '/robots.txt', '/service-worker.js'], (req, res) => {
+  res.sendFile(path.join(__dirname, req.path));
+});
```

顺带把安全头从 `SAMEORIGIN` 提到 `DENY`，并加 `Referrer-Policy: same-origin`。

实测：

```
/server.mjs 404   /lib/proxy-core.mjs 404   /test/*.mjs 404   /node_modules/* 404
/js/tv-remote.js 200   /css/tv.css 200   /image/logo.png 200   /index.html 200   /manifest.json 200
```

> 副作用：`about.html` / `watch.html` 这两个上游遗留页面不再由 `server.mjs` 提供（并非电视端入口）。要保留就给它们单独加路由，别为了它恢复整目录挂载。

---

## 6. P2-5 · 五份实现的“契约化”

不做代码复用（Kotlin/Go/JS 强行复用成本更高），改为**共享测试向量 + 一页契约**：

`docs/proxy-contract.md`（建议新增，内容如下）

```markdown
# 代理契约（三端必须一致）

## 鉴权
sig = HMAC-SHA256(hex(sha256(PASSWORD)), "v1|" + floor(t/60000))
- key 是**哈希字符串的 ASCII 字节**，不是哈希的二进制
- 只接受 sig；静态 auth 一律 401
- |now - t| <= AUTH_WINDOW（默认 90s），缺 t = 401
- 向量：PASSWORD=test-password, bucket=29000000 → <见 test/sig-contract.test.mjs>

## 目标防护
- 拒绝：非 http(s)、localhost/.local/.internal、127/8、10/8、172.16/12、192.168/16、
  169.254/16、100.64/10、0/8、::1、::、fe80::/10、fc00::/7、IPv4-mapped IPv6（展开后判）
- 重定向必须逐跳复验，最多 MAX_REDIRECTS(4)
- ALLOW_HOSTS 非空时只放行名单（含子域）

## 错误文案（是契约，前端正则依赖它）
ENOTFOUND / certificate / ECONNREFUSED  → 判死源（HARD_FAILURE_BODY）
超时、5xx、429                          → 不算死源（慢 ≠ 坏）

## 上游请求头
User-Agent 固定 Chrome 91；豆瓣域补 Referer + 随机 bid cookie
```

`test/sig-contract.test.mjs` 已把第一段变成可执行用例。

---

## 7. P2-6 · 测试与 CI

### 7.1 补丁带来的用例（13 → 27）

| 类别 | 新增 |
|---|---|
| 鉴权 | 有效签名 200 / 静态 auth 401 / 过期 401 / 未来 401 / 缺 t 401 / 跨分钟容错 / 错密码 401 |
| SSRF | 30 条拦截矩阵 + 放行矩阵 + ALLOW_HOSTS + ALLOW_PRIVATE_TARGETS 语义 |
| 契约 | `js/hash.js` HMAC ≡ Node crypto（4 个桶）+ 固定向量 |
| 限速 | `RATE_PER_MIN=1` → 第二次 429 |
| 适配器 | 3 个入口改用 `sig`，覆盖不变 |

### 7.2 CI（`.github/workflows/build-apk.yml`，需手工加）

在 `Checkout` 之后、JDK 之前插一步，或独立 job：

```yaml
jobs:
  test:
    name: Proxy & contract tests
    runs-on: ubuntu-24.04
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '20' }
      - run: npm ci
      - run: npm test

  build:
    needs: test          # 测试挂了就不出包
    # …原有 APK 步骤
```

> 这一条是“投入 10 分钟、永久防止 P0 复发”的性价比之王。

### 7.3 还缺的（建议下一步）

- 把 `tv-remote.js` 里的**纯函数**（`mergeResults` / `healthScore` / `esc` / `normalizeHistoryCover`）抽到 `js/lib/`，加 5–8 个用例（不需要 DOM stub）。
- `M3u8AdFilterDataSource.filter()` 是纯字符串处理 → 加 JVM 单测，不需要模拟播放器。

---

## 8. P2-7 / P3 · 结构性改善（独立任务，不阻塞发布）

### 8.1 模块化（低风险顺序）

1. 先建 `js/lib/`：`escape.js`、`dedupe.js`、`health.js`、`pinyin.js`，**只搬运不改逻辑**，用 `<script type="module">` 或挂到 `window` 过渡。
2. 让 `tv-remote.js` 只保留“渲染 + 事件”。
3. 之后才考虑打包器（现在上 Vite/ESBuild 属于一次性大改，收益不如前两步）。

### 8.2 缓存戳自动化（替换 `?v=72`）

```bash
# scripts/stamp-assets.sh —— 按内容哈希重写 HTML 里的 ?v=
node -e '
const fs=require("fs"),c=require("crypto");
let h=fs.readFileSync("index.html","utf8");
h=h.replace(/(src|href)="(js|css|libs)\/([^"?]+)(\?v=\d+)?"/g,(m,attr,dir,file)=>{
  const p=dir+"/"+file;
  const hash=c.createHash("sha1").update(fs.readFileSync(p)).digest("hex").slice(0,8);
  return `${attr}="${dir}/${file}?v=${hash}"`;
});
fs.writeFileSync("index.html",h);'
```

在 `scripts/build-apk.sh` / `start.sh` 前置调用；或者更省事：`server.mjs` 渲染 HTML 时按文件 mtime 替换。

### 8.3 死代码清理

```bash
git rm js/pwa-register.js js/sha256.js service-worker.js js/watch.js watch.html about.html
# middleware.js / functions/_middleware.js 目前从 js/sha256.js import —— 改为 lib/sha256.mjs
```

顺带合并 `js/hash.js` 与 `js/sha256.js`（现在仓库里有两套 SHA-256 实现）。

### 8.4 README 措辞

把「密码门与代理鉴权将正常生效」改成：

> 前端密码只用于防止误触（验证状态存在 localStorage，可被绕过）；**真正的安全边界是代理鉴权的 `sig`**。公网部署必须设置 `PASSWORD`，并建议同时配置 `ALLOW_HOSTS` 与本机反向代理的限速。

---

## 9. 验证记录（本次实跑，可复现）

### 9.1 补丁应用

```bash
$ git apply --check docs/history/p0-auth-ssrf.patch && echo OK
OK
$ git apply --stat docs/history/p0-auth-ssrf.patch | tail -1
 12 files changed, 486 insertions(+), 62 deletions(-)
```

### 9.2 测试

```
$ npm test
ℹ tests 27
ℹ pass 27
ℹ fail 0
ℹ duration_ms 2113
```

### 9.3 端到端（打补丁后的 `server.mjs`，`PASSWORD=testpw123`）

```
/proxy/<豆瓣URL>?sig=<正确>&t=<now>   → 404   （鉴权通过，404 是豆瓣自己返回的）
/proxy/<豆瓣URL>?auth=<旧sha256>&t=…  → 401   （旧永久钥匙已作废）

/server.mjs                           → 404
/lib/proxy-core.mjs                   → 404
/test/proxy-core.test.mjs             → 404
/node_modules/express/package.json    → 404
/js/tv-remote.js                      → 200
/css/tv.css /image/logo.png           → 200
/index.html /manifest.json            → 200
```

### 9.4 SSRF（补丁后）

```
http://127.0.0.1:PORT/                  → 400
http://[::ffff:127.0.0.1]:PORT/         → 400      ← 修复前是 200 INTERNAL-SECRET
http://[::ffff:7f00:1]:PORT/            → 400
http://169.254.169.254/latest/meta-data/→ 400      ← 修复前根本没被拦
http://[::]:PORT/                       → 400
```

---

## 10. 回滚

补丁是单文件补丁包，回滚成本极低：

```bash
git apply -R docs/history/p0-auth-ssrf.patch     # 撤销
# 或 git checkout -- lib/proxy-core.mjs server.mjs ...（按 git apply --stat 的清单）
```

**不要**用“双读 `auth` + `sig`”来回滚：那等于把永久钥匙留在门上（这正是 P0 的成因）。

---

## 11. 残余风险（修完仍然存在，需要知情）

| 风险 | 说明 | 缓解 |
|---|---|---|
| DNS rebinding | Serverless/Workers 层拿不到“实际连接到的 IP”，域名可解析到内网 | **配 `ALLOW_HOSTS`**（唯一有效手段）；或在自建兜底服务里做连接后校验 |
| 平台无真实 IP | 某些代理链路下 `x-forwarded-for` 可被伪造，限速可绕过 | 生产用 Cloudflare/Vercel 的 `cf-connecting-ip` 等可信头；或在反代层限速 |
| 同页 XSS 仍可调原生桥 | `bridgeAllowed()` 挡外站导航，挡不住同页脚本 | 4.1 转义 + CSP 收紧（第二阶段） |
| 实例级熔断/限速 | Worker 冷启动会重置计数 | 需要跨实例共享时接 KV/Redis（已知限制，文档已写明） |
| 大响应体 | `MAX_BODY_BYTES=20MB`，整块读进内存 | 视频分片本就不走代理；如需更大，改流式转发 |

---

## 12. 验收清单（DoD）

- [ ] `git apply docs/history/p0-auth-ssrf.patch` 成功，`npm test` 27/27
- [ ] CI 在 APK 构建前跑测试，失败即阻断
- [ ] 用真实采集源验证：搜索 / 详情 / 豆瓣封面 / 非豆瓣海报 四条通路都出内容（不再 401）
- [ ] 配置 `ALLOW_HOSTS` 后，代理只放行名单内域名（用 `curl` 打一个外部域名应 400）
- [ ] `curl /server.mjs`、`/lib/*`、`/test/*` 全部 404
- [ ] APK：原生桥方法在非 `appassets` 页面调用时静默失败
- [ ] 真机回归（TODO.md 里那几项）：起播耗时、切集、弱网缓冲、广告过滤未被影响
- [ ] README 措辞更新（前端密码 ≠ 安全边界）

---

### 附：补丁文件清单

```
docs/history/p0-auth-ssrf.patch   （已应用，保留作改动记录）
├── lib/proxy-core.mjs            +242  ← 核心：sig 校验 / IP 网段 / 跳转复验 / 限速 / 白名单
├── server.mjs                     +20  ← 传 sig + clientIp；静态白名单；安全头
├── api/proxy/[...path].mjs         +8
├── netlify/functions/proxy.mjs     +8
├── functions/proxy/[[path]].js     +4
├── js/config.js                   ±12  ← 豆瓣图片 URL: auth → sig
├── js/tv-remote.js                ±20  ← esc 5 字符 / 图片属性转义 / 标题转义
├── test/proxy-core.test.mjs      +105  ← 13 → 20 用例
├── test/proxy-adapters.test.mjs   ±22  ← 改用 sig
├── test/proxy-guard.test.mjs      +61  ← SSRF 矩阵（新增）
├── test/sig-contract.test.mjs     +44  ← 三端签名契约（新增）
└── package.json                    ±2  ← npm test 覆盖全部用例
```

---

## 13. 第三批执行记录（CSP 第二阶段 + 结构性改善）

### 13.1 已完成（提交见 git log）

| 项 | 内容 | 验证 |
|---|---|---|
| §4.2 B（CSP 第二步） | 页面里 0 个内联 `<script>`、0 个内联 `on*` 事件 → `script-src 'self'` | `test/csp.test.mjs`（7 条静态断言）+ e2e「无 CSP 违规」 |
| 事件委托 | 新增 `js/lib/handlers.js`：`data-action` / `data-submit` / `data-img-error` / `data-img-load`，5 处带参动作走参数适配器 | e2e 断言「点击真的调到函数」「图片兜底生效」 |
| 环境变量注入 | 内联 `<script>window.__ENV__.PASSWORD="…"</script>` → `<meta name="veliora-password-hash">`；服务端 / Vercel / Cloudflare / Netlify / APK 五处替换点同步 | `test/csp.test.mjs` 断言五处都不再替换旧写法；e2e 断言 meta 里是 64 位哈希 |
| §8.3 死代码 | 删除 `js/pwa-register.js`、`service-worker.js`、`js/watch.js`、`watch.html`；`server.mjs` 白名单同步 | `test/csp.test.mjs` 断言白名单不再暴露 |
| §8.3 SHA-256 合并 | 三套 → 一套：删 `libs/sha256.min.js`、`js/sha256.js`（后者在边缘运行时用 `window` 直接 ReferenceError），统一 `js/hash.js` | `test/sig-contract.test.mjs`（与 `node:crypto` 逐字节对齐） |
| §8.2 缓存戳自动化 | `scripts/stamp-assets.mjs`（`npm run stamp` / `stamp:check`），`build-apk.sh` 前置执行，CI 校验 | `test/stamp.test.mjs`（5 条） |
| §8.1 纯函数抽取 | `js/lib/escape.js`、`quality.js`、`dedupe.js`、`health.js`（只搬运不改逻辑） | `test/escape.test.mjs` + `test/lib-pure.test.mjs`（11 条） |
| §8.4 措辞 | README 已经写明「前端密码只防误触，真正的边界是 `sig`」 | — |

### 13.2 仍然推迟（不要顺手做）

- **单元格渲染全面改 `textContent`**（§4.2 C）：现在靠 `esc()` 统一转义已足够；再改是 4000 行 UI 文件的大改，收益小于回归风险。
- **打包器 / ESM 拆分 `tv-remote.js`**（§8.1 第 2、3 步）：纯函数已经抽出来了，剩下的都是 DOM + 遥控器状态机，拆了也难单测。
- **CI 里跑浏览器冒烟**：ubuntu runner 的系统 Chrome 158 在 `--headless` 下不暴露 DevTools（`ECONNREFUSED`，且不打印 `DevTools listening`）。要进 CI 得换 Playwright 自带 chromium（新增依赖），回归现由 `test/escape.test.mjs` 在单测层守住。

### 13.3 测试基线（本批结束）

```
$ npm test          → 50 pass / 0 fail
$ npm run test:e2e  → 17 pass / 0 fail（真 Chrome）
$ npm run stamp:check → 缓存戳都是最新的
```

### 13.4 补测：远程转发端点的两份实现

用户的实际部署形态是「**只发 APK + 一台 VPS 跑转发端点**」，公网网页部署用不到。
检查时发现 `scripts/proxy-lite.py` 还停留在旧契约（`?auth=<sha256(密码)>` = 永久钥匙），
而客户端早已只发 `sig` —— 后果是「用 .py 部署的 VPS 全部 401」，而且钥匙是永久的。

| 动作 | 说明 |
|---|---|
| `scripts/proxy-lite.py` 重写鉴权 | 与 `.go` / `lib/proxy-core.mjs` 同一套：`sig = HMAC-SHA256(sha256(PASSWORD), "v1|" + floor(t_ms/60000))`，`t` 必须在 ±`AUTH_WINDOW` 内，旧的 `auth=` 一律 401 |
| 同步补齐 | 限速（`RATE_PER_MIN` 令牌桶）、来源白名单（`ALLOW_CLIENTS`）、目标网段表（`BLOCKED_V4/V6` + IPv4-mapped + 域名后缀）、`DENY_IPS` |
| `scripts/check-remote-proxy.mjs` | 一条命令自检线上端点：正确签名 / 无签名 / 旧 `auth=` / 过期 `t` 四个用例 |
| `test/proxy-lite-py.test.mjs` | 9 条：真实拉起 `proxy-lite.py`，跨实现验证签名矩阵与 SSRF（不联网） |

实测（同一套密码，本地起服务后跑自检脚本）：

```
$ node scripts/check-remote-proxy.mjs http://127.0.0.1:18190/proxy/ --password vps-test-password-1234   # Python 版
✅ 正确签名 → 400   ✅ 不带签名 → 401   ✅ 旧 ?auth= → 401   ✅ 5 分钟前的签名 → 401

$ node scripts/check-remote-proxy.mjs http://127.0.0.1:18191/proxy/ --password vps-test-password-1234   # Go 版
✅ 正确签名 → 400   ✅ 不带签名 → 401   ✅ 旧 ?auth= → 401   ✅ 5 分钟前的签名 → 401

$ node scripts/check-remote-proxy.mjs http://127.0.0.1:18191/proxy/ --password wrong-password
❌ 正确签名 → 401 （密码不对，退出码 1）
```
