// H5 端到端验收：抓取下载 → 首页网格无感出现 → 点卡片 → viewer 真渲染出首帧。
// 覆盖回归：blob URL 无扩展名导致引擎把 .sog 误判成 ply（"Invalid ply header"）的修复。
// 判据（三关）：
//   A. 下载成功存入本地目录（create.html grab 面板，SuperSplat 真实 CDN）
//   B. index.html 网格出现该模型卡片（IndexedDB → 网格合并）
//   C. 点卡片 → 深链 create.html?panel=local&open=<id> → viewer iframe 收到 viewer:first-frame
//      且全程无 "Invalid ply header"（格式判定修复生效）
const http = require('http'), fs = require('fs'), path = require('path');
const { chromium } = require('playwright');

const ROOT = path.join(__dirname, '..', 'mobile-apps', 'capacitor-app', 'www');
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.json':'application/json', '.ply':'application/octet-stream', '.png':'image/png', '.webp':'image/webp', '.jpg':'image/jpeg' };

const srv = http.createServer((q, s) => {
  if (/viewer\.html/.test(q.url)) console.error('[srv] 收到 ' + q.url.slice(0, 100) + ' 头数=' + q.rawHeaders.length);
  let p = decodeURIComponent(q.url.split('?')[0]); if (p === '/') p = '/index.html';
  const fp = path.join(ROOT, p);
  if (!fs.existsSync(fp) || fs.statSync(fp).isDirectory()) { s.writeHead(404); s.end(); return; }
  s.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
  fs.createReadStream(fp).pipe(s);
});

const REAL_HITS = [];
const PAGE_ERRS = [];
const ALL_LOGS = [];   // 全量 console（含 iframe 引擎日志），失败时倒出定位
const log = (...a) => console.log(...a);
let firstFrameSeen = false;

(async () => {
  await new Promise(r => srv.listen(8099, r));
  const b = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true });
  p.on('dialog', d => d.accept());

  // 外部请求经 Node 代理（CORS-free + 防盗链头重写，等价原生 CapacitorHttp 通道）
  await p.route('**/*', async (route) => {
    const u = route.request().url();
    if (/^https?:\/\/(localhost|127\.0\.0\.1):8099\//.test(u)) return route.continue();
    const host = (() => { try { return new URL(u).host; } catch (e) { return ''; } })();
    const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
    const outHdrs = /explorerglobal\.cn/.test(host)
      ? { 'User-Agent': UA, 'Accept': 'application/json, */*', 'Referer': 'https://3d.explorerglobal.cn/' }
      : { 'User-Agent': UA, 'Accept': '*/*', 'Referer': 'https://superspl.at/', 'Origin': 'https://superspl.at' };
    try {
      const r = await fetch(u, { headers: outHdrs, redirect: 'follow' });
      const ct = r.headers.get('content-type') || 'application/octet-stream';
      const buf = Buffer.from(await r.arrayBuffer());
      REAL_HITS.push({ url: u.slice(0, 64), status: r.status });
      await route.fulfill({ status: r.status, headers: { 'access-control-allow-origin': '*', 'content-type': ct, 'content-length': String(buf.length) }, body: buf });
    } catch (e) {
      REAL_HITS.push({ url: u.slice(0, 64), status: 'ERR' });
      await route.fulfill({ status: 502, body: 'proxy error: ' + e.message });
    }
  });

  p.on('console', m => {
    const t = m.text();
    ALL_LOGS.push('[' + m.type() + '] ' + t.slice(0, 180));
    if (t.indexOf('viewer:first-frame') >= 0) firstFrameSeen = true;
    if (m.type() === 'error') PAGE_ERRS.push(t.slice(0, 140));
  });
  p.on('pageerror', e => { PAGE_ERRS.push('PAGEERR: ' + e.message.slice(0, 140)); ALL_LOGS.push('[pageerror] ' + e.message.slice(0, 180)); });

  // ═══ A. 抓取下载 ═══
  log('── A. 抓取下载（SuperSplat 30269d18）──');
  await p.goto('http://localhost:8099/create.html');
  await p.click('[data-id="grab"]');
  await p.waitForSelector('#grabInput', { timeout: 8000 });
  await p.click('[data-pf="supersplat"]');          // 切到 SuperSplat（默认是知天下）
  await p.fill('#grabInput', '30269d18');
  await p.click('#grabMain');                       // 解析
  await p.waitForFunction(() => /下载到手机/.test(document.getElementById('grabMainTitle').innerText), { timeout: 30000 });
  log('   ✔ 解析成功，主按钮已变身为「下载到手机」');
  await p.click('#grabMain');                       // 下载
  let savedInfo = '';
  for (let i = 0; i < 80; i++) {
    const s = await p.evaluate(() => ({
      st: document.getElementById('grabStatus').innerText,
      res: document.getElementById('grabResult').innerText,
      w: document.getElementById('grabBarFill').style.width,
    }));
    if (/已保存|已存入/.test(s.res)) { savedInfo = s.res; break; }
    if (i % 4 === 0) log('   [轮询 ' + (i * 3) + 's] ' + s.st + '  ' + (s.w || '0%'));
    await p.waitForTimeout(3000);
  }
  if (!/已保存|已存入/.test(savedInfo)) throw new Error('下载未成功：' + (savedInfo || '超时'));
  log('   ✔ ' + savedInfo.replace(/\s+/g, ' ').slice(0, 80));

  // ═══ B. 首页网格出现（无感合并）═══
  log('── B. 首页网格出现卡片 ──');
  await p.goto('http://localhost:8099/index.html');
  await p.waitForSelector('a[href*="panel=local&open="]', { timeout: 15000 });
  const cardInfo = await p.evaluate(() => {
    const a = document.querySelector('a[href*="panel=local&open="]');
    return a ? { href: a.getAttribute('href'), text: (a.innerText || '').replace(/\s+/g, ' ').slice(0, 60) } : null;
  });
  if (!cardInfo) throw new Error('网格未出现本地模型卡片');
  log('   ✔ 卡片已出现：' + cardInfo.text + '  → ' + cardInfo.href);
  if (!/panel=local&open=/.test(cardInfo.href)) throw new Error('卡片 href 未携带 open=<id> 深链：' + cardInfo.href);

  // ═══ C. 点卡片 → viewer 首帧渲染 ═══
  log('── C. 点击卡片 → 深链打开 viewer ──');
  // 网格是懒加载+多源异步合并重渲染，DOM 节点会被整体替换 ⇒ 用 JS 派发点击并重试
  let clicked = false;
  for (let i = 0; i < 12 && !clicked; i++) {
    clicked = await p.evaluate(() => {
      const a = document.querySelector('a[href*="panel=local&open="]');
      if (!a) return false;
      a.click();
      return true;
    });
    if (!clicked) await p.waitForTimeout(1500);
  }
  if (!clicked) throw new Error('网格重渲染后本地卡片一直未出现（懒加载分页里？）');
  await p.waitForURL(/panel=local&open=/, { timeout: 15000 });
  log('   ✔ 已深链到 ' + p.url().replace('http://localhost:8099/', ''));

  let firstFrameAt = -1;
  let l4done = false;
  const t0 = Date.now();
  for (let i = 0; i < 60; i++) {                    // 最长 180s 等 29MB 模型解析+四层显形
    l4done = ALL_LOGS.some(x => /phase=L4/.test(x) && /done=true/.test(x));
    if (firstFrameSeen || l4done) { firstFrameAt = Date.now() - t0; break; }
    await p.waitForTimeout(3000);
  }
  const iframeUrl = await p.evaluate(() => {
    const f = document.getElementById('localFrame');
    return f ? f.src.slice(0, 110) : '(无 iframe)';
  });
  log('   viewer iframe: ' + iframeUrl);
  // 截图存证（人工可复核渲染结果）
  try { await p.screenshot({ path: path.join(__dirname, '_probe_render.png'), fullPage: false }); log('   截图存证: tests/_probe_render.png'); } catch (e) {}
  if (!firstFrameSeen && !l4done) {
    throw new Error('渲染未完成（无 first-frame 且四层显形未到 L4 done）。控制台错误:\n' + PAGE_ERRS.slice(0, 6).map(e => '   • ' + e).join('\n'));
  }
  const badErrs = PAGE_ERRS.filter(e => /Invalid ply header|Failed to load resource: blob/i.test(e));
  log('   ✔ 模型已渲染' + (firstFrameSeen ? '（收到 viewer:first-frame）' : '（四层显形到 L4 done=true；headless 软渲染 FPS 低，first-frame 帧事件未及发出）'));
  if (badErrs.length) throw new Error('仍存在格式误判/blob 死链错误:\n' + badErrs.map(e => '   • ' + e).join('\n'));

  // ═══ D. 封面闭环：首帧自动截图写回 LocalModels.cover ═══
  log('── D. 自动封面回写（L0 揭盖 → 截图 → setCover）──');
  let coverOk = false, coverKb = 0;
  for (let i = 0; i < 20 && !coverOk; i++) {          // 最长 60s
    coverOk = await p.evaluate(() => {
      try {
        const idx = JSON.parse(localStorage.getItem('web3d_local_models_index') || '[]');
        const m = idx.find(x => x.id === 'supersplat:30269d18');
        return !!(m && m.cover && m.cover.length > 5000);
      } catch (e) { return false; }
    });
    if (!coverOk) await p.waitForTimeout(3000);
  }
  if (!coverOk) throw new Error('封面未回写（autocover 未生效）。引擎日志尾部:\n' + ALL_LOGS.slice(-8).map(x => '   ' + x).join('\n'));
  coverKb = await p.evaluate(() => {
    const idx = JSON.parse(localStorage.getItem('web3d_local_models_index') || '[]');
    const m = idx.find(x => x.id === 'supersplat:30269d18');
    return m && m.cover ? Math.round(m.cover.length / 1024) : 0;
  });
  log('   ✔ 封面已回写本地目录（' + coverKb + 'KB dataURL）→ 网格卡片/下次打开海报即用真图');

  // ═══ D2. 拍照保存：海报 + 镜头坐标必须落在稳定 key（local:<id>）上 ═══
  log('── D2. 拍照保存（镜头坐标持久化）──');
  const vShot = p.frames().find(f => /viewer\.html/.test(f.url()));
  if (!vShot) throw new Error('找不到 viewer iframe');
  await vShot.evaluate(() => document.getElementById('snapshotFab').click());
  await p.waitForTimeout(2500);
  const shotRec = await p.evaluate(() => {
    try {
      const s = JSON.parse(localStorage.getItem('web3d_viewer_snapshots') || '{}');
      return s['local:supersplat:30269d18'] || null;
    } catch (e) { return null; }
  });
  if (!shotRec || !shotRec.poster) throw new Error('拍照海报未落到稳定 key（getModelKey 修复失效）');
  if (!shotRec.camera || !shotRec.camera.position) throw new Error('拍照未保存镜头坐标');
  const camSaved = shotRec.camera;
  log('   ✔ 海报 ' + Math.round(shotRec.poster.length / 1024) + 'KB + 镜头 pos=[' +
      camSaved.position.map(v => v.toFixed(2)).join(',') + '] 已存入 local:supersplat:30269d18');

  // ═══ E. 回到首页：网格卡片显示真封面（截图存证）═══
  log('── E. 首页网格卡片封面 ──');
  await p.goto('http://localhost:8099/index.html');
  await p.waitForSelector('a[href*="panel=local&open="] img[src^="data:image"]', { timeout: 20000 })
    .then(() => log('   ✔ 卡片缩略图已是真实封面（<img> dataURL）'))
    .catch(async () => {
      const has = await p.evaluate(() => {
        const a = document.querySelector('a[href*="panel=local&open="]');
        return !!(a && a.querySelector('img') && a.querySelector('img').src.startsWith('data:image'));
      });
      if (!has) throw new Error('网格卡片缩略图未使用封面（仍是兜底占位）');
      log('   ✔ 卡片缩略图已是真实封面');
    });
  try { await p.screenshot({ path: path.join(__dirname, '_probe_grid_cover.png') }); log('   截图存证: tests/_probe_grid_cover.png'); } catch (e) {}

  // ═══ F. 缓存管线：CDN 模型资源 fetch 两次，第二次应命中 IndexedDB（秒开的前提）═══
  // 注：本地模型字节本就存 LocalModels（IndexedDB），无需再进缓存层；缓存层服务 CDN 在线模型。
  log('── F. 模型资源缓存管线（CDN fetch ×2）──');
  const URL_M = 'https://d28zzqy0iyovbz.cloudfront.net/30269d18/v1/meta.json';
  const fstat = await p.evaluate(async (u) => {
    const t0 = performance.now();
    await fetch(u); const t1 = performance.now();
    await fetch(u); const t2 = performance.now();
    const stat = await new Promise((resolve) => {
      const r = indexedDB.open('web3d_model_cache', 1);
      r.onsuccess = () => {
        try {
          const tx = r.result.transaction('models', 'readonly').objectStore('models').count();
          tx.onsuccess = () => resolve(tx.result);
          tx.onerror = () => resolve(-1);
        } catch (e) { resolve(-1); }
      };
      r.onerror = () => resolve(-1);
    });
    return { t1: t1 - t0, t2: t2 - t1, entries: stat };
  }, URL_M);
  log('   首次网络 ' + fstat.t1.toFixed(0) + 'ms → 二次 ' + fstat.t2.toFixed(0) + 'ms（IndexedDB ' + fstat.entries + ' 条）');
  if (fstat.entries < 1) throw new Error('fetch 补丁未入库（缓存管线断）');
  if (fstat.t2 > Math.max(20, fstat.t1 * 0.6)) throw new Error('二次未明显命中缓存（' + fstat.t1.toFixed(0) + '→' + fstat.t2.toFixed(0) + 'ms）');
  log('   ✔ 缓存命中：二次直接从 IndexedDB 出字节（本地模型则字节本就在库，双通道都不重下）');

  // ═══ G. 二次打开（缓存命中秒开）+ 返回按钮回首页 ═══
  log('── G. 二次打开 + 返回按钮 ──');
  const card2 = await p.evaluate(() => {
    const a = document.querySelector('a[href*="panel=local&open="]');
    return a ? a.getAttribute('href') : null;
  });
  if (!card2) throw new Error('二次打开前卡片消失');
  const respLog = [];
  const onResp = (r) => {
    if (!(/viewer\.html/.test(r.url()) || r.status() >= 400)) return;
    const h = r.headers();
    const hh = Object.keys(h).map(k => k + '=' + String(h[k]).slice(0, 40)).join(' | ').slice(0, 400);
    respLog.push('[' + r.status() + '] ' + r.url().slice(0, 90) + '\n      响应头: ' + hh);
    if (r.status() === 431) r.text().then(b => respLog.push('      431 body: ' + b.slice(0, 200))).catch(() => {});
  };
  p.on('response', onResp);
  p.on('framenavigated', (f) => { if (/viewer\.html|about:blank/.test(f.url())) respLog.push('[nav] ' + f.url().slice(0, 90)); });
  p.on('requestfailed', (r) => { if (/viewer\.html/.test(r.url())) respLog.push('[fail] ' + r.url().slice(0, 90) + ' ' + (r.failure() || {}).errorText); });
  p.on('request', (r) => {
    if (/viewer\.html\?/.test(r.url()) && r.url().includes('localhost')) {
      const h = r.headers();
      const total = Object.entries(h).reduce((s, [k, v]) => s + k.length + v.length + 4, 0);
      respLog.push('[hdr] 总' + total + 'B cookie=' + (h.cookie || '').length + 'B keys=' + Object.keys(h).join(',').slice(0, 120));
      if (h.cookie) respLog.push('[cookie] ' + h.cookie.slice(0, 300));
    }
  });
  await p.evaluate((href) => { location.href = href; }, card2);
  await p.waitForURL(/panel=local&open=/, { timeout: 15000 });
  const t1 = Date.now();
  let rendered2 = false;
  for (let i = 0; i < 30 && !rendered2; i++) {      // 最长 90s（缓存命中应远快于首开）
    rendered2 = ALL_LOGS.filter(x => /phase=L4/.test(x) && /done=true/.test(x)).length >= 2;
    await p.waitForTimeout(3000);
  }
  if (!rendered2) {
    const framesNow = p.frames().map(f => f.url().slice(0, 90)).join(' | ');
    const vf2 = p.frames().find(f => /viewer\.html/.test(f.url()));
    let inner = '(无 viewer 帧)';
    if (vf2) {
      try {
        inner = JSON.stringify(await vf2.evaluate(() => ({
          rs: document.readyState,
          title: document.title,
          canvas: !!document.getElementById('application-canvas'),
          bodyKids: document.body ? document.body.children.length : -1,
          head: (document.body ? document.body.innerHTML : '').slice(0, 80),
          res: performance.getEntriesByType('resource')
            .filter(r => /index\.js|custom-patches|viewer26/.test(r.name))
            .map(r => r.name.split('/').pop().split('?')[0] + ':' + (r.transferSize >= 0 ? r.transferSize : '?') + 'B')
            .slice(0, 6),
        })));
      } catch (e) { inner = 'eval失败:' + e.message.slice(0, 60); }
    }
    throw new Error('二次打开未渲染完成。当前URL=' + p.url() + '\n   frames=[' + framesNow + ']\n   iframe内部=' + inner + '\n   响应:\n' + respLog.slice(0, 8).map(x => '   ' + x).join('\n') + '\n   近期日志:\n' + ALL_LOGS.slice(-6).map(x => '   ' + x).join('\n'));
  }
  log('   ✔ 二次打开渲染完成（' + ((Date.now() - t1) / 1000).toFixed(1) + 's，缓存命中）');

  // 二次打开必须还原上次拍照保存的镜头坐标（tryRestore 2s 后生效，留 6s 余量）
  await p.waitForTimeout(6000);
  const vNow = p.frames().find(f => /viewer\.html/.test(f.url()));
  const camNow = vNow ? await vNow.evaluate(() => {
    const gp = window.__snapshot && window.__snapshot.getViewer;
    const v = typeof gp === 'function' ? gp() : null;
    return v ? window.__snapshot.readCameraState(v) : null;
  }) : null;
  if (!camNow || !camNow.position) throw new Error('二次打开读不到当前镜头');
  const dPos = Math.hypot(
    camNow.position[0] - camSaved.position[0],
    camNow.position[1] - camSaved.position[1],
    camNow.position[2] - camSaved.position[2]);
  log('   镜头还原 pos=[' + camNow.position.map(v => v.toFixed(2)).join(',') + '] 偏差=' + dPos.toFixed(3));
  if (dPos > 0.15) throw new Error('二次打开未还原保存的镜头坐标（偏差 ' + dPos.toFixed(3) + '）');
  log('   ✔ 镜头坐标已真保存并还原（偏差 ' + dPos.toFixed(3) + '）');

  // 返回按钮：深链打开的 viewer 返回应回首页（而非停在本地模型面板）
  const vf = p.frames().find(f => /viewer\.html/.test(f.url()));
  if (!vf) throw new Error('未找到 viewer iframe');
  await vf.evaluate(() => document.querySelector('.back-fab').click());
  await p.waitForURL(/\/index\.html/, { timeout: 15000 });   // 页面会直接导航，勿在此前 evaluate（上下文会被销毁）
  log('   ✔ 返回按钮已回到「来处」网格首页（ret 参数指定，非写死）');

  // 返回后必须自动定位到刚看的那个模型（滚动到可视区）
  await p.waitForSelector('a[href*="panel=local&open="]', { timeout: 15000 });
  await p.waitForTimeout(1500);
  const focus = await p.evaluate((id) => {
    const enc = encodeURIComponent(id);
    const a = document.querySelector('.card[href*="open=' + enc + '"]');
    if (!a) return { ok: false, why: '卡片不在 DOM' };
    const r = a.getBoundingClientRect();
    const vh = window.innerHeight;
    return { ok: r.top > -80 && r.bottom < vh + 80, top: Math.round(r.top), vh: vh };
  }, 'supersplat:30269d18');
  if (!focus.ok) throw new Error('返回后未定位到刚看的模型：' + JSON.stringify(focus));
  log('   ✔ 已自动滚动定位到刚看的模型卡片（视口 top=' + focus.top + ' / ' + focus.vh + '）');

  log('\n✅ PASS：下载 → 网格无感出现 → 点开即渲染 → 封面回写 → 缓存秒开 → 返回回首页（全链路）');
  await b.close(); srv.close(); process.exit(0);
})().catch(e => {
  console.error('❌ 验证失败：', e.message);
  console.error('── 引擎/页面 console（最后 35 条，含 iframe）──');
  ALL_LOGS.slice(-35).forEach(x => console.error('   ' + x));
  try { srv.close(); } catch {}
  process.exit(1);
});
