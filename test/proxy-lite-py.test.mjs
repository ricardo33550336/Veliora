// proxy-lite.py 的鉴权契约测试（跨实现一致性）
//
// 为什么要有：仓库里有两份转发端点实现（Go / Python）。上一轮把 P0 从 Node 侧修掉了，
// 但 Python 那份还留着 ?auth=<sha256(密码)> 这个**永久钥匙**，而当前客户端只发 sig——
// 结果就是「用 .py 部署的 VPS 全部 401」。两份实现必须接受同一套签名，
// 这里用真实进程跑完整矩阵（不联网：目标用被 SSRF 规则拦下的 127.0.0.1，靠 400/401 区分）。
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import net from 'node:net';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// proxy-lite.py 是「部署到 VPS 的脚本」，按项目约定不进仓库（见 .gitignore 与
// docs/proxy-contract.md）。所以 CI 里没有这个文件，跳过；本地有就跑。
const PY = path.join(ROOT, 'scripts/proxy-lite.py');
const skip = fs.existsSync(PY) ? false : 'scripts/proxy-lite.py 不随仓库分发（仅本地验证）';
const PASSWORD = 'test-password-1234';
const AUTH_HASH = crypto.createHash('sha256').update(PASSWORD).digest('hex');

function freePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

function sigFor(tMs, passwordHash = AUTH_HASH) {
    const bucket = Math.floor(tMs / 60000);
    return crypto.createHmac('sha256', Buffer.from(passwordHash, 'ascii'))
        .update(`v1|${bucket}`).digest('hex');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let port;
let proc;
let base;

before(async () => {
    // 文件不在仓库里（CI）就别起进程：Node 20 会把 before 的异常算成失败退出码 1，
    // 即便所有用例都已 SKIP。
    if (skip) return;
    port = await freePort();
    proc = spawn('python3', [PY], {
        env: { ...process.env, PORT: String(port), PASSWORD, DEBUG: 'false' },
        stdio: ['ignore', 'pipe', 'pipe'],
    });
    let err = '';
    proc.stderr.on('data', (d) => { err += d.toString(); });
    base = `http://127.0.0.1:${port}`;

    for (let i = 0; i < 100; i++) {
        try {
            await fetch(`${base}/proxy/${encodeURIComponent('http://example.com/')}`);
            return;
        } catch {
            await sleep(100);
        }
    }
    throw new Error(`proxy-lite.py 没起来: ${err}`);
});

after(() => { if (proc) proc.kill('SIGKILL'); });

// 目标故意用被拦的地址：401 = 鉴权没过，400 = 鉴权过了但目标被拒
async function statusFor(query, target = 'http://127.0.0.1:9/x') {
    const res = await fetch(`${base}/proxy/${encodeURIComponent(target)}${query}`);
    return res.status;
}

test('正确签名 → 通过鉴权（400 是 SSRF 拦截，不是 401）', { skip }, async () => {
    const t = Date.now();
    assert.equal(await statusFor(`?sig=${sigFor(t)}&t=${t}`), 400);
});

test('无签名 → 401', { skip }, async () => {
    assert.equal(await statusFor(''), 401);
});

test('旧的 ?auth=<sha256(密码)> 永久钥匙 → 401（已彻底废弃）', { skip }, async () => {
    assert.equal(await statusFor(`?auth=${AUTH_HASH}`), 401);
});

test('密码不对 → 401', { skip }, async () => {
    const t = Date.now();
    const wrong = crypto.createHash('sha256').update('other-password').digest('hex');
    assert.equal(await statusFor(`?sig=${sigFor(t, wrong)}&t=${t}`), 401);
});

test('时间戳过期（5 分钟前）→ 401', { skip }, async () => {
    const t = Date.now() - 5 * 60 * 1000;
    assert.equal(await statusFor(`?sig=${sigFor(t)}&t=${t}`), 401);
});

test('缺少 t → 401', { skip }, async () => {
    assert.equal(await statusFor(`?sig=${sigFor(Date.now())}`), 401);
});

test('秒级时间戳也接受（机顶盒时钟精度差异）', { skip }, async () => {
    const tSec = Math.floor(Date.now() / 1000);
    assert.equal(await statusFor(`?sig=${sigFor(tSec * 1000)}&t=${tSec}`), 400);
});

test('SSRF：内网/元数据地址即使签名正确也 400', { skip }, async () => {
    const t = Date.now();
    const q = `?sig=${sigFor(t)}&t=${t}`;
    for (const target of [
        'http://127.0.0.1:9/',
        'http://169.254.169.254/latest/meta-data/',
        'http://192.168.1.1/',
        'http://[::ffff:127.0.0.1]:9/',
        'http://localhost:9/',
    ]) {
        assert.equal(await statusFor(q, target), 400, target);
    }
});

test('非 http(s) 协议 → 400', { skip }, async () => {
    const t = Date.now();
    assert.equal(await statusFor(`?sig=${sigFor(t)}&t=${t}`, 'file:///etc/passwd'), 400);
});
