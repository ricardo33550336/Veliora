// 锁住转义工具的两个上下文：HTML 用 esc（& → &amp;），CSS url() 用 cssUrl（& 必须原样）。
// 这条就是"URL 里出现 &amp; 导致 401"那个回归的守门测试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load() {
    const src = readFileSync(new URL('../js/lib/escape.js', import.meta.url), 'utf8');
    const sandbox = { window: {}, module: { exports: {} } };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return sandbox.window.VelioraEscape;
}

const { esc, cssUrl } = load();

test('esc：5 个字符全部转义（HTML 上下文）', () => {
    assert.equal(esc(`<img src=x onerror="alert('1')">`),
        '&lt;img src=x onerror=&quot;alert(&#39;1&#39;)&quot;&gt;');
    assert.equal(esc('a & b'), 'a &amp; b');
});

test('cssUrl：& 必须原样保留（属性/样式上下文，不是 HTML）', () => {
    const url = 'http://h/proxy/x?sig=abc&t=123';
    assert.equal(cssUrl(url), url);
    assert.ok(!cssUrl(url).includes('&amp;'), '不允许把 & 变成 &amp;');
});

test('cssUrl：只转义双引号与反斜杠（防止 CSS url() 被截断）', () => {
    assert.equal(cssUrl('a"b'), 'a\\"b');
    assert.equal(cssUrl('a\\b'), 'a\\\\b');
});

test('两者不可互换：把 esc 用在 url() 上会产生 &amp;（回归用例）', () => {
    const url = 'x?sig=1&t=2';
    assert.notEqual(esc(url), url);
    assert.equal(cssUrl(url), url);
});
