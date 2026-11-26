// SHA-256（纯 JS，经 js/hash.js 实现）
// 原来直接用 crypto.subtle，但它只在安全上下文可用：
// 从 http://192.168.x.x 打开页面时 subtle 是 undefined，密码哈希会算不出来。
export async function sha256(message) {
    if (window.VelioraHash && window.VelioraHash.sha256Hex) {
        return window.VelioraHash.sha256Hex(message);
    }
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(message));
    return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}
