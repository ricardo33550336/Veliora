#!/usr/bin/env node
// 按内容哈希重写 HTML 里的 ?v=xxx（缓存戳自动化）
//
// 为什么需要：手写 ?v=72 这种戳迟早会忘。忘了的后果不是"样式旧一下"，而是
// 浏览器/WebView 拿着旧 JS 配新 HTML —— 之前就有过一次「新的 data-action 配旧
// 的 tv-remote.js」，点按钮毫无反应，而且没有任何报错。
//
// 用法：
//   node scripts/stamp-assets.mjs              # 就地刷新仓库里的 HTML
//   node scripts/stamp-assets.mjs <dir>        # 指定根目录（给测试用）
//   node scripts/stamp-assets.mjs --check      # 只检查，不一致就退出码 1（CI 用）
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const checkOnly = args.includes('--check');
const ROOT = path.resolve(args.find((a) => !a.startsWith('--')) || path.join(HERE, '..'));

// 只处理真正要发布的页面（CODE-REVIEW-ELI5.html 之类的一次性报告不参与）
const PAGES = ['index.html', 'player.html'];
// 只碰同源静态资源，外链（https://…）与 data: 一律不动
const ASSET_RE = /(\b(?:src|href)=")((?:js|css|libs|image)\/[^"?#]+)(?:\?v=[^"&]*)?(")/g;

function hashOf(relPath) {
    const abs = path.join(ROOT, relPath);
    if (!fs.existsSync(abs)) return null;
    return crypto.createHash('sha1').update(fs.readFileSync(abs)).digest('hex').slice(0, 8);
}

let changedFiles = 0;
let changedUrls = 0;
const missing = new Set();

for (const page of PAGES) {
    const abs = path.join(ROOT, page);
    if (!fs.existsSync(abs)) continue;

    const before = fs.readFileSync(abs, 'utf8');
    const after = before.replace(ASSET_RE, (m, prefix, relPath, suffix) => {
        const hash = hashOf(relPath);
        if (!hash) {
            missing.add(relPath);
            return m;
        }
        const stamped = `${prefix}${relPath}?v=${hash}${suffix}`;
        if (stamped !== m) changedUrls += 1;
        return stamped;
    });

    if (after !== before) {
        changedFiles += 1;
        if (!checkOnly) fs.writeFileSync(abs, after);
    }
}

for (const relPath of missing) {
    console.warn(`[stamp] 跳过（文件不存在）: ${relPath}`);
}

if (checkOnly) {
    if (changedFiles > 0) {
        console.error(`[stamp] ${changedFiles} 个页面的缓存戳已过期，请执行: npm run stamp`);
        process.exit(1);
    }
    console.log('[stamp] 缓存戳都是最新的');
} else {
    console.log(`[stamp] 更新 ${changedFiles} 个页面 / ${changedUrls} 处缓存戳（root=${ROOT}）`);
}
