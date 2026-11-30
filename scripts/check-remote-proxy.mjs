#!/usr/bin/env node
// 远程转发端点自检：验证 VPS 上的 proxy 是否实现了「时间签名」契约。
//
// 用法：
//   node scripts/check-remote-proxy.mjs https://proxy.example.com:8080/proxy/ --password 你的密码
//   node scripts/check-remote-proxy.mjs http://1.2.3.4:8080/proxy/ --password xxx --target https://www.douban.com/
//
// 它会跑 4 个用例并给出结论：
//   ① 正确签名 → 应通过鉴权（默认目标是被 SSRF 拦下的 127.0.0.1，所以期望 400；
//      给了 --target 就期望 2xx/3xx/404 这类"上游真的回了话"的状态码）
//   ② 不带签名 → 应 401
//   ③ 旧的 ?auth=<sha256(密码)> 永久钥匙 → 应 401（如果这个能过，说明 VPS 上还是老版本，必须升级）
//   ④ 5 分钟前的时间戳 → 应 401
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const endpointArg = args.find((a) => !a.startsWith('--'));
const flag = (name, dflt = '') => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};

const password = flag('password', process.env.PASSWORD || '');
const realTarget = flag('target', '');
const BLOCKED_TARGET = 'http://127.0.0.1:9/blocked-by-ssrf';

if (!endpointArg) {
    console.error('用法: node scripts/check-remote-proxy.mjs <endpoint> --password <密码> [--target <真实URL>]');
    process.exit(2);
}
if (!password) {
    console.error('缺少 --password（或环境变量 PASSWORD）');
    process.exit(2);
}

const base = endpointArg.endsWith('/') ? endpointArg : endpointArg + '/';
const authHash = crypto.createHash('sha256').update(password).digest('hex');

function sigFor(tMs, hash = authHash) {
    const bucket = Math.floor(tMs / 60000);
    return crypto.createHmac('sha256', Buffer.from(hash, 'ascii'))
        .update(`v1|${bucket}`).digest('hex');
}

async function status(query, target) {
    const url = base + encodeURIComponent(target) + query;
    try {
        const res = await fetch(url, { redirect: 'manual' });
        await res.arrayBuffer();
        return res.status;
    } catch (e) {
        return `ERR ${e.message}`;
    }
}

const now = Date.now();
const old = now - 5 * 60 * 1000;
const okTarget = realTarget || BLOCKED_TARGET;
const okExpected = realTarget ? (s) => typeof s === 'number' && s >= 200 && s < 500 && s !== 401 : (s) => s === 400;

const cases = [
    { name: '正确签名', query: `?sig=${sigFor(now)}&t=${now}`, expect: okExpected, hint: '鉴权通过（400 = 目标被 SSRF 规则拦下，正常）' },
    { name: '不带签名', query: '', expect: (s) => s === 401, hint: '应被拒' },
    { name: '旧 ?auth= 永久钥匙', query: `?auth=${authHash}`, expect: (s) => s === 401, hint: '应被拒（能过 = VPS 还在跑老版本）' },
    { name: '5 分钟前的签名', query: `?sig=${sigFor(old)}&t=${old}`, expect: (s) => s === 401, hint: '应被拒（时间窗口）' },
];

console.log(`端点: ${base}`);
console.log(`目标: ${okTarget}`);
console.log('');

let failed = 0;
for (const c of cases) {
    const got = await status(c.query, okTarget);
    const pass = c.expect(got);
    if (!pass) failed += 1;
    console.log(`${pass ? '✅' : '❌'} ${c.name.padEnd(18)} → ${got}   ${pass ? '' : `（${c.hint}）`}`);
}

console.log('');
if (failed === 0) {
    console.log('结论：端点契约正确，APK 里的 sig 能被接受。');
    process.exit(0);
}
console.log(`结论：${failed} 项不符合预期。`);
console.log('排查顺序：① VPS 上 PASSWORD 与 APK 里填的是否同一个 ② 端点是否真的指向 proxy-lite（不是采集源）');
console.log('          ③ 若「旧 auth」也能过 → 升级到最新 proxy-lite（Go 或 .py 都已改成只认 sig）');
process.exit(1);
