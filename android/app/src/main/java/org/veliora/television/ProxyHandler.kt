package org.veliora.television

import android.net.Uri
import android.util.Log
import android.webkit.WebResourceResponse
import okhttp3.Call
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import java.io.ByteArrayInputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit
import javax.net.ssl.SSLException

/**
 * 原生实现 server.mjs 的 /proxy/<encodeURIComponent(url)> 端点。
 * 行为对齐 server.mjs：UA 伪装、豆瓣图床 Referer、敏感响应头过滤，以及
 * 「重试分类 / 总时间预算 / host 熔断 / 客户端断开即中止上游 / 连接池复用」那一套。
 * 本地 App 内部信任，跳过 auth 参数校验（server.mjs 的密码鉴权是为公网部署设计的）。
 */
class ProxyHandler {

    companion object {
        private const val TAG = "VelioraProxy"

        // 与 server.mjs config.userAgent 一致
        const val USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36"

        // server.mjs BLOCKED_HOSTS 同款默认值
        private val BLOCKED_HOSTS = setOf("localhost", "127.0.0.1", "0.0.0.0", "::1")
        // 额外的前缀黑名单（与 .env.example 的 BLOCKED_IP_PREFIXES 对应，一般留空）
        private val BLOCKED_IP_PREFIXES = listOf<String>()

        // 只挡「本机 + 链路本地」。APK 的代理跑在手机上，用户把采集源放在局域网
        // （http://192.168.1.10:8080/api.php/provide/vod）是合法用法；
        // 公网部署才需要连 RFC1918 一起挡（见 lib/proxy-core.mjs 的 BLOCKED_V4_RANGES）。
        private val BLOCKED_V4_RANGES = listOf(
            0x00000000L to 8,      // 0.0.0.0/8
            0x7f000000L to 8,      // 127/8
            0xa9fe0000L to 16      // 169.254/16（云元数据）
        )

        // server.mjs FILTERED_HEADERS + WebView 不适用的传输层头
        private val FILTERED_HEADERS = setOf(
            "content-security-policy", "cookie", "set-cookie",
            "x-frame-options", "access-control-allow-origin",
            "content-encoding", "content-length", "transfer-encoding", "connection"
        )

        // ---- 对齐 server.mjs 的请求策略 ----
        // 单个代理请求的总时间预算：所有重试加起来不超过它（server.mjs REQUEST_TOTAL_TIMEOUT）
        private const val TOTAL_TIMEOUT_MS = 10_000L
        private const val CONNECT_TIMEOUT_MS = 5_000L
        private const val READ_TIMEOUT_MS = 8_000L
        private const val MAX_RETRIES = 2
        // 只有“秒失败”才重试：慢着慢着才失败的再重试只会把等待翻倍
        private const val FAST_FAILURE_MS = 2_000L
        private const val BACKOFF_BASE_MS = 150L
        private const val BACKOFF_MAX_MS = 800L

        // host 熔断：连续硬失败达阈值就短路，冷却后只放一个探测（半开）
        private const val BREAKER_THRESHOLD = 4
        private const val BREAKER_COOLDOWN_MS = 60_000L

        // 上游并发上限（同 server.mjs MAX_UPSTREAM_CONCURRENCY）。
        // 16 太容易排队（一次聚合搜索几十个源同时打进来），排队即超时即“源变少”
        private const val MAX_UPSTREAM = 48

        private val RETRYABLE_MSG = Regex(
            "ECONNRESET|ECONNREFUSED|ETIMEDOUT|EPIPE|socket hang up|timeout",
            RegexOption.IGNORE_CASE
        )
    }

    private class Breaker(var fails: Int = 0, var openUntil: Long = 0L, var probing: Boolean = false)

    // ---------- 远程转发 ----------
    // 页面始终请求同源的 /proxy/<目标>（不跨域、不混合内容），是否真的由本机出网
    // 由 remoteBase 决定：为空=本机直连；非空=交给远端的转发端点
    // （例如 http://1.2.3.4:8080/proxy/）。这样不需要域名，也不需要 TLS。
    // 国内可达的域名：即使配了远程转发也由本机直连。
    // 豆瓣按海外 IP 拒绝是常态，而且为了几张封面绕一圈境外毫无意义。
    private val LOCAL_ONLY_HOSTS = listOf("douban.com", "doubanio.com", "douban.fm")

    @Volatile private var remoteBase: String = ""
    @Volatile private var remoteAuth: String = ""

    fun setRemote(base: String?, auth: String?) {
        remoteBase = base?.trim().orEmpty()
        if (remoteBase.isNotEmpty() && !remoteBase.endsWith("/")) remoteBase = "$remoteBase/"
        remoteAuth = auth?.trim().orEmpty()
        if (remoteBase.isNotEmpty()) {
            breakers.clear()   // 目标 host 的熔断记录在远程模式下没有意义
            Log.i(TAG, "已切换到远程转发: $remoteBase")
        } else {
            Log.i(TAG, "已切回本机直连")
        }
    }

    fun isRemote(): Boolean = remoteBase.isNotEmpty()

    /** 该目标是否应该走本机直连（未配远程，或属于国内可达域名） */
    private fun useLocalLink(target: String): Boolean {
        if (remoteBase.isEmpty()) return true
        val h = hostOf(target)?.lowercase() ?: return true
        return LOCAL_ONLY_HOSTS.any { h == it || h.endsWith(".$it") }
    }

    /** 把目标 URL 包装成远端端点的请求地址；未配置远程时原样返回 */
    private fun upstreamUrl(target: String): String {
        val base = remoteBase
        if (useLocalLink(target)) return target
        val sb = StringBuilder(base)
        sb.append(URLEncoder.encode(target, "UTF-8"))
        if (remoteAuth.isNotEmpty()) {
            // 时间签名：sig = HMAC-SHA256(密码哈希, "v1|<分钟桶>")。
            // 相比静态 auth（永久有效的钥匙），它一分钟一换，URL 泄露也很快作废。
            // 服务端只认签名；算不出来就不带参数（会 401，但不会退回静态钥匙）
            sb.append("?sig=").append(bucketSig()).append("&t=").append(System.currentTimeMillis())
        }
        return sb.toString()
    }

    /** 当前分钟桶的 HMAC 签名；算法与 js/proxy-auth.js、proxy-lite.go 保持一致 */
    private fun bucketSig(): String = try {
        val bucket = System.currentTimeMillis() / 60000
        val mac = javax.crypto.Mac.getInstance("HmacSHA256")
        mac.init(javax.crypto.spec.SecretKeySpec(remoteAuth.toByteArray(), "HmacSHA256"))
        mac.doFinal("v1|$bucket".toByteArray())
            .joinToString("") { String.format("%02x", it) }
    } catch (e: Exception) {
        ""   // 算不出来就回退旧式 auth
    }

    private val breakers = ConcurrentHashMap<String, Breaker>()
    private val upstreamSlots = Semaphore(MAX_UPSTREAM, true)

    // 远程模式下真正的耗时在远端（它自己有 12s 上游超时），本机这层只等它回包，
    // 用直连时那套 10s 总预算会把慢源提前掉断，所以单独给一个宽松的 client。
    private val remoteClient = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
        .followRedirects(true)
        .followSslRedirects(true)
        .retryOnConnectionFailure(true)
        .build()

    private val client = OkHttpClient.Builder()
        .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .readTimeout(READ_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        // 整次调用的硬上限（含重定向）——对应 server.mjs 的总预算
        .callTimeout(TOTAL_TIMEOUT_MS, TimeUnit.MILLISECONDS)
        .connectionPool(ConnectionPool(8, 5, TimeUnit.MINUTES))
        .followRedirects(true)
        .followSslRedirects(true)
        // 连接层的路由重试（换 IP 重连），不重试 4xx/5xx
        .retryOnConnectionFailure(true)
        .build()

    // ---------- host 熔断 ----------

    private fun breakerAllow(host: String): Boolean {
        val b = breakers[host] ?: return true
        synchronized(b) {
            val now = System.currentTimeMillis()
            if (b.openUntil > 0 && now < b.openUntil) return false      // 熔断中
            if (b.openUntil > 0) {                                      // 冷却结束：半开
                if (b.probing) return false
                b.probing = true
            }
        }
        return true
    }

    private fun breakerSuccess(host: String) {
        breakers.remove(host)
    }

    private fun breakerFailure(host: String) {
        val b = breakers.getOrPut(host) { Breaker() }
        synchronized(b) {
            b.fails++
            b.probing = false
            if (b.fails >= BREAKER_THRESHOLD) {
                b.openUntil = System.currentTimeMillis() + BREAKER_COOLDOWN_MS
                b.fails = 0
                Log.i(TAG, "熔断 host $host，冷却 ${BREAKER_COOLDOWN_MS / 1000}s")
            }
        }
    }

    /** 客户端提前断开 / 不可归类的结果：不算故障，但要把半开探测标记放回去 */
    private fun breakerReleaseProbe(host: String?) {
        if (host == null) return
        breakers[host]?.let { synchronized(it) { it.probing = false } }
    }

    private fun isHardHostException(e: Exception): Boolean =
        e is UnknownHostException || e is ConnectException || e is SSLException

    /**
     * 让错误体与 server.mjs 的文案对齐，这样前端 isHardSourceFailure 的同一个正则
     * （certificate / ENOTFOUND / ECONNREFUSED）在 App 里也能命中，两层熔断判断一致。
     * 超时不加任何关键词 —— 慢 ≠ 坏。
     */
    private fun errorBodyFor(e: Exception): String = when (e) {
        is UnknownHostException -> "代理请求失败: ENOTFOUND ${e.message}"
        is SSLException -> "代理请求失败: certificate ${e.message}"
        is ConnectException -> "代理请求失败: ECONNREFUSED ${e.message}"
        else -> "代理请求失败: ${e.message}"
    }

    private fun isRetryable(e: IOException): Boolean = when (e) {
        is UnknownHostException -> false     // DNS 找不到是永久的
        is SSLException -> false             // 证书问题重试无意义
        is SocketTimeoutException -> true
        is ConnectException -> true
        else -> RETRYABLE_MSG.containsMatchIn(e.message ?: "")
    }

    // ---------- 主入口 ----------

    fun handle(uri: Uri): WebResourceResponse {
        val target: String
        try {
            // 必须用 encodedPath：目标 URL 的 ?& 等字符以百分号编码存在于路径段中
            val encoded = uri.encodedPath?.removePrefix("/proxy/") ?: ""
            target = URLDecoder.decode(encoded, "UTF-8")
        } catch (e: Exception) {
            return errorResponse(400, "无效的代理路径")
        }

        if (!isValidUrl(target)) {
            return errorResponse(400, "无效或被禁止的目标 URL")
        }

        // 远程模式下本机并没有直连目标，目标 host 的成功/失败不代表本机链路状况，
        // 所以不在本地做熔断（远端服务自己有）
        val host = if (useLocalLink(target)) hostOf(target) else null
        if (host != null && !breakerAllow(host)) {
            return errorResponse(503, "上游 $host 近期连续失败，已临时熔断")
        }

        var acquired = false
        try {
            acquired = upstreamSlots.tryAcquire(2, TimeUnit.SECONDS)
        } catch (e: InterruptedException) {
            Thread.currentThread().interrupt()
        }

        try {
            return executeWithRetry(target, host)
        } catch (e: Exception) {
            // 记账已在 executeWithRetry 内完成，这里只负责回错误。
            // 错误体里带上 JS 侧能识别的字样，让「客户端源熔断」也判得准。
            Log.w(TAG, "代理请求失败: $target", e)
            return errorResponse(502, errorBodyFor(e))
        } finally {
            if (acquired) upstreamSlots.release()
        }
    }

    /**
     * 带总预算 + 错误分类重试的执行。
     * 只在“瞬时且秒失败”时重试；证书过期 / DNS 找不到 / 403 直接放弃并记入熔断。
     */
    private fun executeWithRetry(target: String, host: String?): WebResourceResponse {
        val reqBuilder = Request.Builder()
            .url(upstreamUrl(target))
            .header("User-Agent", USER_AGENT)
            .header("Accept", "*/*")
        // 豆瓣：图床缺 Referer 返回 418；接口缺 Cookie 会被判「异常请求」。
        // bid 是豆瓣的匿名 cookie，随机生成即可显著降低风控命中率。
        if (target.contains("douban.com") || target.contains("doubanio.com")) {
            reqBuilder.header("Referer", "https://movie.douban.com/")
            reqBuilder.header("Accept-Language", "zh-CN,zh;q=0.9")
            reqBuilder.header("Cookie", "bid=" + randomBid())
        }
        val req = reqBuilder.build()

        val deadline = System.currentTimeMillis() + TOTAL_TIMEOUT_MS
        var attempt = 0
        var backoff = BACKOFF_BASE_MS
        var lastError: Exception? = null

        while (true) {
            val started = System.currentTimeMillis()
            if (started >= deadline) break
            attempt++

            try {
                val call = (if (useLocalLink(target)) client else remoteClient).newCall(req)
                val resp = call.execute()

                // 5xx / 429 可重试；重试次数用尽后按最终结果返回
                if ((resp.code == 429 || resp.code >= 500) && attempt <= MAX_RETRIES) {
                    lastError = IOException("HTTP ${resp.code}")
                    resp.close()
                } else {
                    accountBreaker(host, resp)
                    return buildResponse(resp, call)
                }
            } catch (e: IOException) {
                lastError = e
                val elapsed = System.currentTimeMillis() - started
                val canRetry = isRetryable(e) && elapsed < FAST_FAILURE_MS &&
                    attempt <= MAX_RETRIES && System.currentTimeMillis() < deadline
                if (!canRetry) {
                    if (host != null) {
                        if (isHardHostException(e)) breakerFailure(host) else breakerReleaseProbe(host)
                    }
                    throw e
                }
            } catch (e: Exception) {
                breakerReleaseProbe(host)
                throw e
            }

            // 退避后重试，且必须留在总预算内
            if (System.currentTimeMillis() + backoff >= deadline) break
            try {
                Thread.sleep(backoff)
            } catch (ie: InterruptedException) {
                Thread.currentThread().interrupt()
                break
            }
            backoff = minOf(backoff * 2, BACKOFF_MAX_MS)
        }

        breakerReleaseProbe(host)
        throw SocketTimeoutException(lastError?.message ?: "代理请求超时（总预算 ${TOTAL_TIMEOUT_MS}ms）")
    }

    private fun accountBreaker(host: String?, resp: Response) {
        if (host == null) return
        when {
            resp.isSuccessful -> breakerSuccess(host)
            resp.code == 401 || resp.code == 403 -> breakerFailure(host)
            else -> breakerReleaseProbe(host)
        }
    }

    private fun buildResponse(resp: Response, call: Call): WebResourceResponse {
        val body = resp.body
        if (body == null) {
            resp.close()
            return errorResponse(502, "目标无响应体")
        }

        val contentType = body.contentType()
        val mime = contentType?.let { "${it.type}/${it.subtype}" } ?: "application/octet-stream"
        val charset = contentType?.charset()?.name()

        val headers = mutableMapOf<String, String>()
        for ((name, value) in resp.headers) {
            if (name.lowercase() !in FILTERED_HEADERS) headers[name] = value
        }
        headers["Access-Control-Allow-Origin"] = "*"

        // WebResourceResponse 不允许 3xx 状态码、空的或非 ASCII 的 reasonPhrase
        var code = resp.code
        if (code in 300..399) code = 502
        val reason = resp.message.ifBlank { "OK" }.let {
            if (it.all { c -> c.code in 32..126 }) it else "OK"
        }

        // 客户端（WebView）提前取消会 close 这个流 → 顺手 cancel 上游，别再空转
        return WebResourceResponse(
            mime, charset, code, reason, headers,
            CancelOnCloseInputStream(body.byteStream(), call)
        )
    }

    /**
     * 直接抓取文本（用于「从 URL 导入配置」）。
     * 这里不复用 isValidUrl：那个内网拦截是给公网代理防 SSRF 的，而此处目标是用户
     * 自己输入的地址（常是局域网静态服务器）。浏览器 fetch 会被 CORS 拦住，所以走原生。
     * 失败返回空串。
     */
    fun fetchText(target: String): String {
        if (!target.startsWith("http://") && !target.startsWith("https://")) return ""
        return try {
            // 导入配置可能较大，给比代理请求更宽的超时；newBuilder 共享连接池
            val c = client.newBuilder().callTimeout(20, TimeUnit.SECONDS).build()
            val req = Request.Builder()
                .url(target)
                .header("User-Agent", USER_AGENT)
                .header("Accept", "application/json, text/plain, */*")
                .build()
            c.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) "" else resp.body?.string() ?: ""
            }
        } catch (e: Exception) {
            Log.w(TAG, "fetchText 失败: $target", e)
            ""
        }
    }

    /**
     * 对齐 lib/proxy-core.mjs 的 isValidTargetUrl：仅 http/https，拦截本机地址。
     * 与 JS 侧不同的地方：**不封 RFC1918**，因为局域网采集源是 APK 的合法用法。
     * 必须先把 host 归一化（去括号 / 去尾点 / IPv4-mapped 展开），否则
     * [::ffff:127.0.0.1] 这类写法会漏过去（java.net.URI 不会替你归一化）。
     */
    private fun isValidUrl(url: String): Boolean {
        val parsed = try {
            URI(url)
        } catch (e: Exception) {
            return false
        }
        if (parsed.scheme != "http" && parsed.scheme != "https") return false
        val host = parsed.host ?: return false
        return !isBlockedHost(host)
    }

    private fun isBlockedHost(raw: String): Boolean {
        val host = raw.lowercase().removeSurrounding("[", "]").trimEnd('.')
        if (host.isEmpty()) return true
        if (host in BLOCKED_HOSTS) return true
        if (host == "localhost" || host.endsWith(".localhost") || host.endsWith(".local") ||
            host.endsWith(".internal") || host.endsWith(".home.arpa")) return true
        if (BLOCKED_IP_PREFIXES.any { host.startsWith(it) }) return true
        if (host.contains(':')) return isBlockedV6(host)
        if (host.matches(Regex("""\d{1,3}(\.\d{1,3}){3}"""))) return isBlockedV4(host)
        // 纯数字写法（http://2130706433/）：InetAddress 会当 IPv4 解析，这里提前拦
        if (host.all { it.isDigit() }) {
            val n = host.toLongOrNull() ?: return true
            if (n in 0..0xFFFFFFFFL) return isBlockedV4(dottedFromLong(n))
        }
        return false
    }

    private fun dottedFromLong(value: Long): String =
        listOf((value shr 24) and 255L, (value shr 16) and 255L, (value shr 8) and 255L, value and 255L)
            .joinToString(".")

    private fun isBlockedV4(host: String): Boolean {
        val parts = host.split('.')
        if (parts.size != 4) return false
        var ip = 0L
        for (part in parts) {
            val v = part.toIntOrNull() ?: return false
            if (v !in 0..255) return false
            ip = ip * 256 + v
        }
        return BLOCKED_V4_RANGES.any { (net, bits) ->
            val mask = if (bits == 0) 0L else (0xFFFFFFFFL shl (32 - bits)) and 0xFFFFFFFFL
            (ip and mask) == net
        }
    }

    /** ::ffff:127.0.0.1 / ::ffff:7f00:1 / ::127.0.0.1 → 对应的 IPv4 字符串 */
    private fun mappedV4(host: String): String? {
        val rest = when {
            host.startsWith("::ffff:") -> host.substring(7)
            host.startsWith("::") -> host.substring(2)
            else -> return null
        }
        if (rest.isEmpty()) return null
        if (rest.matches(Regex("""\d{1,3}(\.\d{1,3}){3}"""))) return rest
        val groups = rest.split(':')
        if (groups.size == 2 && groups.all { it.matches(Regex("[0-9a-f]{1,4}")) }) {
            val hi = groups[0].toInt(16)
            val lo = groups[1].toInt(16)
            return listOf((hi shr 8) and 255, hi and 255, (lo shr 8) and 255, lo and 255)
                .joinToString(".")
        }
        if (groups.size == 1 && groups[0].matches(Regex("[0-9a-f]{1,4}"))) {
            val lo = groups[0].toInt(16)
            return listOf(0, 0, (lo shr 8) and 255, lo and 255).joinToString(".")
        }
        return null
    }

    private fun isBlockedV6(host: String): Boolean {
        if (host == "::" || host == "::1") return true
        mappedV4(host)?.let { return isBlockedV4(it) }
        val first = host.substringBefore(':').toIntOrNull(16) ?: return false
        if ((first and 0xffc0) == 0xfe80) return true     // fe80::/10
        if ((first and 0xfe00) == 0xfc00) return true     // fc00::/7
        if ((first and 0xff00) == 0xff00) return true     // ff00::/8
        return false
    }

    /** 豆瓣匿名 cookie bid：11 位小写字母数字 */
    private fun randomBid(): String {
        val chars = "abcdefghijklmnopqrstuvwxyz0123456789"
        return (1..11).map { chars.random() }.joinToString("")
    }

    private fun hostOf(url: String): String? = try {
        URI(url).host
    } catch (e: Exception) {
        null
    }

    private fun errorResponse(code: Int, message: String): WebResourceResponse {
        val json = """{"success":false,"error":"$message"}"""
        // reasonPhrase 需为 ASCII，中文信息放在 JSON body 里
        return WebResourceResponse(
            "application/json", "utf-8", code, "Proxy Error",
            mapOf("Access-Control-Allow-Origin" to "*"),
            ByteArrayInputStream(json.toByteArray(Charsets.UTF_8))
        )
    }

    /** 关闭即取消上游 call：WebView 中断请求时不会再让连接空转 */
    private class CancelOnCloseInputStream(
        delegate: InputStream,
        private val call: Call
    ) : FilterInputStream(delegate) {
        override fun close() {
            try {
                super.close()
            } finally {
                call.cancel()
            }
        }
    }
}
