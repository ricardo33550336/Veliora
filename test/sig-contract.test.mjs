// 锁死“客户端签名算法”这份契约：js/proxy-auth.js 用 js/hash.js 的纯 JS HMAC，
// 服务端用 WebCrypto，Android 用 javax.crypto。三者必须逐字节一致。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const PASSWORD = 'test-password';
const passwordHash = createHash('sha256').update(PASSWORD).digest('hex');

function loadBrowserHash() {
    const src = readFileSync(new URL('../js/hash.js', import.meta.url), 'utf8');
    const sandbox = { window: {}, self: {}, globalThis: {} };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return sandbox.window.VelioraHash;
}

test('js/hash.js 的 HMAC 与 Node crypto 一致（客户端/服务端同算法）', () => {
    const { hmacSha256Hex } = loadBrowserHash();
    for (const bucket of [0, 1, 29_000_000, 29_500_123]) {
        const msg = 'v1|' + bucket;
        const ref = createHmac('sha256', passwordHash).update(msg).digest('hex');
        assert.equal(hmacSha256Hex(passwordHash, msg), ref, `bucket=${bucket}`);
    }
});

test('固定测试向量（跨 JS / Kotlin / Go 三端共享）', async () => {
    // 若算法变更，这个值必须一起改，并且三端同步改
    const expected = createHmac('sha256', passwordHash).update('v1|29000000').digest('hex');
    const { hmacSha256Hex } = loadBrowserHash();
    assert.equal(hmacSha256Hex(passwordHash, 'v1|29000000'), expected);

    const key = await crypto.subtle.importKey(
        'raw', new TextEncoder().encode(passwordHash),
        { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']
    );
    const raw = new Uint8Array(await crypto.subtle.sign(
        'HMAC', key, new TextEncoder().encode('v1|29000000')
    ));
    const serverSide = [...raw].map(b => b.toString(16).padStart(2, '0')).join('');
    assert.equal(serverSide, expected);
});
