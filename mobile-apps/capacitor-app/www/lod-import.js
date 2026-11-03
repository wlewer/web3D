/*
 * lod-import.js — LOD 离线包本地导入（2026-10-25 v2：导入时解包逐条目存储）
 * ════════════════════════════════════════════════════════════════════════════
 * 【用户场景】PC 端把 backend converted 目录打包成 zip（lod-meta.json + 瓦片目录）
 *   → 微信/QQ/网盘传到手机 → 「制作 → 本地模型预览 → LOD 离线包」选择该 zip
 *   → 入库后同时出现在首页网格（与本地模型同列表）→ 点开离线渲染。
 *
 * 【方案 v2（2026-10-25 用户反馈"zip 影响加载速度"后重做）】
 *   导入时一次性解析 zip → 逐条目解包写入 IndexedDB（key = `{pkgKey}/相对路径`），
 *   convert-sw.js 按条目直读返回 —— 每个瓦片请求 O(1)，零解析/零解压/零整包读。
 *   旧方案（v1，zip 原样存整包 + 运行时切片）保留兼容：SW 条目 miss 时回退旧路径。
 *   deflate 条目在导入时就地解压（优先 DecompressionStream，旧内核回退 fflate），
 *   运行时不再依赖任何解压 API ⇒ 旧 WebView 也能打开压缩包。
 *
 * 【打包规范（PC 端，勿改）】
 *   · zip 根目录必须直接含 lod-meta.json（与瓦片目录平级，结构=backend converted 目录）；
 *   · 建议 store 不压缩（webp/json 本身已压缩）：后台模型列表 ZIP 按钮已自动按此打包。
 *
 * 【路由架构（勿动，2026-10-25 电脑端实证后的定稿）】
 *   · 根 SW = sw.js（scope '/'）控制所有根页面的 fetch；它经 importScripts('./convert-sw.js')
 *     并入 /converted/{key}/<子路径> 的取数逻辑（条目直读）。
 *   · ⚠ 不要把 convert-sw.js 注册成独立子 scope SW——子 scope SW 只对【位于该 scope 的页面】
 *     生效；index/viewer 页面都在根 scope，由根 SW 控制其 fetch，透传不会再进其它 SW
 *     （跨 scope 不级联）⇒ 子 scope 注册对它们无效、请求落网络 404（已踩坑回退）。
 * ════════════════════════════════════════════════════════════════════════════
 */
(function () {
  'use strict';
  var TAG = '[wb:lod-import]';
  var DB_NAME = 'web3d_convert', DB_VER = 2, STORE = 'conv'; // 与 convert-sw.js 同库同表（勿另起）
  var LIST_KEY = 'wb:lodzip:list';

  // ── 0. SW 依赖说明（2026-10-25 修订）：/converted/ 取数由根 SW（sw.js）经
  //    importScripts('./convert-sw.js') 接管——根页面的 fetch 只有根 SW 能拦，
  //    子 scope 独立注册无效（跨 scope 不级联，实证后回退）。本文件无需注册任何 SW，
  //    但【首次使用前需确保根 SW 已更新到含 convert-sw 逻辑的版本】；sw.js 改动后
  //    浏览器会在下次导航时自动更新，导入流程天然晚于页面加载，时序安全。

  // ── 1. IDB 写入（复用 convert-sw 的库；Blob 直接结构化克隆入库，不占 JS 堆）──
  function idbPut(key, rec) {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = function () {
        var db = r.result, tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).put(rec, key);
        tx.oncomplete = function () { db.close(); res(); };
        tx.onerror = function () { db.close(); rej(tx.error); };
      };
      r.onerror = function () { rej(r.error); };
    });
  }
  function idbDel(key) {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = function () {
        var db = r.result, tx = db.transaction(STORE, 'readwrite');
        tx.objectStore(STORE).delete(key);
        tx.oncomplete = function () { db.close(); res(); };
        tx.onerror = function () { db.close(); rej(tx.error); };
      };
      r.onerror = function () { rej(r.error); };
    });
  }

  // ── 1b. v2 存储层：批量写条目 / 前缀删除整包 / raw-deflate 解压 ──
  function idbPutMany(pairs) { // pairs: [[key, ArrayBuffer], ...] 单事务批量写（比逐条 open 快数倍）
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = function () {
        var db = r.result, tx = db.transaction(STORE, 'readwrite'), os = tx.objectStore(STORE);
        pairs.forEach(function (p) { os.put(p[1], p[0]); });
        tx.oncomplete = function () { db.close(); res(); };
        tx.onerror = function () { db.close(); rej(tx.error); };
      };
      r.onerror = function () { rej(r.error); };
    });
  }
  function idbDelPkg(key) { // 删整包：主记录（v1 兼容）+ 所有 `{key}/` 前缀条目（v2）
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = function () {
        var db = r.result, tx = db.transaction(STORE, 'readwrite'), os = tx.objectStore(STORE);
        os.delete(key);
        var cur = os.openCursor();
        cur.onsuccess = function () {
          var c = cur.result;
          if (!c) return;
          if (typeof c.key === 'string' && c.key.indexOf(key + '/') === 0) c.delete();
          c.continue();
        };
        tx.oncomplete = function () { db.close(); res(); };
        tx.onerror = function () { db.close(); rej(tx.error); };
      };
      r.onerror = function () { rej(r.error); };
    });
  }
  // ── 1c. 前缀读整包（2026-10-27 转换功能消费「本地松散集合」的取数助手）──
  //    返回 [{ name, data:Uint8Array }]（name 已剥前缀；meta.json 置首）。
  //    用途：转换面板把 spshot-* 原生 SOG 集合作为源 → buildSog 打包 / worker 转 LOD。
  function readCollection(key) {
    return new Promise(function (res, rej) {
      var r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = function () { if (!r.result.objectStoreNames.contains(STORE)) r.result.createObjectStore(STORE); };
      r.onsuccess = function () {
        var db = r.result, tx = db.transaction(STORE, 'readonly'), os = tx.objectStore(STORE);
        var out = [], meta = null;
        var cur = os.openCursor();
        cur.onsuccess = function () {
          var c = cur.result;
          if (!c) { db.close(); if (meta) out.unshift(meta); res({ files: out, hasMeta: !!meta }); return; }
          if (typeof c.key === 'string' && c.key.indexOf(key + '/') === 0) {
            var name = c.key.slice(key.length + 1);
            var v = c.value;
            var u8 = (v instanceof ArrayBuffer) ? new Uint8Array(v) : v;
            if (name === 'meta.json') meta = { name: name, data: u8 };
            else out.push({ name: name, data: u8 });
          }
          c.continue();
        };
        tx.onerror = function () { db.close(); rej(tx.error); };
      };
      r.onerror = function () { rej(r.error); };
    });
  }
  function inflateRaw(buf) { // zip method=8 的 raw deflate；旧内核回退 fflate（全内核兼容）
    return new Promise(function (res, rej) {
      try {
        if (typeof DecompressionStream === 'undefined') throw new Error('no-ds');
        var ds = new DecompressionStream('deflate-raw');
        var out = new Blob([buf]).stream().pipeThrough(ds);
        new Response(out).arrayBuffer().then(res, rej);
      } catch (e) {
        try {
          if (window.fflate && window.fflate.inflateSync) {
            var u = window.fflate.inflateSync(new Uint8Array(buf));
            // 防御：若返回的是底层大 buffer 上的视图，取精确切片（实测 fflate 返回精确
            // buffer，byteOffset=0；此行零成本兜底，避免将来库行为变化导致数据尾部多字节）
            return res(u.byteLength === u.buffer.byteLength ? u.buffer : u.slice().buffer);
          }
        } catch (e2) { /* fallthrough */ }
        rej(new Error('该 zip 为 deflate 压缩且当前 WebView 无法解压，请用「仅存储」方式重新打包'));
      }
    });
  }

  // ── 2. zip 中央目录解析（只读尾部与目录区，不解压、不整包进内存）──
  // 返回 { dir: {name:{off,size,method,usize}}, count }
  //   off = 该文件【数据】的绝对偏移（已含 LFH 头；CDR 里的 localHeaderOffset 必须加
  //         LFH 的 nameLen+extraLen 才是数据起点——两者 extraLen 可不同，规范如此，
  //         故每个 entry 单独读 30 字节 LFH 头换算。勿用 CDR extraLen 简化，会切错位）。
  function parseZipDir(file, onProgress) {
    var tailLen = Math.min(65557, file.size);
    return file.slice(file.size - tailLen).arrayBuffer().then(function (tailBuf) {
      var t8 = new Uint8Array(tailBuf);
      var dv = new DataView(tailBuf);
      var eocd = -1;
      for (var i = t8.length - 22; i >= 0; i--) {
        if (t8[i] === 0x50 && t8[i + 1] === 0x4b && t8[i + 2] === 0x05 && t8[i + 3] === 0x06) { eocd = i; break; }
      }
      if (eocd < 0) throw new Error('不是有效的 zip 文件（找不到 EOCD）');
      var count = dv.getUint16(eocd + 10, true);
      var cdSize = dv.getUint32(eocd + 12, true);
      var cdOff = dv.getUint32(eocd + 16, true);
      if (!count || !cdSize) throw new Error('zip 目录为空');
      return file.slice(cdOff, cdOff + cdSize).arrayBuffer().then(function (cdBuf) {
        var c8 = new Uint8Array(cdBuf), cdv = new DataView(cdBuf), p = 0;
        var dir = {}, n = 0, lfhJobs = Promise.resolve();
        var errors = [];
        function nextEntry() {
          if (p + 46 > c8.length || n >= count) return Promise.resolve(dir);
          if (!(c8[p] === 0x50 && c8[p + 1] === 0x4b && c8[p + 2] === 0x01 && c8[p + 3] === 0x02)) {
            return Promise.reject(new Error('zip 中央目录损坏（CDR 签名不符）'));
          }
          var method = cdv.getUint16(p + 10, true);
          var usize = cdv.getUint32(p + 24, true);
          var csize = cdv.getUint32(p + 20, true);
          var nl = cdv.getUint16(p + 28, true);
          var el = cdv.getUint16(p + 30, true);
          var cl = cdv.getUint16(p + 32, true);
          var lho = cdv.getUint32(p + 42, true);
          var name = '';
          for (var j = 0; j < nl; j++) name += String.fromCharCode(c8[p + 46 + j]);
          p += 46 + nl + el + cl; n++;
          if (/\/$/.test(name)) return nextEntry(); // 目录项跳过
          // 读 LFH 头 30 字节，算数据绝对偏移（见函数头注释）
          lfhJobs = lfhJobs.then(function () {
            return file.slice(lho, lho + 30).arrayBuffer().then(function (h) {
              var hv = new DataView(h);
              if (hv.getUint32(0, true) !== 0x04034b50) throw new Error('zip 本地头损坏: ' + name);
              var lnl = hv.getUint16(26, true), lel = hv.getUint16(28, true);
              dir[name] = { off: lho + 30 + lnl + lel, size: (method === 0 ? usize : csize), method: method, usize: usize };
              if (onProgress && n % 20 === 0) onProgress(n, count);
            });
          }).catch(function (e) { errors.push(e.message); });
          return nextEntry();
        }
        return nextEntry().then(function () { return lfhJobs; }).then(function () {
          if (errors.length) throw new Error('zip 解析失败: ' + errors[0]);
          return { dir: dir, count: Object.keys(dir).length };
        });
      });
    });
  }

  // ── 3. 导入主流程（v2：解包逐条目写入；入口 window.__wbLodImport.importFromBlob）──
  //   ★ 为什么不存整包（v1 教训）：每个瓦片请求都要读整包 48MB + 内存解析中央目录，
  //     真机加载明显发慢（用户反馈"zip 包影响加载渲染速度"）。v2 导入时一次性解包，
  //     后续每个瓦片 O(1) 直读 IndexedDB 条目 ⇒ 与后台转换包（meta+files）同速。
  function importFromBlob(blob, fileName, onStatus) {
    var say = onStatus || function (s) { console.log(TAG + ' ' + s); };
    say('解析 zip 目录…');
    return parseZipDir(blob).then(function (r) {
      if (!r.dir['lod-meta.json']) {
        throw new Error('该 zip 不是 LOD 包（根目录缺 lod-meta.json）。请用 PC 端 converted 目录整包打包，且勿嵌套外层文件夹。');
      }
      var key = 'lodzip-' + Date.now();
      var names = Object.keys(r.dir);
      var CHUNK = 10; // ★ 分块写入（2026-10-26 自查修）：曾把全部条目的 ArrayBuffer 攒到
      //   pairs 再一次写 ⇒ 峰值≈整包解压后大小（48MB 包可更甚），真机 WebView 有 OOM 风险。
      //   分块 = 每 10 条一个事务、写完立即释放引用 ⇒ 内存峰值≈单块 10 个文件。
      var pairs = [];
      var flush = function () {
        if (!pairs.length) return Promise.resolve();
        var batch = pairs; pairs = [];
        return idbPutMany(batch);
      };
      function step(i) {
        if (i >= names.length) return flush();
        var name = names[i], ent = r.dir[name];
        if (i % CHUNK === 0) say('解包写入 ' + (i + 1) + '/' + names.length + '…');
        return blob.slice(ent.off, ent.off + ent.size).arrayBuffer().then(function (buf) {
          if (ent.method === 0) return buf;
          return inflateRaw(buf); // deflate 条目：导入期解压一次，运行时零依赖
        }).then(function (data) {
          pairs.push([key + '/' + name, data]);
          return (pairs.length >= CHUNK) ? flush() : Promise.resolve();
        }).then(function () { return step(i + 1); });
      }
      return step(0)
        .then(function () {
          var pkgName = (fileName || 'LOD 包').replace(/\.zip$/i, '');
          var list = readList();
          list.unshift({ key: key, name: pkgName, count: r.count, size: blob.size, created: Date.now(), v: 2 });
          try { localStorage.setItem(LIST_KEY, JSON.stringify(list.slice(0, 50))); } catch (e) {}
          say('✅ 导入完成，可在列表或首页网格打开（离线可用）');
          renderList();
          return key;
        });
    });
  }
  function readList() { try { return JSON.parse(localStorage.getItem(LIST_KEY) || '[]'); } catch (e) { return []; } }
  function saveList(l) { try { localStorage.setItem(LIST_KEY, JSON.stringify(l)); } catch (e) {} }

  // ── 2b. 从内存文件集直接入库（2026-10-26：转换管线直连，无需 zip 中间态）──
  //    files: [{ name, data:Uint8Array }]，结构与 parseZipDir 产出的 dir 等价
  //    （lod-meta.json + {层级}_{块}/meta.json + webp）。复用 importFromBlob 同款写库逻辑。
  function importFromFiles(files, fileName, onStatus) {
    var say = onStatus || function (s) { console.log(TAG + ' ' + s); };
    var map = {}, names = [];
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      // ★ 2026-10-26：zip 条目/内存文件集的名字可能带前导 "/"（如 "/0_0/meta.json"），
      //   拼接后得到双斜杠键 ⇒ 与引擎请求的单斜杠路径对不上 ⇒ 瓦片 404。入库前统一规范化。
      var nm = String(f.name).replace(/^\/+/, '');
      if (/\/$/.test(nm)) continue;          // 跳过目录项
      map[nm] = f.data; names.push(nm);
    }
    if (!map['lod-meta.json']) {
      throw new Error('内容不是 LOD 包（根目录缺 lod-meta.json）');
    }
    var key = 'lodzip-' + Date.now();
    var CHUNK = 10;
    var pairs = [];
    var flush = function () {
      if (!pairs.length) return Promise.resolve();
      var batch = pairs; pairs = [];
      return idbPutMany(batch);
    };
    function step(i) {
      if (i >= names.length) return flush();
      var name = names[i], data = map[name];
      if (i % CHUNK === 0) say('写入 ' + (i + 1) + '/' + names.length + '…');
      // ★ 审查防御（2026-10-26）：data 可能是共享 buffer 的视图（byteOffset≠0），
      //   new Uint8Array(buffer) 会把越界部分一起写入 → 必须切精确区间。
      var exact = (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength)
        ? data.buffer
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      return Promise.resolve(exact).then(function (buf) {
        pairs.push([key + '/' + name, new Uint8Array(buf)]);
        return (pairs.length >= CHUNK) ? flush() : Promise.resolve();
      }).then(function () { return step(i + 1); });
    }
    return step(0).then(function () {
      var pkgName = (fileName || 'LOD 包').replace(/\.zip$/i, '');
      var list = readList();
      list.unshift({ key: key, name: pkgName, count: names.length, size: 0, created: Date.now(), v: 2 });
      saveList(list);
      say('✅ 导入完成，可在列表或首页网格打开（离线可用）');
      renderList();
      return key;
    });
  }

  // ── 2c. 松散资源集合原样入库（2026-10-27：SuperSplat 抓取「是什么存什么，不打包 .sog」）──
  //    files: [{ name, data:Uint8Array }]（meta.json + 各 .webp 分片），结构即 SuperSplat 原生形态。
  //    与 importFromFiles 同款逐条目写入，条目 O(1) 直读；viewer 经 SogParser（meta.json basename）
  //    按 URL 相对解析兄弟 webp 直接渲染。记录 root='meta.json' 以区别于 LOD 的 lod-meta.json。
  function importRawFiles(files, fileName, onStatus) {
    var say = onStatus || function (s) { console.log(TAG + ' ' + s); };
    var map = {}, names = [], totalBytes = 0;
    for (var i = 0; i < files.length; i++) {
      var f = files[i];
      var nm = String(f.name).replace(/^\/+/, '');          // 同 importFromFiles：规范化前导斜杠
      if (/\/$/.test(nm)) continue;
      map[nm] = f.data; names.push(nm);
    }
    if (!map['meta.json']) {
      throw new Error('松散集合缺少 meta.json（SuperSplat 原生形态应含 meta.json + .webp 分片）');
    }
    var key = 'spshot-' + Date.now();
    var CHUNK = 10;
    var pairs = [];
    var flush = function () {
      if (!pairs.length) return Promise.resolve();
      var batch = pairs; pairs = [];
      return idbPutMany(batch);
    };
    function step(i) {
      if (i >= names.length) return flush();
      var name = names[i], raw = map[name];
      // ★ 防御归一化（2026-10-27）：抓取路径传真 Uint8Array；测试/跨上下文传参可能
      //   退化为普通 Array 或 ArrayBuffer —— 统一转 Uint8Array 再取底层 buffer。
      var data = (raw instanceof Uint8Array) ? raw : new Uint8Array(raw instanceof ArrayBuffer ? raw : (Array.isArray(raw) ? raw : []));
      if (!data.length) return step(i + 1);
      if (i % CHUNK === 0) say('写入 ' + (i + 1) + '/' + names.length + '…');
      var exact = (data.byteOffset === 0 && data.byteLength === data.buffer.byteLength)
        ? data.buffer
        : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      totalBytes += data.byteLength;
      return Promise.resolve(exact).then(function (buf) {
        pairs.push([key + '/' + name, new Uint8Array(buf)]);
        return (pairs.length >= CHUNK) ? flush() : Promise.resolve();
      }).then(function () { return step(i + 1); });
    }
    return step(0).then(function () {
      var pkgName = fileName || 'SuperSplat 模型';
      var list = readList();
      list.unshift({ key: key, name: pkgName, count: names.length, size: totalBytes, created: Date.now(), v: 2, root: 'meta.json', kind: 'sog-raw' });
      saveList(list);
      say('✅ 原格式资源集已入本地库（未二次打包，可在列表或首页网格打开）');
      renderList();
      return key;
    });
  }

  // ── 4. UI（2026-10-25 重构：不再注入浮动按钮——入口并入 create.html「本地模型预览」面板）──
  //   挂载方式：页面放 <div id="wbLodHost"></div> → mountPanel(host) 渲染导入卡+清单。
  //   无宿主的页面（如首页网格）boot() 直接返回、不注入任何 UI（用户定稿：避免重复入口）。
  var css = '' +
    '#wbLodHost .tip{color:#8fa3bd;font-size:12px;line-height:1.5;margin:6px 0}' +
    // 清单条目与「本地模型目录」同风格：圆角卡、留白一致
    '#wbLodHost .item{display:flex;align-items:center;gap:8px;padding:10px 12px;margin-top:8px;' +
    'background:#141c28;border:1px solid #223047;border-radius:10px}' +
    '#wbLodHost .item .nm{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px}' +
    '#wbLodHost .item .meta{color:#7f92a8;font-size:11px;margin-top:2px}' +
    '#wbLodHost button{border:none;border-radius:8px;padding:7px 12px;cursor:pointer;font-size:12px}' +
    '#wbLodHost .op{background:#238636;color:#fff}#wbLodHost .del{background:#30363d;color:#f85149}' +
    '#wbLodHost .st{color:#58a6ff;margin:6px 0;min-height:16px;font-size:12px}' +
    '#wbLodHost .wb-more{display:block;width:100%;margin-top:8px;padding:9px 0;border-radius:9px;' +
    'background:#16202e;border:1px solid #2a3546;color:#8fa3bd;font-size:12px;text-align:center}';
  function mountPanel(host) {
    if (!host || host.dataset.mounted) return;
    host.dataset.mounted = '1';
    // ★ 样式必须在这里注入：create.html 的 #wbLodHost 是面板 render 后动态出现的节点，
    //   脚本 boot() 时它不存在（无宿主已 return）⇒ 样式只能随 mountPanel 注入。
    //   （曾漏在此处 ⇒ LOD 列表无样式裸显示，2026-10-26 自查修）
    if (!document.getElementById('wbLodStyle')) {
      var st = document.createElement('style');
      st.id = 'wbLodStyle';
      st.textContent = css;
      document.head.appendChild(st);
    }
    var stEl = document.createElement('div'); stEl.className = 'st';
    host.innerHTML =
      '<div class="tip" style="margin:2px 0 8px">导入后台模型列表 ZIP 按钮打的包（微信/QQ 收到的 zip 也可），离线可看。</div>' +
      '<button class="op" id="wbLodPick" style="width:100%">选择 zip 导入</button>' +
      '<input type="file" id="wbLodFile" accept=".zip" style="display:none">' +
      '</div>';
    host.appendChild(stEl);
    var listEl = document.createElement('div'); host.appendChild(listEl);
    host.querySelector('#wbLodPick').addEventListener('click', function () { host.querySelector('#wbLodFile').click(); });
    host.querySelector('#wbLodFile').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0]; e.target.value = '';
      if (!f) return;
      importFromBlob(f, f.name, function (s) { stEl.textContent = s; }).catch(function (err) {
        stEl.textContent = '❌ ' + (err && err.message);
        console.error(TAG + ' 导入失败:', err && err.message);
      });
    });
    renderList();
  }
  var _lodShown = 30; // 懒加载游标（模块级，翻页跨调用保持；与 create 本地目录同策略）
  function renderList(reset) {
    if (reset) _lodShown = 30;
    var host = document.getElementById('wbLodHost'); if (!host) return;
    var listEl = host.lastElementChild; if (!listEl) return;
    var list = readList();
    var shown = list.slice(0, _lodShown);
    listEl.innerHTML = list.length ? '' : '<div class="tip">暂无导入记录</div>';
    shown.forEach(function (it) {
      var d = document.createElement('div'); d.className = 'item';
      d.innerHTML = '<div class="nm">' + (it.name || it.key) +
        '<div class="meta">' + it.count + ' 文件 · ' + (it.size / 1048576).toFixed(1) + ' MB · ' +
        new Date(it.created).toLocaleDateString() + '</div></div>';
      var bOpen = document.createElement('button'); bOpen.className = 'op'; bOpen.textContent = '预览';
      bOpen.addEventListener('click', function () { openPkg(it.key); });
      var bDel = document.createElement('button'); bDel.className = 'del'; bDel.textContent = '删除';
      bDel.addEventListener('click', function () {
        idbDelPkg(it.key).then(function () {
          saveList(readList().filter(function (x) { return x.key !== it.key; })); renderList();
        });
      });
      d.appendChild(bOpen); d.appendChild(bDel); listEl.appendChild(d);
    });
    // 懒加载翻页按钮（还有剩余时）
    if (list.length > shown.length) {
      var more = document.createElement('button');
      more.className = 'wb-more';
      more.textContent = '显示更多（还有 ' + (list.length - shown.length) + ' 条）';
      more.addEventListener('click', function () { _lodShown += 30; renderList(); });
      listEl.appendChild(more);
    }
  }
  function openPkg(key) {
    // 打开离线包：按记录 root 走对应引擎路线
    //   · root='lod-meta.json' → octree 八叉树（LOD）
    //   · root='meta.json'     → SogParser 松散 SOG（SuperSplat 原生分片，原样抓取）
    var rec = (readList().find(function (x) { return x.key === key; }) || {});
    var root = rec.root || 'lod-meta.json';
    location.href = 'viewer.html?content=' + encodeURIComponent('/converted/' + key + '/' + root);
  }

  // ── 5. 对外 API（探针/其他页面复用；勿删，tests/probe 依赖）──
  window.__wbLodImport = {
    importFromBlob: importFromBlob,
    importFromFiles: importFromFiles,   // ★ 2026-10-26 转换管线直连：内存文件集零拷贝入库，无 zip 中间态
    importRawFiles: importRawFiles,     // ★ 2026-10-27 松散资源集合原样入库（SuperSplat 抓取产物，不打包 .sog）
    readCollection: readCollection,     // ★ 2026-10-27 前缀读整包（转换模块把松散集作为源）
    list: readList,
    remove: function (key) { return idbDelPkg(key).then(function () { saveList(readList().filter(function (x) { return x.key !== key; })); }); },
    open: openPkg,
    parseZipDir: parseZipDir,
    mountPanel: mountPanel, // 动态面板（create.html 面板 render 后）手动挂载用
    refreshList: renderList // tab 切到 LOD 页时刷新清单（create.html 消费）
  };

  // 宿主检测式挂载：仅 create.html（#wbLodHost）注入 UI；无宿主页面静默退出
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
  function boot() {
    var host = document.getElementById('wbLodHost');
    if (!host) return; // 无宿主页面（首页网格只读清单，不注入 UI 也不注样式）
    var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
    mountPanel(host);
    console.log(TAG + ' ✅ 面板已挂载（导入/清单/打开）');
  }
})();
