/*
 * convert-sw.js — 转换结果/LOD 离线包取数模块（2026-10-25 修订：不再独立注册）
 * ----------------------------------------------------------------------------
 * 生效方式：由根 SW（sw.js）importScripts 引入——根页面（index/viewer）的 fetch 只有
 * 根 SW 能拦截，独立子 scope SW 对它们无效（跨 scope 不级联，透传直接落网络 404，
 * 2026-10-25 电脑端实证）。本文件的 install/activate/fetch 监听并入根 SW 全局。
 *
 * 职责：/converted/{key}/<任意子路径> → IndexedDB(web3d_convert/conv) 取数：
 *   · 条目直读（v2，2026-10-25）：key = `{pkgKey}/{相对路径}` → 直接返回 ArrayBuffer。
 *     LOD 离线包导入时已解包写入（lod-import.js v2）⇒ 每瓦片 O(1)，速度=后台转换包。
 *   · 记录 {meta, files}：后台转换的流式包（meta.json + .webp）
 *   · 旧 v1 兼容 {kind:'zip', zip:Blob, dir}：历史 LOD 整包按中央目录切片返回
 *     （deflate 需 DecompressionStream，缺失 503 提示重打包——新导入不再产生 v1）
 * 非 /converted/* 的请求由 sw.js 的既有逻辑透传，不影响其他资源。
 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

var DB_NAME = 'web3d_convert', DB_VER = 2, STORE = 'conv';

// ★ DB 连接单例（2026-10-26 自查修）：原实现每个请求都 indexedDB.open ⇒ 一个 LOD 包
//   81 个瓦片 = 81 次开关连接，纯开销拖慢加载。SW 生命周期内复用同一连接；
//   出错/版本变更时自动清缓存重开，不会因连接失效卡死。
var _db = null;
function openDB() {
  if (_db) return Promise.resolve(_db);
  return new Promise(function (res, rej) {
    var r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
    r.onsuccess = function () { _db = r.result; res(_db); };
    r.onerror = function () { _db = null; rej(r.error); };
  });
}
function idbGet(key) {
  return openDB().then(function (db) {
    return new Promise(function (res, rej) {
      try {
        var tx = db.transaction(STORE, 'readonly');
        var rq = tx.objectStore(STORE).get(key);
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { rej(rq.error); };
      } catch (err) { _db = null; rej(err); }
    });
  });
}

function idbKeys() { // 诊断用：枚举 conv 表全部键
  return openDB().then(function (db) {
    return new Promise(function (res, rej) {
      try {
        var out = ['db=' + db.name + '/v' + db.version + '/stores=' + Array.from(db.objectStoreNames).join(',')];
        var tx = db.transaction(STORE, 'readonly');
        var cur = tx.objectStore(STORE).openKeyCursor();
        cur.onsuccess = function () { var c = cur.result; if (!c) return res(out); out.push(String(c.key).slice(-22)); c.continue(); };
        cur.onerror = function () { rej(cur.error); };
      } catch (e) { rej(e); }
    });
  });
}

var MIME = {
  json: 'application/json', webp: 'image/webp', png: 'image/png', jpg: 'image/jpeg',
  jpeg: 'image/jpeg', bin: 'application/octet-stream', ply: 'application/octet-stream',
  splat: 'application/octet-stream', spz: 'application/octet-stream', txt: 'text/plain'
};
function mimeOf(name, blob) {
  if (blob && blob.type) return blob.type;
  var ext = (String(name).split('.').pop() || '').toLowerCase();
  return MIME[ext] || 'application/octet-stream';
}

self.addEventListener('fetch', function (e) {
  var url;
  try { url = new URL(e.request.url); } catch (err) { return; }
  if (url.origin !== self.location.origin) return; // 仅接管同源
  var m = url.pathname.match(/^\/converted\/([^/]+)\/(.+)$/);
  if (!m) return; // 非转换资源：走默认网络
  var id = m[1], name = decodeURIComponent(m[2]);
  // ★ 2026-10-26 关键修复（真机日志实锤）：引擎（PlayCanvas 资源系统）在 LOD octree 模式下
  //   按 `{file}.webp-texture` 请求纹理（Resource 名带 -texture 后缀），而入库键是
  //   `{file}.webp` ⇒ 必须剥后缀再查，否则所有瓦片纹理 404（/2_0/means_l.webp-texture → 404）。
  var lookupName = name.replace(/-texture$/i, '');
  e.respondWith((async function () {
    try {
      // ★ 2026-10-25 v2 优先：LOD 包逐条目直读（lod-import 导入时已解包写入
      //   key = `{pkgKey}/{相对路径}`）——每个瓦片 O(1) 取数，零解析/零解压/不读整包。
      // ★ 2026-10-26 关键修复（浏览器自测实锤）：zip/内存文件集的条目名带前导 "/" ⇒ 入库键
      //   变成 `{pkg}//0_0/meta.json`（双斜杠），而引擎请求 `{pkg}/0_0/meta.json`（单斜杠）⇒ 瓦片全 404。
      //   新数据入库时已规范化（单斜杠）；这里新旧两种键都尝试，兼容历史已入库的包。
      var entry = await idbGet(id + '/' + lookupName);
      if (!entry) entry = await idbGet(id + '//' + lookupName);
      if (entry) {
        // ★ 2026-10-26 运行时缓存（用户反馈"没有缓存吗？每次都要重新加载一遍"）：
        //   v2 LOD 包的键唯一且内容不可变（zip 导入后不修改）⇒ Cache API cache-first 安全：
        //   首次读 IDB → 写入 Cache Storage；之后（含跨会话）直接命中，连 IDB 都不读。
        //   ⚠ 只缓存条目直读分支；meta/files（后台转换包）内容可能更新，保持 no-store。
        var url2 = new URL(e.request.url).href;
        var cache = null, hit = null;
        try {
          cache = await caches.open('wb-conv-v2');
          hit = await cache.match(url2);
        } catch (ce) { cache = null; }
        if (hit) return hit;
        var resp2 = new Response(entry, {
          status: 200,
          headers: {
            'Content-Type': mimeOf(lookupName, entry),
            'Content-Length': String(entry.size || entry.byteLength || 0),
            'Cache-Control': 'public, max-age=86400',
            'X-Conv-Sw': 'v2-entries'
          }
        });
        // ★ 2026-10-27：大模型瓦片（百万点级 shN/webp）写 Cache Storage 会抛 QuotaExceeded，
        //   未隔离时会把整个请求拖成 500。缓存只是加速器，失败必须静默降级。
        if (cache) {
          try { await cache.put(url2, resp2.clone()); } catch (pe) { /* 缓存失败不影响取数 */ }
        }
        return resp2;
      }

      var rec = await idbGet(id);
      if (!rec) {
        // 诊断：SW 视角枚举库内键（为何页面能读到、SW 读不到 → 看这里）
        var ks = [];
        try { ks = await idbKeys(); } catch (e) { ks = ['ERR:' + e.message]; }
        return new Response('资源不存在', { status: 404, headers: { 'X-Conv-Sw': 'miss;want=' + id + '/' + lookupName + ';n=' + ks.length + ';keys=' + ks.slice(0, 6).join('|') } });
      }

      // 旧 v1 兼容：LOD 离线包整包直读（kind:'zip'）——历史数据仍可按切片打开；
      //   新导入一律走上面的条目直读（v2）。deflate 条目的解压依赖见旧逻辑注释。
      if (rec.kind === 'zip') {
        var ent = rec.dir && rec.dir[lookupName];
        if (!ent) return new Response('资源不存在: ' + name, { status: 404 });
        var part = rec.zip.slice(ent.off, ent.off + ent.size);
        var headers = {
          'Content-Type': mimeOf(name, null),
          'Cache-Control': 'no-store'
        };
        if (ent.method === 8) { // deflate：流式解压
          if (typeof DecompressionStream === 'undefined') {
            return new Response('该 zip 为压缩打包，当前 WebView 不支持解压；请用 store（仅存储）方式重新打包', { status: 503 });
          }
          var ds = new DecompressionStream('deflate-raw');
          headers['Content-Length'] = String(ent.usize || 0);
          return new Response(part.stream().pipeThrough(ds), { status: 200, headers: headers });
        }
        headers['Content-Length'] = String(ent.size);
        return new Response(part, { status: 200, headers: headers });
      }

      var blob = (name === 'meta.json') ? rec.meta : (rec.files && rec.files[name]);
      // 找不到伴生文件（如 SOG 的 -gsplat 探测）时返回 404，与官网读磁盘的行为一致
      if (!blob) return new Response('资源不存在: ' + name, { status: 404, headers: { 'X-Conv-Sw': 'v1-or-v2-miss' } });
      return new Response(blob, {
        status: 200,
        headers: {
          // 显式 Content-Type：blob 无 type 时按扩展名兜底，避免 WebView 纹理解码失败
          'Content-Type': mimeOf(name, blob),
          'Content-Length': String(blob.size || 0),
          'Cache-Control': 'no-store',
          'X-Conv-Sw': 'v2-meta-files'
        }
      });
    } catch (err) {
      // ★ 2026-10-27（浏览器自测实锤）：原实现返回 **500**，客户端对 5xx 会反复重试 ⇒
      //   真机「LOD 渲染非常久 / 卡住」的元凶之一。取数失败（条目缺失、缓存配额超限）是
      //   常态，应返回 404 让引擎走缺失处理，而不是用 5xx 触发重试风暴。
      return new Response('本地转换包读取失败: ' + err.message, {
        status: 404,
        headers: { 'X-Conv-Sw': 'err' }
      });
    }
  })());
});
