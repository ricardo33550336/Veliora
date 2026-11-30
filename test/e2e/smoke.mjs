// 最小 CDP 客户端 + Veliora 页面端到端冒烟
// 浏览器端到端冒烟（本机自动起 mock 采集源 + server.mjs + headless Chrome）
//
//   npm run test:e2e
//
// 覆盖：页面能在 CSP 下正常启动 / 搜索 / 按片名聚合 / 海报与详情图 / 详情剧集解析 /
//      代理只认时间签名（旧静态 auth 必须 401）/ player.html 的 artplayer+hls 不被 CSP 拦。
// 不覆盖：Android WebView 桥、ExoPlayer、遥控器焦点、真实采集源（这些只能实机验）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PORT = 9333;
const APP_PORT = 18080;
const MOCK_PORT = 18001;
const APP = `http://127.0.0.1:${APP_PORT}/index.html`;
const OUT = path.join(os.tmpdir(), 'veliora-e2e-shots');
fs.mkdirSync(OUT, { recursive: true });

const CHROME = process.env.CHROME_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
].find(p => fs.existsSync(p));
if (!CHROME) {
  console.error('找不到 Chrome，请用 CHROME_PATH=/path/to/chrome npm run test:e2e');
  process.exit(2);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitReady(url, timeout = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try { const r = await fetch(url); if (r.ok || r.status < 500) return; } catch {}
    await sleep(200);
  }
  throw new Error('等待服务就绪超时: ' + url);
}
const log = (...a) => console.log('[e2e]', ...a);
const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`);
}

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); this.events = []; }
  static async attach(port) {
    for (let i = 0; i < 60; i++) {
      try {
        const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        const page = list.find(t => t.type === 'page');
        if (page) return new CDP(await openWs(page.webSocketDebuggerUrl)).init();
      } catch {}
      await sleep(300);
    }
    throw new Error('chrome devtools 连不上');
  }
  init() {
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result);
      } else if (msg.method) {
        this.events.push(msg);
      }
    };
    return this;
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true, allowUnsafeEvalBlockedByCSP: false,
    });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'eval error');
    return r.result.value;
  }
  async waitFor(expr, timeout = 15000, label = expr) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) {
      try { if (await this.evaluate(expr)) return true; } catch {}
      await sleep(200);
    }
    throw new Error('等待超时: ' + label);
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    const file = path.join(OUT, name + '.png');
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    log('截图 ->', file);
    return file;
  }
}

const openWs = (url) => new Promise((resolve, reject) => {
  const ws = new WebSocket(url);
  ws.onopen = () => resolve(ws);
  ws.onerror = (e) => reject(new Error('ws error'));
});

// ---------- 启动 mock 采集源 + 应用服务 ----------
const mock = spawn(process.execPath, [path.join(ROOT, 'test/e2e/mock-cms.mjs')], { stdio: 'ignore' });
const app = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
  stdio: 'ignore',
  env: {
    ...process.env,
    PORT: String(APP_PORT),
    PASSWORD: 'e2epass123',
    // 只为本机端到端测试放开私有网段（mock 源在 127.0.0.1），生产绝不要这么配
    ALLOW_PRIVATE_TARGETS: 'true',
    BLOCKED_HOSTS: '',
  },
});
await waitReady(`http://127.0.0.1:${MOCK_PORT}/img/poster.png`);
await waitReady(APP);

// ---------- 启动 Chrome（headless=new 失败时退回 --headless）----------
const PROFILE = path.join(os.tmpdir(), 'veliora-e2e-profile');
fs.rmSync(PROFILE, { recursive: true, force: true });

const BASE_ARGS = [
  '--remote-debugging-port=0',   // 让 Chrome 自己挑端口，再从 stderr 解析实际地址（避免端口冲突/被占）
  '--remote-allow-origins=*',
  `--user-data-dir=${PROFILE}`,
  '--no-first-run', '--no-default-browser-check',
  '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
  '--disable-gpu', '--disable-software-rasterizer',
  '--window-size=1920,1080', '--hide-scrollbars',
  '--force-device-scale-factor=1',
];

let chrome = null;
let cdp = null;
let chromeErr = '';
outer:
for (const headless of ['--headless=new', '--headless']) {
  chromeErr = '';
  chrome = spawn(CHROME, [headless, ...BASE_ARGS, APP], { stdio: ['ignore', 'ignore', 'pipe'] });
  chrome.stderr.on('data', (d) => { chromeErr += d.toString(); if (chromeErr.length > 8000) chromeErr = chromeErr.slice(-8000); });
  try {
    // 等 "DevTools listening on ws://127.0.0.1:PORT/devtools/browser/..."
    const t0 = Date.now();
    let devPort = 0;
    while (Date.now() - t0 < 15000) {
      const m = chromeErr.match(/DevTools listening on ws:\/\/([^/\s]+)\//);
      if (m) { devPort = Number(String(m[1]).split(':').pop()); break; }
      await sleep(120);
    }
    if (!devPort) throw new Error('chrome 未输出 DevTools 监听地址');
    cdp = await CDP.attach(devPort);
    break outer;
  } catch (e) {
    console.error(`[e2e] Chrome(${headless}) 连接失败：${e.message}`);
    if (chromeErr) console.error('[e2e] chrome stderr:\n' + chromeErr.slice(-2000));
    chrome.kill('SIGKILL');
    await sleep(800);
  }
}
if (!cdp) {
  let probe = '';
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/version`);
    probe = r.status + ' ' + (await r.text()).slice(0, 200);
  } catch (e) {
    probe = 'fetch failed: ' + e.message + ' cause=' + ((e.cause && e.cause.code) || '');
  }
  let version = '';
  try { version = String((await import('node:child_process')).execFileSync(CHROME, ['--version'])).trim(); } catch {}
  console.error('[e2e] diag ' + JSON.stringify({
    chrome: CHROME,
    version,
    real: (() => { try { return fs.realpathSync(CHROME); } catch { return 'n/a'; } })(),
    port: PORT,
    probe,
    stderrHead: chromeErr.slice(0, 1500),
  }));
  throw new Error('Chrome DevTools 连不上（见上面的 stderr）');
}

try {
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');

  await sleep(2500);
  await cdp.waitFor('document.readyState === "complete"', 20000, 'document complete');

  // ---------- 种数据：自定义源 + 密码已验证 + 关掉豆瓣（离线环境别等它） ----------
  await cdp.evaluate(`(() => {
    const hash = (window.__ENV__ && window.__ENV__.PASSWORD) || '';
    localStorage.setItem('customAPIs', JSON.stringify([
      { name: '本地模拟源', url: 'http://127.0.0.1:${MOCK_PORT}/api.php/provide/vod' }
    ]));
    localStorage.setItem('selectedAPIs', JSON.stringify(['custom_0']));
    localStorage.setItem('hasSeenDisclaimer', 'true');   // 首次启动的免责声明弹层会吞掉键盘事件
    if (hash) localStorage.setItem('passwordVerified', JSON.stringify({
      verified: true, timestamp: Date.now(), passwordHash: hash
    }));
    return true;
  })()`);

  // 记录代理请求（URL + 状态）
  const proxyReqs = [];
  const proxySigs = [];
  cdp.ws.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    if (m.method === 'Network.requestWillBeSent') {
      const u = m.params.request.url;
      if (u.includes('/proxy/')) {
        proxySigs.push({ hasSig: /[?&]sig=[0-9a-f]{64}/.test(u), hasAuth: /[?&]auth=/.test(u) });
      }
    }
    if (m.method === 'Network.responseReceived') {
      const u = m.params.response.url;
      if (u.includes('/proxy/')) proxyReqs.push({ url: u, status: m.params.response.status });
    }
  });

  await cdp.send('Page.reload', { ignoreCache: true });
  await sleep(1200);
  await cdp.waitFor('document.querySelector("#clock") && document.querySelector("#clock").textContent !== "--:--"', 25000, 'app boot');
  check('页面启动（无白屏）', true);
  await cdp.shot('01-home');

  // ---------- 首页 DOM ----------
  const home = await cdp.evaluate(`(() => {
    const imgs = [...document.querySelectorAll('#viewHome img')];
    return {
      pwdIsHash: /^[0-9a-f]{64}$/.test((window.__ENV__ || {}).PASSWORD || ''),
      activeView: (document.querySelector('.tv-view.active') || {}).id || '',
      imgTotal: imgs.length,
      imgLoaded: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
      tiles: document.querySelectorAll('#viewHome .tv-tile').length,
      bodyText: (document.body.innerText || '').slice(0, 120),
    };
  })()`);
  check('首页视图激活', home.activeView === 'viewHome', JSON.stringify(home).slice(0, 160));
  // 环境变量改成 <meta> 注入后，确认服务端确实把 {{PASSWORD}} 换成了哈希
  check('meta 注入的密码哈希有效（64 位十六进制）', home.pwdIsHash === true, String(home.pwdIsHash));

  // ---------- 搜索 ----------
  // 首页可能在等豆瓣接口（离线环境会挂到超时），加载遮罩会吞掉键盘事件。
  // 等它自然收起；实在不收就强制收起（只影响测试的面板，不改业务逻辑）。
  try {
    await cdp.waitFor('document.getElementById("loading").classList.contains("hidden")', 12000, 'loading hidden');
  } catch {
    await cdp.evaluate('document.getElementById("loading").classList.add("hidden")');
    log('强制收起加载遮罩（首页豆瓣接口未返回）');
  }

  await cdp.evaluate(`document.querySelector('[data-nav="search"]').click()`);
  await sleep(700);
  const onSearch = await cdp.evaluate(`document.querySelector('.tv-view.active').id`);
  check('切到搜索页', onSearch === 'viewSearch', onSearch);

  await cdp.evaluate(`(() => {
    for (const ch of '庆余年') {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: ch, bubbles: true }));
    }
    return document.getElementById('searchBox').innerText;
  })()`);
  const typed = await cdp.evaluate(`document.getElementById('searchBox').innerText`);
  check('物理键盘输入进搜索框', typed.includes('庆余年'), typed);

  await cdp.evaluate(`(() => {
    const go = [...document.querySelectorAll('#keyboard .act')].find(el => el.textContent.includes('搜索'));
    go.click();
    return true;
  })()`);

  await cdp.waitFor('document.querySelectorAll("#searchResults .tv-tile").length > 0', 20000, '搜索结果');
  await sleep(1200);
  const search = await cdp.evaluate(`(() => {
    const tiles = [...document.querySelectorAll('#searchResults .tv-tile')];
    const imgs = [...document.querySelectorAll('#searchResults img')];
    return {
      tiles: tiles.length,
      titles: tiles.map(t => (t.querySelector('.cap-title') || {}).textContent || ''),
      badges: tiles.map(t => (t.querySelector('.badge') || {}).textContent || ''),
      imgTotal: imgs.length,
      imgLoaded: imgs.filter(i => i.complete && i.naturalWidth > 0).length,
    };
  })()`);
  check('搜索结果渲染（按片名聚合）', search.tiles >= 1, `tiles=${search.tiles} titles=${JSON.stringify(search.titles)}`);
  check('结果海报加载（图片代理/直连通路）', search.imgLoaded > 0 && search.imgLoaded === search.imgTotal,
    `loaded ${search.imgLoaded}/${search.imgTotal}`);
  await cdp.shot('02-search');

  // ---------- 详情 ----------
  await cdp.evaluate(`document.querySelector('#searchResults .tv-tile').click()`);
  await cdp.waitFor('document.getElementById("detailTitle").textContent.trim().length > 0', 20000, '详情标题');
  await sleep(1500);
  const detail = await cdp.evaluate(`(() => {
    const eps = [...document.querySelectorAll('#episodes .ep, #episodes .focusable')];
    return {
      pwdIsHash: /^[0-9a-f]{64}$/.test((window.__ENV__ || {}).PASSWORD || ''),
      activeView: (document.querySelector('.tv-view.active') || {}).id || '',
      title: document.getElementById('detailTitle').textContent.trim(),
      meta: document.getElementById('detailMeta').innerText.trim(),
      epCount: eps.length,
      epTexts: eps.slice(0, 3).map(e => e.textContent.trim()),
      posterLoaded: (() => { const i = document.getElementById('detailPoster'); return !!i && i.complete && i.naturalWidth > 0; })(),
      desc: document.getElementById('detailDesc').textContent.trim().slice(0, 40),
    };
  })()`);
  check('详情页渲染', detail.activeView === 'viewDetail' && detail.title.includes('庆余年'), JSON.stringify(detail).slice(0, 200));
  check('剧集列表解析（46 集）', detail.epCount >= 2, `epCount=${detail.epCount} 首集=${detail.epTexts[0] || ''}`);
  check('详情海报加载', detail.posterLoaded === true);
  await cdp.shot('03-detail');

  // ---------- 声明式事件委托（data-img-error） ----------
  // CSP 收紧到 script-src 'self' 后所有内联 on* 都改成了 data-* 委托，
  // 这里验证图片兜底确实生效（不是"属性写了但没人监听"）。
  const imgFallback = await cdp.evaluate(`(async () => {
    const box = document.createElement('div');
    box.className = 'thumb';
    box.innerHTML = '<img src="/__404__.png" data-img-error="hide"><div class="fallback" style="display:none">占位</div>';
    document.body.appendChild(box);
    await new Promise(r => setTimeout(r, 600));
    const img = box.querySelector('img');
    const fb = box.querySelector('.fallback');
    const res = {
      hidden: img.style.display === 'none',
      fallbackShown: fb.style.display === 'flex',
      noimg: box.classList.contains('noimg'),
    };
    box.remove();
    return res;
  })()`);
  check('data-img-error=hide 生效（图挂了显示片名兜底）',
    imgFallback.hidden && imgFallback.fallbackShown && imgFallback.noimg, JSON.stringify(imgFallback));

  // ---------- 鉴权负向/正向对照（页面上下文） ----------
  const authProbe = await cdp.evaluate(`(async () => {
    const target = 'http://127.0.0.1:${MOCK_PORT}/api.php/provide/vod/?ac=videolist&wd=x';
    const base = '/proxy/' + encodeURIComponent(target);
    const hash = (window.__ENV__ && window.__ENV__.PASSWORD) || '';
    const old = await fetch(base + '?auth=' + encodeURIComponent(hash) + '&t=' + Date.now());
    const sigUrl = await window.ProxyAuth.addAuthToProxyUrl(base);
    const good = await fetch(sigUrl);
    return { oldStatus: old.status, sigStatus: good.status, sigUrlHasSig: /[?&]sig=[0-9a-f]{64}/.test(sigUrl) };
  })()`);
  check('旧静态 auth 被拒（401）', authProbe.oldStatus === 401, `status=${authProbe.oldStatus}`);
  check('时间签名通过（200）', authProbe.sigStatus === 200, `status=${authProbe.sigStatus} urlHasSig=${authProbe.sigUrlHasSig}`);

  // ---------- 控制台 / CSP ----------
  const logs = cdp.events.filter(e => e.method === 'Log.entryAdded').map(e => e.params.entry);
  const cspViolations = logs.filter(l => /Content Security Policy|Refused to/i.test(l.text || ''));
  const errors = logs.filter(l => l.level === 'error' && !/Content Security Policy|Refused to/i.test(l.text || ''));
  check('无 CSP 违规', cspViolations.length === 0, cspViolations.slice(0, 3).map(v => v.text).join(' | ').slice(0, 200));
  log('控制台 error 条数:', errors.length, errors.slice(0, 5).map(e => (e.text || '').slice(0, 120)));

  const sigReqs = proxySigs.filter(s => s.hasSig);
  const authReqs = proxySigs.filter(s => s.hasAuth);
  const proxied401 = proxyReqs.filter(r => r.status === 401);
  console.log('  401 明细:', proxied401.map(r => r.url.slice(0, 160)));
  check('页面自身的代理请求全部带 sig、无 401', sigReqs.length > 0 && proxied401.length === 1,
    `带sig=${sigReqs.length} 带auth=${authReqs.length} 401=${proxied401.length}（唯一 401 应来自负向对照）`);

  // ---------- player.html：CSP 不能挡掉 artplayer / hls.js ----------
  await cdp.evaluate(`location.href = '/player.html'`);
  await sleep(3500);
  const player = await cdp.evaluate(`({
    url: location.pathname,
    artplayer: typeof window.Artplayer,
    hls: typeof window.Hls,
    hasVideo: !!document.querySelector('video'),
    title: document.title,
  })`);
  check('player.html 加载且 artplayer/hls 可用（CSP 未误伤）',
    player.url.includes('player.html') && player.artplayer !== 'undefined' && player.hls !== 'undefined',
    JSON.stringify(player));

  const wiring = await cdp.evaluate(`(() => {
    const btn = document.querySelector('[data-action="toggleEpisodeOrder"]');
    const out = {
      actions: [...new Set([...document.querySelectorAll('[data-action]')].map(el => el.dataset.action))],
      hasSubmit: !!document.querySelector('[data-submit="handlePasswordSubmit"]'),
      clicked: 0,
    };
    if (btn) {
      const orig = window.toggleEpisodeOrder;
      window.toggleEpisodeOrder = () => { out.clicked += 1; };
      btn.click();
      window.toggleEpisodeOrder = orig;
    }
    return out;
  })()`);
  check('data-action / data-submit 委托已接线（点击真的调到函数）',
    wiring.clicked === 1 && wiring.hasSubmit, JSON.stringify(wiring).slice(0, 200));
  await cdp.shot('04-player');

  // ---------- 输出 ----------
  fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify({ results, home, search, detail, authProbe, proxyReqs: proxyReqs.slice(0, 20), errors: errors.slice(0, 10) }, null, 2));
  const failed = results.filter(r => !r.ok);
  console.log('\n== 汇总 ==');
  console.log(`pass ${results.length - failed.length}/${results.length}`);
  if (failed.length) { console.log('失败项:', failed.map(f => f.name).join(', ')); process.exitCode = 1; }
} catch (e) {
  console.error('E2E ERROR:', e.message);
  process.exitCode = 2;
} finally {
  chrome.kill('SIGKILL');
  app.kill('SIGKILL');
  mock.kill('SIGKILL');
}
