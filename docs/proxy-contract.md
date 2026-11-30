# 代理契约（JS / Kotlin / Go 三端必须一致）

> 这份文档是「机器可读」的补充说明：凡是能写成测试的规则，都应该在
> `test/sig-contract.test.mjs` / `test/proxy-guard.test.mjs` / `test/proxy-core.test.mjs` 里有对应用例。
> 仓库外还跑着一份 `scripts/proxy-lite.go`（VPS 转发端点，见 `.gitignore`），它也必须遵守本契约。

---

## 1. 鉴权：只接受时间签名

```
sig = HMAC-SHA256( hex(SHA-256(PASSWORD)) , "v1|" + floor(t / 60000) )
```

* `key` 是**密码哈希字符串的 ASCII 字节**（64 个 hex 字符），不是哈希的二进制。
* 只接受 `?sig=<64 hex>&t=<毫秒时间戳>`；**静态 `?auth=sha256(PASSWORD)` 一律 401**。
  静态哈希是永久钥匙，抓到一次就能无限用，已废弃。
* 时间窗：`|now - t| <= AUTH_WINDOW`（默认 90 秒）。**缺 `t` 直接 401**。
* 签名按分钟分桶，比较时接受 `now-1 / now / now+1` 三个桶（覆盖跨分钟边界）。
* 比较必须**定长**（`crypto.timingSafeEqual` 或按位异或累加），不要用 `===` / `!=`。

固定测试向量（改算法必须同步改这里，并且三端一起改）：

| PASSWORD | SHA-256(PASSWORD) | 消息 | 期望 sig |
|---|---|---|---|
| `test-password` | 见 `test/sig-contract.test.mjs` 运行时计算 | `v1|29000000` | 同文件断言（js/hash.js ≡ node:crypto） |

> 三端实现位置：`js/hash.js`（纯 JS，浏览器/局域网 http 也能用）、
> `lib/proxy-core.mjs`（WebCrypto）、`ProxyHandler.kt`（javax.crypto）、`scripts/proxy-lite.go`。

---

## 2. 目标地址防护（SSRF）

**必须**先归一化 host，再判断：

* 去 IPv6 方括号、去结尾的点、转小写。
* `::ffff:<IPv4>` / `::ffff:<hi>:<lo>`（IPv4-mapped）**展开成 IPv4 后再判断**。
* 纯数字 host（`2130706433`）按 IPv4 数值解析后再判断。

| 环境 | 必须拦截 |
|---|---|
| 公网部署（`server.mjs` / Serverless） | `0.0.0.0/8`、`10/8`、`100.64/10`、`127/8`、`169.254/16`、`172.16/12`、`192.0.0/24`、`192.168/16`、`198.18/15`、`224/4`、`240/4`、`::1`、`::`、`fe80::/10`、`fc00::/7`、`ff00::/8`、`localhost/.localhost/.local/.internal/.home.arpa` |
| APK 本机代理（`ProxyHandler.kt`） | 只拦 `0.0.0.0/8`、`127/8`、`169.254/16`、`::1`、`::`、`fe80::/10`、`fc00::/7`、`ff00::/8`、`.local/.internal/.home.arpa` |

**为什么 APK 不拦 RFC1918**：用户把采集源放在局域网（`http://192.168.1.10:8080/api.php/provide/vod`）是合法用法；APK 的代理只在手机内部可达，不构成公网 SSRF 入口。

**跳转**：禁止 `redirect: 'follow'`。必须手动跟，**每一跳都重新过上面的校验**，最多 `MAX_REDIRECTS`（默认 4）。

**白名单**：`ALLOW_HOSTS` 非空时，只放行名单内域名（含子域）。这是唯一能防 DNS rebinding 的手段（运行层拿不到「实际连到的 IP」）。

---

## 3. 错误文案（是契约，不是装饰）

前端 `js/search.js` 用正则判断「这个源是不是真的坏了」，判断依据就是代理返回的**错误文案**：

| 文案含 | 语义 | 前端行为 |
|---|---|---|
| `ENOTFOUND` / `ECONNREFUSED` / `certificate` / `UNABLE_TO_VERIFY` | 永久故障 | 计入源健康，连续 3 次进入冷却 |
| `403` + body 含 `forbidden/cloudflare/防盗链/cf-ray` | 被封锁 | 同上 |
| 超时 / `504` / `503` / 5xx / `429` | 慢或瞬时 | **不计入故障**（「慢 ≠ 坏」） |
| `401` | 本站鉴权失败 | 不归因于采集源 |

任何一端改文案，都要同步检查 `js/search.js` 的 `HARD_FAILURE_BODY` / `BAN_BODY` 正则。

---

## 4. 上游请求头

* `User-Agent`：固定桌面 Chrome 91（采集站普遍按 UA 放行）。
* 豆瓣域（`douban.com` / `doubanio.com`）：补 `Referer: https://movie.douban.com/`、`Accept-Language: zh-CN,zh;q=0.9`、随机 11 位 `bid` cookie。
* 响应头过滤：`content-security-policy`、`cookie`、`set-cookie`、`x-frame-options`、`access-control-*`、`content-encoding`、`content-length`、`transfer-encoding`、`connection`。
* 二进制原样透传，`content-length` 由代理按实际字节重算；**m3u8 不在代理层改写**。

---

## 5. 重试与熔断

* 单次超时 `REQUEST_TIMEOUT`（默认 8s），总预算 `REQUEST_TOTAL_TIMEOUT`（默认 10s）。
* 只重试瞬时错误：`429`、`5xx`、`ECONNRESET/EAI_AGAIN/EPIPE/...`；证书类错误、`ENOTFOUND` 不重试。
* host 熔断：连续 `BREAKER_THRESHOLD`（默认 4）次**致命**失败 → 冷却 `BREAKER_COOLDOWN`（默认 60s），半开时只放一个探测。
* 并发上限 `MAX_UPSTREAM_CONCURRENCY`（默认 48）——太小会让聚合搜索排队超时，表现为「源变少」。

---

## 6. 变更流程

1. 改算法/网段/文案 → 先改本文件与测试向量。
2. 跑 `npm test`（含 `sig-contract` / `proxy-guard` / 三个适配器）。
3. 三端（JS / Kotlin / Go）同步改，CI 必须绿。
4. 版本号同步：`package.json`、`js/config.js`、`android/app/build.gradle.kts` 三处一致。
