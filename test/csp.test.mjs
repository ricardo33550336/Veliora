// CSP 第二阶段守门测试：页面里不允许再出现内联脚本 / 内联事件属性，
// 且所有 data-action 都必须能对应到真实函数（否则按钮点了没反应，CSP 又不会报错）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const raw = (f) => readFileSync(path.join(ROOT, f), 'utf8');
// 注释里会写 "<script>window.__ENV__…" 这种说明文字，先去掉注释再断言
const html = (f) => raw(f).replace(/<!--[\s\S]*?-->/g, '');

function jsFiles(dir = 'js') {
    const out = [];
    for (const name of readdirSync(path.join(ROOT, dir))) {
        const rel = `${dir}/${name}`;
        if (statSync(path.join(ROOT, rel)).isDirectory()) out.push(...jsFiles(rel));
        else if (name.endsWith('.js')) out.push(rel);
    }
    return out;
}

const PAGES = ['index.html', 'player.html'];
const ALL_JS = [...jsFiles(), ...jsFiles('libs').filter(() => false)].map((f) => readFileSync(path.join(ROOT, f), 'utf8')).join('\n');

test('页面里没有内联事件属性（on*）', () => {
    for (const page of PAGES) {
        const hits = [...html(page).matchAll(/\son[a-z]+\s*=\s*["']/g)].map((m) => m[0].trim());
        assert.deepEqual(hits, [], `${page} 仍有内联事件: ${hits.join(', ')}`);
    }
});

test('页面里没有内联 <script>（必须带 src）', () => {
    for (const page of PAGES) {
        const inline = [...html(page).matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
            .map((m) => m[1].trim())
            .filter(Boolean);
        assert.deepEqual(inline, [], `${page} 仍有内联脚本块`);
    }
});

test("CSP 是 script-src 'self'，且没有 script 的 unsafe-inline", () => {
    for (const page of PAGES) {
        const csp = html(page).match(/http-equiv="Content-Security-Policy" content="([^"]+)"/);
        assert.ok(csp, `${page} 缺少 CSP meta`);
        const scriptSrc = csp[1].match(/script-src([^;]*)/);
        assert.ok(scriptSrc, `${page} 的 CSP 缺少 script-src`);
        assert.match(scriptSrc[1], /'self'/);
        assert.doesNotMatch(scriptSrc[1], /unsafe-inline/, `${page} 的 script-src 仍在放行内联`);
        assert.doesNotMatch(scriptSrc[1], /unsafe-eval/);
        for (const must of ["object-src 'none'", "base-uri 'none'", "form-action 'none'"]) {
            assert.ok(csp[1].includes(must), `${page} 的 CSP 缺少 ${must}`);
        }
    }
});

test('所有 data-action / data-submit 都能对应到真实函数（防手滑打字）', () => {
    const declared = new Set();
    for (const page of PAGES) {
        for (const m of html(page).matchAll(/data-(?:action|submit)="([A-Za-z0-9_]+)"/g)) declared.add(m[1]);
    }
    for (const src of [ALL_JS]) {
        for (const m of src.matchAll(/data-(?:action|submit)="([A-Za-z0-9_]+)"/g)) declared.add(m[1]);
    }
    assert.ok(declared.size > 0, '没扫到任何 data-action，正则可能失效');

    const missing = [...declared].filter((name) => {
        // 形如 function name( / const name = / name: (el) => ...（handlers.js 的参数适配器）
        const re = new RegExp(`(function\\s+${name}\\s*\\(|(?:const|let|var)\\s+${name}\\s*=|^\\s*${name}\\s*:\\s*[\\w(])`, 'm');
        return !re.test(ALL_JS);
    });
    assert.deepEqual(missing, [], `这些 data-action 找不到对应函数: ${missing.join(', ')}`);
});

test('密码占位符只出现一次（构建脚本靠它做替换）', () => {
    for (const page of PAGES) {
        const hits = [...html(page).matchAll(/\{\{PASSWORD\}\}/g)];
        assert.equal(hits.length, 1, `${page} 的 {{PASSWORD}} 出现 ${hits.length} 次`);
        assert.match(html(page), /<meta name="veliora-password-hash" content="\{\{PASSWORD\}\}">/);
    }
});

test('各部署形态都替换 meta 占位符（不是旧的内联脚本写法）', () => {
    const sites = [
        'server.mjs',
        'middleware.js',
        'functions/_middleware.js',
        'netlify/edge-functions/inject-env.js',
        'scripts/build-apk.sh',
    ];
    for (const f of sites) {
        const src = readFileSync(path.join(ROOT, f), 'utf8');
        assert.ok(src.includes('{{PASSWORD}}'), `${f} 没有替换占位符`);
        assert.ok(!src.includes('window.__ENV__.PASSWORD = "{{PASSWORD}}";'), `${f} 仍在替换旧的内联脚本写法`);
    }
});

test('服务端静态白名单里没有已删除的文件', () => {
    const src = readFileSync(path.join(ROOT, 'server.mjs'), 'utf8');
    for (const gone of ['/service-worker.js', 'js/sha256.js', 'js/watch.js']) {
        assert.ok(!src.includes(`'${gone}'`), `server.mjs 仍在白名单里暴露 ${gone}`);
    }
});
