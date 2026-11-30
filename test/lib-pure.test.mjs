// 从 tv-remote.js 抽出来的纯函数（FIX-PLAN §8.1）：清晰度启发式 / 去重排序 / 健康分。
// 这些逻辑以前埋在 4000 行的 UI 文件里，只能靠点电视验证；现在可以直接断言。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function load(relPath) {
    const src = readFileSync(new URL(`../${relPath}`, import.meta.url), 'utf8');
    const sandbox = { window: {}, module: { exports: {} } };
    vm.createContext(sandbox);
    vm.runInContext(src, sandbox);
    return sandbox.window;
}

const quality = load('js/lib/quality.js').VelioraQuality;
const dedupe = load('js/lib/dedupe.js').VelioraDedupe;
const health = load('js/lib/health.js').VelioraHealth;

test('extractQuality：常见备注写法都能认出来', () => {
    assert.equal(quality.extractQuality('更新至12集 4K'), '4K');
    assert.equal(quality.extractQuality('全高清'), '1080P');
    assert.equal(quality.extractQuality('蓝光原盘'), '1080P');
    assert.equal(quality.extractQuality('HD'), '720P');
    assert.equal(quality.extractQuality('标清'), '480P');
    assert.equal(quality.extractQuality('更新至12集'), '', '猜不出就返回空，不能瞎标');
    assert.equal(quality.extractQuality(null), '');
    assert.equal(quality.extractQuality(''), '');
});

test('bestQualityOf：取多个源里的最高清晰度', () => {
    assert.equal(quality.bestQualityOf([{ vod_remarks: '标清' }, { vod_remarks: '1080P' }]), '1080P');
    assert.equal(quality.bestQualityOf([{ vod_remarks: '4K' }, { vod_remarks: '1080P' }]), '4K');
    assert.equal(quality.bestQualityOf([]), '');
    assert.equal(quality.bestQualityOf(null), '');
});

test('mergeResults：同源同 id 去重', () => {
    const a = { source_code: 's1', vod_id: '1', vod_name: '庆余年' };
    const b = { source_code: 's1', vod_id: '1', vod_name: '庆余年' };
    const c = { source_code: 's2', vod_id: '1', vod_name: '庆余年' };
    assert.equal(dedupe.mergeResults([[a, b], [c]], '庆余年').length, 2, '不同源算不同条目');
});

test('mergeResults：正主排在沾边结果前面', () => {
    const exact = { source_code: 's1', vod_id: '1', vod_name: '庆余年' };
    const prefix = { source_code: 's1', vod_id: '2', vod_name: '庆余年 第二季' };
    const other = { source_code: 's1', vod_id: '3', vod_name: '别的剧' };
    const out = dedupe.mergeResults([[other], [prefix], [exact]], '庆余年');
    assert.deepEqual(Array.from(out, i => i.vod_name), ['庆余年', '庆余年 第二季', '别的剧']);
});

test('mergeResults：没有关键词时按片名字典序，不崩', () => {
    const out = dedupe.mergeResults([[{ source_code: 's', vod_id: '2', vod_name: 'B' }, { source_code: 's', vod_id: '1', vod_name: 'A' }]], '');
    assert.deepEqual(Array.from(out, i => i.vod_name), ['A', 'B']);
});

test('health.score：未体检/过期返回 null，失败返回 Infinity', () => {
    const now = 1_000_000_000;
    assert.equal(health.score(undefined, now, 1000), null);
    assert.equal(health.score({ ok: true, ms: 300, ts: now - 5000 }, now, 1000), null, '过期当没数据');
    assert.equal(health.score({ ok: true, ms: 300, ts: now }, now, 1000), 300);
    assert.equal(health.score({ ok: false, ts: now }, now, 1000), Infinity);
});

test('health.badge：快/慢/失败/过期', () => {
    const now = 1_000_000_000;
    assert.equal(health.badge({ ok: true, ms: 800, ts: now }, now), ' 快');
    assert.equal(health.badge({ ok: true, ms: 2000, ts: now }, now), ' 2.0s');
    assert.equal(health.badge({ ok: true, ms: 9000, ts: now }, now), ' 慢');
    assert.equal(health.badge({ ok: false, ts: now }, now), ' ✘');
    assert.equal(health.badge({ ok: true, ms: 100, ts: now - health.STALE_MS - 1 }, now), '');
});
