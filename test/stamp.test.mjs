// 缓存戳自动化（scripts/stamp-assets.mjs）的守门测试：
// 哈希要跟内容走、重复执行要幂等、--check 能在过期时报错。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../scripts/stamp-assets.mjs');
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex').slice(0, 8);

function fixture() {
    const root = mkdtempSync(path.join(os.tmpdir(), 'veliora-stamp-'));
    mkdirSync(path.join(root, 'js'), { recursive: true });
    mkdirSync(path.join(root, 'css'), { recursive: true });
    writeFileSync(path.join(root, 'js/app.js'), 'console.log(1);');
    writeFileSync(path.join(root, 'css/app.css'), 'body{}');
    writeFileSync(path.join(root, 'index.html'), `<!doctype html>
<script src="js/app.js?v=old"></script>
<link rel="stylesheet" href="css/app.css">
<img src="image/logo.png">
<script src="https://cdn.example.com/x.js"></script>`);
    return root;
}

const run = (root, ...extra) => execFileSync(process.execPath, [SCRIPT, root, ...extra], { encoding: 'utf8' });
const page = (root) => readFileSync(path.join(root, 'index.html'), 'utf8');

test('按内容哈希写入 ?v=', () => {
    const root = fixture();
    run(root);
    const html = page(root);
    assert.ok(html.includes(`js/app.js?v=${sha1('console.log(1);')}`), html);
    assert.ok(html.includes(`css/app.css?v=${sha1('body{}')}`), html);
});

test('外链与不存在的文件不受影响', () => {
    const root = fixture();
    run(root);
    const html = page(root);
    assert.ok(html.includes('src="https://cdn.example.com/x.js"'));
    assert.ok(html.includes('src="image/logo.png"'));
});

test('幂等：重复执行不再改动', () => {
    const root = fixture();
    run(root);
    const once = page(root);
    const out = run(root);
    assert.equal(page(root), once);
    assert.match(out, /更新 0 个页面/);
});

test('--check：过期时退出码 1，最新时 0', () => {
    const root = fixture();
    assert.throws(() => run(root, '--check'), /status 1|Command failed/);
    run(root);
    assert.match(run(root, '--check'), /最新/);
});

test('内容变化后哈希跟着变', () => {
    const root = fixture();
    run(root);
    writeFileSync(path.join(root, 'js/app.js'), 'console.log(2);');
    assert.throws(() => run(root, '--check'), /status 1|Command failed/);
    run(root);
    assert.ok(page(root).includes(`js/app.js?v=${sha1('console.log(2);')}`));
});
