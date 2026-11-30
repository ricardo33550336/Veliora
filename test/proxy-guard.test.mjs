import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isValidTargetUrl, readConfig } from '../lib/proxy-core.mjs';

const cfg = readConfig({});                     // 默认配置：不放行私有网段
const cfgAllowPrivate = readConfig({ ALLOW_PRIVATE_TARGETS: 'true', BLOCKED_HOSTS: '' });

const blocked = [
    'http://127.0.0.1/', 'http://127.0.0.1:8080/x',
    'http://[::1]/', 'http://[::]/',
    'http://[::ffff:127.0.0.1]/',          // ← 之前的绕过写法
    'http://[::ffff:7f00:1]/',             // ← 同上，十六进制写法
    'http://[0:0:0:0:0:ffff:127.0.0.1]/',
    'http://[::ffff:169.254.169.254]/',
    'http://169.254.169.254/latest/meta-data/',
    'http://10.0.0.1/', 'http://10.255.255.255/',
    'http://172.16.0.1/', 'http://172.31.255.255/',
    'http://192.168.1.1/',
    'http://100.64.0.1/',
    'http://0.0.0.0/', 'http://0.1.2.3/',
    'http://224.0.0.1/', 'http://255.255.255.255/',
    'http://[fe80::1]/', 'http://[fc00::1]/', 'http://[fd12:3456::1]/',
    'http://localhost/', 'http://foo.localhost/', 'http://nas.local/',
    'http://metadata.internal/',
    'file:///etc/passwd', 'ftp://example.com/', 'gopher://example.com/',
    'javascript:alert(1)',
];

const allowed = [
    'https://movie.douban.com/j/search_suggest?q=x',
    'https://img1.doubanio.com/view/photo/x.jpg',
    'https://example.com/api.php/provide/vod/at/xml/?wd=x',
    'http://172.32.0.1/',        // 172/8 里 172.16/12 之外，不该被误封
    'https://8.8.8.8/',          // 公网 IP 直连是合法的
];

test('SSRF：私有/本机/元数据地址全部拦截（含 IPv4-mapped IPv6）', () => {
    for (const url of blocked) {
        assert.equal(isValidTargetUrl(url, cfg), false, url);
    }
});

test('SSRF：正常公网地址不受影响', () => {
    for (const url of allowed) {
        assert.equal(isValidTargetUrl(url, cfg), true, url);
    }
});

test('ALLOW_PRIVATE_TARGETS 仅用于本机测试（仍挡显式 BLOCKED_HOSTS）', () => {
    assert.equal(isValidTargetUrl('http://127.0.0.1:1234/', readConfig({ ALLOW_PRIVATE_TARGETS: 'true' })), false);
    assert.equal(isValidTargetUrl('http://127.0.0.1:1234/', cfgAllowPrivate), true);
    assert.equal(isValidTargetUrl('http://[::ffff:127.0.0.1]/', cfgAllowPrivate), true);
});

test('ALLOW_HOSTS 白名单：只放行名单内（含子域）', () => {
    const c = readConfig({ ALLOW_HOSTS: 'douban.com,example.org' });
    assert.equal(isValidTargetUrl('https://movie.douban.com/x', c), true);
    assert.equal(isValidTargetUrl('https://img1.doubanio.com/x', c), false);
    assert.equal(isValidTargetUrl('https://a.example.org/x', c), true);
    assert.equal(isValidTargetUrl('https://evil-example.org/x', c), false);
});
