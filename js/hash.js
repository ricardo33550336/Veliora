// 纯 JS 的 SHA-256 / HMAC-SHA256（同步，无依赖）
//
// 为什么不直接用 crypto.subtle：
//   它是「安全上下文」专属 API。页面从 http://192.168.x.x:8080 这种局域网地址
//   打开时（电视、平板、另一台电脑），window.crypto.subtle 是 undefined，
//   于是签名算不出来，所有走代理的请求都变成无鉴权 → 401，封面整片白。
//   localhost 和 https 才有 subtle，所以这个问题只在真正用的设备上出现。
//
// 这个实现只做两件事：sha256Hex(string) 和 hmacSha256Hex(keyStr, msgStr)。
// 不是通用哈希库，输入按 UTF-8 处理。
(function () {
    'use strict';

    const K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
    ];

    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }

    /** 字符串 → UTF-8 字节（不用 TextEncoder，老 WebView 里也可能没有） */
    function utf8Bytes(str) {
        const out = [];
        for (let i = 0; i < str.length; i++) {
            let c = str.charCodeAt(i);
            if (c < 0x80) {
                out.push(c);
            } else if (c < 0x800) {
                out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
            } else if (c >= 0xd800 && c <= 0xdbff && i + 1 < str.length) {
                const c2 = str.charCodeAt(i + 1);
                if (c2 >= 0xdc00 && c2 <= 0xdfff) {
                    const cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
                    out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f),
                             0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
                    i++;
                    continue;
                }
                out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            } else {
                out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
            }
        }
        return out;
    }

    /** 核心：字节数组 → 32 字节摘要 */
    function sha256Bytes(bytes) {
        const len = bytes.length;
        const blocks = Math.ceil((len + 9) / 64);
        const buf = new Uint8Array(blocks * 64);
        buf.set(bytes);
        buf[len] = 0x80;
        const dv = new DataView(buf.buffer);
        const bitLen = len * 8;
        dv.setUint32(blocks * 64 - 8, Math.floor(bitLen / 4294967296));
        dv.setUint32(blocks * 64 - 4, bitLen >>> 0);

        let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
        let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
        const w = new Uint32Array(64);

        for (let i = 0; i < blocks; i++) {
            const off = i * 64;
            for (let j = 0; j < 16; j++) w[j] = dv.getUint32(off + j * 4);
            for (let j = 16; j < 64; j++) {
                const s0 = rotr(w[j - 15], 7) ^ rotr(w[j - 15], 18) ^ (w[j - 15] >>> 3);
                const s1 = rotr(w[j - 2], 17) ^ rotr(w[j - 2], 19) ^ (w[j - 2] >>> 10);
                w[j] = (w[j - 16] + s0 + w[j - 7] + s1) >>> 0;
            }
            let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
            for (let j = 0; j < 64; j++) {
                const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
                const ch = (e & f) ^ (~e & g);
                const t1 = (h + S1 + ch + K[j] + w[j]) >>> 0;
                const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
                const maj = (a & b) ^ (a & c) ^ (b & c);
                const t2 = (S0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
            h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
        }

        const out = new Uint8Array(32);
        const odv = new DataView(out.buffer);
        odv.setUint32(0, h0); odv.setUint32(4, h1); odv.setUint32(8, h2); odv.setUint32(12, h3);
        odv.setUint32(16, h4); odv.setUint32(20, h5); odv.setUint32(24, h6); odv.setUint32(28, h7);
        return out;
    }

    function toHex(arr) {
        let s = '';
        for (let i = 0; i < arr.length; i++) s += (arr[i] < 16 ? '0' : '') + arr[i].toString(16);
        return s;
    }

    /** 十六进制字符串 → 字节（密码哈希就是 64 位 hex） */
    function hexToBytes(hex) {
        const clean = String(hex).replace(/[^0-9a-fA-F]/g, '');
        const n = clean.length >> 1;
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) out[i] = parseInt(clean.substr(i * 2, 2), 16);
        return out;
    }

    function sha256Hex(str) {
        return toHex(sha256Bytes(utf8Bytes(String(str))));
    }

    /**
     * HMAC-SHA256，返回 hex。
     * keyStr 是「密码哈希」（64 位 hex 字符串）——按 UTF-8 当密钥用，
     * 与 Go 侧 []byte(authHash)、Kotlin 侧 remoteAuth.toByteArray() 完全一致。
     */
    function hmacSha256Hex(keyStr, msgStr) {
        let key = utf8Bytes(String(keyStr));
        if (key.length > 64) key = Array.from(sha256Bytes(key));
        const k = new Uint8Array(64);
        k.set(key);
        const inner = new Uint8Array(64 + utf8Bytes(msgStr).length);
        const outer = new Uint8Array(64 + 32);
        const m = utf8Bytes(msgStr);
        for (let i = 0; i < 64; i++) {
            inner[i] = k[i] ^ 0x36;
            outer[i] = k[i] ^ 0x5c;
        }
        inner.set(m, 64);
        outer.set(sha256Bytes(inner), 64);
        return toHex(sha256Bytes(outer));
    }

    window.VelioraHash = { sha256Hex: sha256Hex, hmacSha256Hex: hmacSha256Hex, hexToBytes: hexToBytes };
})();