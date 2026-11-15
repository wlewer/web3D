/* ============================================================================
 * ★ SW 版本约定（2026-10-26，勿忘）：浏览器会缓存 sw.js ⇒ 改了本文件或 convert-sw.js
 *   后，必须同步递增 index.html / create.html / viewer.html 里
 *   register('./sw.js?v=YYYYMMDDx') 的版本串，否则线上客户端仍跑旧 SW
 *   （实证：加 ?v= 前，新逻辑的 /converted/ 条目直读不生效，请求返回旧 SW 的 404）。
 *   当前版本：20261026a
 * ----------------------------------------------------------------------------
 * 本地模型 Service Worker（2026-10-23）
 * ----------------------------------------------------------------------------
 * 解决的问题：viewer 引擎在 Worker 内按 contentUrl 去 fetch 模型字节，且通过 URL
 * basename 判定格式。本地模型是 blob: 地址 —— 无扩展名（格式误判成 ply）、且
 * Worker 内的 fetch 无法被页面层 fetch 门面拦截 ⇒ 永远拿不到字节（dataReady=false）。
 * 抓取来的模型能用，是因为它的 content 是「真实的远程 .sog URL」（可 fetch + 有扩展名）。
 *
 * 做法：把本地模型暴露成本地可 fetch 的真实路径 /__local__/<id>.<ext>，
 *   从 IndexedDB(web3d_local_models / models) 读 blob 返回。引擎请求：
 *     · /__local__/<id>.sog        → 返回 blob 字节（主文件，格式由 .sog 判定）✓
 *     · /__local__/<id>.sog-gsplat  → 不在匹配规则内 ⇒ 404 ⇒ 引擎回退用主文件 ✓
 *   完全等价于「文件 URL 直载」那种能渲染的路径。
 * 其它请求一律透传（passthrough），不影响站点其它资源。
 *
 * ★ 2026-10-25 LOD 离线包取数并入本 SW（importScripts convert-sw.js）：
 *   viewer.html 页面在根 scope，由本 SW 控制其全部 fetch——/converted/{key}/... 请求
 *   只有【本 SW】能接住（子 scope SW 只对位于该 scope 的页面生效，跨 scope 不级联，
 *   透传 fetch 也不会再进其它 SW ⇒ 走网络 404，2026-10-25 电脑端实证）。
 *   convert-sw.js 提供 /converted/{key}/<子路径> → IndexedDB(web3d_convert) 切片/解压，
 *   由本 SW importScripts 引入（其 install/activate/fetch 监听并入本 SW 全局）。
 *   ⚠ 不要试图把 convert-sw.js 注册成独立子 scope SW——对根页面的 viewer 无效（已踩坑）。
 * ========================================================================== */
// ★ 版本号必须带（2026-10-26 实证）：importScripts 的资源同样被 SW 脚本缓存，
//   不带 ?v= 时即使 sw.js 本身换了 URL，这里仍会拉到旧的 convert-sw.js
//   ⇒ 新逻辑不生效（曾导致 /converted/ 条目直读返回旧版 404）。
//   ⚠ 改 convert-sw.js 后：本串与三个页面的 register('?v=') 必须一起递增。
importScripts('./convert-sw.js?v=20261027b');

self.addEventListener('install', function (e) { self.skipWaiting(); });
self.addEventListener('activate', function (e) {
  e.waitUntil(self.clients.claim());
});

function dbGet(id) {
  return new Promise(function (resolve, reject) {
    var open = indexedDB.open('web3d_local_models', 1);
    open.onupgradeneeded = function () {
      var db = open.result;
      if (!db.objectStoreNames.contains('models')) db.createObjectStore('models', { keyPath: 'id' });
    };
    open.onsuccess = function () {
      var db = open.result;
      try {
        var tx = db.transaction('models', 'readonly').objectStore('models').get(id);
        tx.onsuccess = function () { resolve(tx.result); };
        tx.onerror = function () { reject(tx.error); };
      } catch (err) { reject(err); }
    };
    open.onerror = function () { reject(open.error); };
  });
}

self.addEventListener('fetch', function (e) {
  var url;
  try { url = new URL(e.request.url); } catch (_) { return; }
  // 仅拦截本地模型路径，且只在同源（SW 作用域内）
  var m = url.pathname.match(/^\/__local__\/([^/]+)\.([a-z0-9]+)$/i);
  if (!m) return;                       // 非本地模型：透传
  var id = decodeURIComponent(m[1]);
  e.respondWith((async function () {
    try {
      var rec = await dbGet(id);
      if (rec && rec.blob) {
        return new Response(rec.blob, {
          status: 200,
          headers: {
            'Content-Type': 'application/octet-stream',
            'Access-Control-Allow-Origin': '*',
            'Cache-Control': 'no-store'
          }
        });
      }
    } catch (_) { /* 落到 404 */ }
    return new Response('', { status: 404 });
  })());
});

// ★ 2026-10-26 远端管控探活走 SW：SW 内 fetch 失败不进页面 console（离线模式 0 红字），结果 postMessage 回页面。
self.addEventListener('message', function (e) {
  var d = e.data || {};
  if (d && d.type === 'wb-probe-components' && d.base) {
    fetch(String(d.base).replace(/\/+$/, '') + '/api/v1/components')
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (j) { if (e.source) e.source.postMessage({ type: 'wb-probe-components-result', ok: !!j, data: (j && j.data) || null }); })
      .catch(function () { if (e.source) e.source.postMessage({ type: 'wb-probe-components-result', ok: false, data: null }); });
  }
});
