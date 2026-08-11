/*
 * convert-sw.js — 转换结果本地服务 Worker
 * 把后台转换工具生成的流式包（meta.json + .webp）存入 IndexedDB，
 * 由本 Worker 以 /converted/{taskId}/meta.json 与 /converted/{taskId}/*.webp 形式
 * 同源提供给查看器，使 viewer.html 像加载本地磁盘文件一样按相对路径解析 webp，
 * 并让 SOG 的 -gsplat 伴生探测自然 404（与官网磁盘行为一致）。
 * 非 /converted/* 的请求一律放行到网络，不影响其他资源。
 */
self.addEventListener('install', function () { self.skipWaiting(); });
self.addEventListener('activate', function (e) { e.waitUntil(self.clients.claim()); });

var DB_NAME = 'web3d_convert', DB_VER = 2, STORE = 'conv';

function idbGet(key) {
  return new Promise(function (res, rej) {
    var r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
    r.onsuccess = function () {
      var db = r.result;
      try {
        var tx = db.transaction(STORE, 'readonly');
        var rq = tx.objectStore(STORE).get(key);
        rq.onsuccess = function () { res(rq.result); };
        rq.onerror = function () { rej(rq.error); };
      } catch (err) { rej(err); }
    };
    r.onerror = function () { rej(r.error); };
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
  e.respondWith((async function () {
    try {
      var rec = await idbGet(id);
      if (!rec) return new Response('资源不存在', { status: 404 });
      var blob = (name === 'meta.json') ? rec.meta : (rec.files && rec.files[name]);
      // 找不到伴生文件（如 SOG 的 -gsplat 探测）时返回 404，与官网读磁盘的行为一致
      if (!blob) return new Response('资源不存在: ' + name, { status: 404 });
      return new Response(blob, {
        status: 200,
        headers: {
          // 显式 Content-Type：blob 无 type 时按扩展名兜底，避免 WebView 纹理解码失败
          'Content-Type': mimeOf(name, blob),
          'Content-Length': String(blob.size || 0),
          'Cache-Control': 'no-store'
        }
      });
    } catch (err) {
      return new Response('本地转换包读取失败: ' + err.message, { status: 500 });
    }
  })());
});
