/*
 * 手机端「模型抓取」直连库（2026-10-22 重构）：零后端、零 Admin Token。
 * 手机直接从平台 CDN 下载，产出统一为单个 .sog 存入本地模型目录（IndexedDB）。
 *
 *  · 知天下(explorerglobal)：公开详情 API（model-api.explorerglobal.cn，免登录）
 *      → 实时取带签名的 .sog OSS 直链（auth_key 会过期，必须下载时再取）
 *      → 单文件下载。引擎 SogBundleParser 原生支持，无需任何转换。
 *
 *  · SuperSplat：CDN 公开 {model_id}/v{N}/meta.json + .webp 分片
 *      → 分片全部拉到手机 → **原样以「松散资源集合」（meta.json + .webp）入库，不做 .sog 重打包**。
 *    引擎按 meta.json（SogParser）相对解析兄弟 webp 直接渲染。
 *    ★ 2026-10-27（用户定稿「抓取只抓取、不转换」）：.sog 打包能力已迁至 convert-local.js
 *      （window.LocalConvert.buildSog），本模块仅负责抓取，不生成任何目标格式文件。
 *
 * 地址规律与后端 supersplat_service.py 同源（_pick_cdn / _infer_files_from_meta 的移植）。
 *
 * ★ 传输层：优先用 WebView 原生 fetch/XHR（实测两平台 CDN 均已开放 CORS），失败再回退 CapacitorHttp
 *   （原生层可设 Referer 等浏览器禁止头）。全程「手机直连平台 CDN，零后端 / 零 Token / 零 Admin」。
 */
(function (global) {
  'use strict';

  // ===== 本地 H5 调试代理（serve_h5.cjs H5 预览环境自动启用，对 APK/真机无影响）=====
  // 浏览器直连平台 CDN 会被 CORS/防盗链拦；本地 serve_h5.cjs 起 /__p 反向代理绕过之。
  // ★ 2026-10-26：激活条件放宽——URL 带 ?devproxy=1 **或** 当前是 8099 预览服务
  //   （http + 端口 8099）都自动启用。用户从首页导航/刷新丢 query 不再踩
  //   「WebView直连: 网络错误（CORS/防盗链）」坑。APK（file:// / capacitor://）与
  //   生产环境永远为空串，走原生通道。
  var DEV_PROXY = '';
  (function () {
    if (typeof location === 'undefined') return;
    var isQuery = /[?&]devproxy=1\b/.test(location.search);
    var isH5Preview = location.protocol === 'http:' && location.port === '8099';
    if (isQuery || isH5Preview) DEV_PROXY = location.protocol + '//' + location.host + '/__p/?u=';
  })();
  function prox(u) { return DEV_PROXY ? DEV_PROXY + encodeURIComponent(u) : u; }

  // ===== SuperSplat CDN（多源容错，与后端同源）=====
  // ★ 2026-10-24 实测：CloudFront 仍存活，且**不带任何自定义头也是 200**（CORS 开放），
  //   手机 WebView fetch/XHR 可直接拿，不再依赖 CapacitorHttp 设 Referer。b-cdn 已死；
  //   S3 只托管分享页封面不存模型数据（探测用 meta.json，故置末位兜底）。
  var SP_CDNS = [
    'https://d28zzqy0iyovbz.cloudfront.net',
    'https://supersplat-cdn.b-cdn.net',
    'https://s3-eu-west-1.amazonaws.com/images.playcanvas.com/splat',
  ];
  var SP_VERSIONS = [3, 2, 1, 4, 5, 6, 7, 8];   // 版本外循环、CDN 内循环（与后端 _pick_cdn 一致）

  // ===== 知天下 =====
  var EG_API_BASE = 'https://model-api.explorerglobal.cn';   // 公开详情接口（免登录）
  // 详情 API 用（OSS 不校验此 Referer，仅作 UA 拟真）
  var EG_API_HEADERS = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36', 'Accept': 'application/json, */*' };
  // .sog 文件 OSS 有 Referer 白名单：只认 https://3d.explorerglobal.cn/（www 都不行）。
  // ⚠ 浏览器里 Referer 是「禁止头」改不了（会自动带页面来源→403），故真机必须走原生通道设此头。
  // ★ 2026-10-25（借鉴后端 EG_HEADERS）：后端下载知天下 .sog 只带 UA+Accept，**不需要 Referer**；
  //   且 XHR 本来也发不出 Referer（浏览器禁止头），带上属无效且会误导排查。去掉。
  var EG_FILE_HEADERS = Object.assign({}, EG_API_HEADERS);

  // ===== SuperSplat =====
  // CDN 防盗链：必须带 Referer/Origin=https://superspl.at/，否则 403（与后端 CDN_HEADERS 一致）。
  var SP_HEADERS = {
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    'Referer': 'https://superspl.at/',
    'Accept': '*/*',
    'Origin': 'https://superspl.at',
  };

  // ---------- 传输层（双通道） ----------
  // ★ 关键：WebView 的 fetch/XHR 受**浏览器同源策略(CORS)** 限制。实测两个平台 CDN 都不返回
  //   Access-Control-Allow-Origin 头 → 纯 WebView 直连会被拦截、真机下不动。
  //   ⇒ 在有 Capacitor 原生环境时走 **CapacitorHttp**（原生 OkHttp/NSURLSession 发请求，不受 WebView CORS 限制），
  //     仍是「手机直连平台 CDN，零后端 / 零 Token」。无原生环境（纯浏览器 / H5 自检）回退 XHR（需页面注入 ACAO）。
  function hasNativeHttp() {
    return !!(global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.Http);
  }

  // XHR 兜底（浏览器 / H5 自检用）：真实字节进度 + 可取消。headers 仅设非禁止头（Referer/Origin 浏览器忽略）。
  function xhrGet(url, wantBlob, onProgress, isCancelled, headers) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = wantBlob ? 'blob' : 'arraybuffer';
      // 防盗链：Referer/Origin 是「禁止头」，浏览器会忽略这里的设置并改用页面来源；
      // 真机请走原生通道（CapacitorHttp）由原生层设对 Referer。H5 自检由路由代理重写 Referer 模拟。
      Object.keys(headers || {}).forEach(function (k) {
        var lk = k.toLowerCase();
        // 浏览器禁止脚本设置这些头（UA/Referer/Origin 等），忽略以免控制台报错；原生通道由原生层设置。
        if (lk === 'referer' || lk === 'origin' || lk === 'user-agent' || lk.indexOf('sec-') === 0) return;
        try { xhr.setRequestHeader(k, headers[k]); } catch (e) {}
      });
      xhr.onprogress = function (e) {
        if (e.lengthComputable) onProgress(e.loaded, e.total);
        else if (e.loaded) onProgress(e.loaded, 0);
      };
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(wantBlob ? xhr.response : new Uint8Array(xhr.response));
        } else {
          reject(new Error('HTTP ' + xhr.status));
        }
      };
      xhr.onerror = function () { reject(new Error('网络错误（可能被 CORS/防盗链拦截，可改用原生通道）')); };
      xhr.onabort = function () { reject(new Error('已取消')); };
      var timer = setInterval(function () { if (isCancelled()) { clearInterval(timer); xhr.abort(); } }, 300);
      xhr.addEventListener('loadend', function () { clearInterval(timer); });
      xhr.send();
    });
  }

  // ★ 2026-10-24：CapacitorHttp 原生层对部分响应（如 401 + 空 body）会抛裸 NullPointerException，
  //   掩盖真实状态码。统一转可读错误；401/403 单独映射为"接口要求鉴权"提示
  //   （2026-10-24 实测：知天下详情 API 与 SuperSplat 新分享均已返回 401 NOT_AUTHORIZED——
  //    两平台的免登录直连时代结束，这是平台侧收紧，非本端代码问题）。
  function friendlyHttpError(status) {
    if (status === 401 || status === 403) return 'HTTP ' + status + '（接口拒绝：可能需特定 Referer 或资源已不可用）';
    return 'HTTP ' + status;
  }
  function normalizeNativeError(e) {
    var m = (e && e.message) || String(e);
    if (/NullPointer/i.test(m)) return new Error('原生请求通道(CapacitorHttp)崩溃：建议改用其他 CDN 或稍后重试');
    if (/^HTTP \d+$/.test(m)) return new Error(friendlyHttpError(parseInt(m.slice(5), 10)));
    return e;
  }

  // 取文本：WebView fetch 优先（CORS 已验证开放），失败再回退 CapacitorHttp（原生层能设 Referer 等头）。
  function webGetText(url, headers) {
    return fetch(prox(url), { headers: headers || {} }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).catch(function (e) {
      if (e && /^HTTP \d+$/.test(e.message)) throw e;   // 真实 HTTP 状态：不回退，直接暴露
      throw new Error('网络错误（CORS/防盗链拦截）');
    });
  }
  function capGetText(url, headers) {
    return global.Capacitor.Plugins.Http.get({ url: url, headers: headers || {}, responseType: 'text' })
      .then(function (r) { if (r.status >= 200 && r.status < 300) return r.data; throw new Error('HTTP ' + r.status); })
      .catch(function (e) { throw normalizeNativeError(e); });
  }
  function httpText(url, headers) {
    return webGetText(url, headers).catch(function (e) {
      if (hasNativeHttp()) return capGetText(url, headers);
      throw e;
    });
  }

  // 取二进制（知天下 .sog 单文件 / SuperSplat .webp 分片）
  //   wantBlob=true → resolve(Blob)；false → resolve(Uint8Array)（需逐字节 CRC32）
  //   WebView XHR 优先（带真实字节进度），失败回退 CapacitorHttp（原生设头）。
  function webGetBinary(url, wantBlob, onProgress, isCancelled, hdrs) {
    return xhrGet(prox(url), wantBlob, onProgress, isCancelled, hdrs);
  }
  // ★ 2026-10-25（借鉴后端 _eg_download_file 的 Range 续传）：CapacitorHttp 一次性拉整文件时，
  //   桥接层要把整个响应转成 base64 字符串（40MB→约 53MB 字符串），真机直接 NPE/爆内存崩溃——
  //   这正是「知天下下载报 原生请求通道崩溃」的根因。改为按 4MB 分块 Range 请求再拼接：
  //   每块 base64 仅约 5MB，稳定不崩；后端也是用 Range 断点续传（OSS 支持 Range，返回 206）。
  function capGetBinary(url, wantBlob, onProgress, isCancelled, hdrs) {
    var Http = global.Capacitor.Plugins.Http;
    var CHUNK = 4 * 1024 * 1024;
    function b64ToU8(b64) {
      var bin = atob(b64), n = bin.length, u8 = new Uint8Array(n);
      for (var i = 0; i < n; i++) u8[i] = bin.charCodeAt(i);
      return u8;
    }
    function hget(r, name) {
      var h = (r && r.headers) || {};
      return h[name] || h[name.toLowerCase()] || '';
    }
    function done(parts, total) {
      var len = 0, i;
      for (i = 0; i < parts.length; i++) len += parts[i].length;
      var out = new Uint8Array(len), off = 0;
      for (i = 0; i < parts.length; i++) { out.set(parts[i], off); off += parts[i].length; }
      // ★ 2026-10-25 完整性校验：对齐后端原子写。分块拼接错位/服务器截断会产出损坏 zip，
      //   引擎 SogBundleParser 静默 "meta.json not found" → count=0 黑屏且零报错。现显式报错。
      if (total && len !== total) {
        throw new Error('下载不完整：收到 ' + len + ' / ' + total + ' 字节（分块拼接错位或服务器截断，模型将损坏黑屏）');
      }
      if (onProgress) onProgress(len, total || len);
      return wantBlob ? new Blob([out]) : out;
    }
    // 首块：bytes=0-(CHUNK-1)，据此判断服务端是否支持 Range
    // ★ 2026-10-25 防 NPE 崩溃：先发 1KB Range 探测，确认服务端是否支持 Range 分块。
    //   若返回非 206（忽略 Range、返回全量），原生桥基于 base64 转换大字符串会 NPE 崩溃 ⇒
    //   提前报错、绝不拉全量。阿里 OSS 等支持 Range 时走 206 正常分块。
    var probeH = Object.assign({}, hdrs, { 'Range': 'bytes=0-1023' });
    return Http.get({ url: url, headers: probeH, responseType: 'blob' }).then(function (pr) {
      if (pr.status !== 206) {
        throw new Error('CDN 不支持 Range 分块（返回 ' + pr.status + ' 全量），原生大文件下载不可用，改走后端通道或换源');
      }
      // 206：支持分块，丢弃 1KB 探测块，进入正式 4MB 循环
      var firstH = Object.assign({}, hdrs, { 'Range': 'bytes=0-' + (CHUNK - 1) });
      return Http.get({ url: url, headers: firstH, responseType: 'blob' }).then(function (r) {
        if (!(r.status >= 200 && r.status < 300)) throw new Error('HTTP ' + r.status);
        var u8 = b64ToU8(r.data);
        // 208/200：服务端忽略了 Range（小文件或未开启），且已返回完整内容 ⇒ 直接用
        if (r.status === 200) return done([u8], u8.length);
      // 206：支持分块续传
      var total = 0;
      var m = /\/\s*(\d+)/.exec(hget(r, 'Content-Range'));
      if (m) total = parseInt(m[1], 10);
      var parts = [u8], received = u8.length;
      if (onProgress) onProgress(received, total);
      function loop() {
        if (total && received >= total) return Promise.resolve();
        if (isCancelled && isCancelled()) return Promise.reject(new Error('已取消'));
        var h = Object.assign({}, hdrs, { 'Range': 'bytes=' + received + '-' });
        return Http.get({ url: url, headers: h, responseType: 'blob' }).then(function (r2) {
          if (r2.status === 416) return;                 // 超出范围 = 已取完
          if (r2.status !== 206) {                        // 服务端不再配合 Range ⇒ 停止（保留已取部分）
            if (r2.status === 200) return;
            throw new Error('HTTP ' + r2.status);
          }
          var p = b64ToU8(r2.data);
          if (!p.length) return;
          parts.push(p); received += p.length;
          if (onProgress) onProgress(received, total);
          return loop();
        });
      }
      return loop().then(function () { return done(parts, total); });
      });
    }).catch(function (e) { throw normalizeNativeError(e); });
  }
  // ★ 2026-10-25 破局：Capacitor 官方的大文件下载正道 —— 原生流式写文件 + convertFileSrc 本地 URL 读回。
  //   彻底绕开两个死结：① WebView CORS（XHR 拿不到无跨域头 CDN 的响应）
  //                     ② JS 桥接 base64（40MB 撑爆 CapacitorHttp 原生层 NPE）。
  //   知天下 OSS 恰恰是「无 Access-Control-Allow-Origin + 大文件」，此路是手机端唯一可行的直连方案。
  function nativeDownloadBinary(url, wantBlob, hdrs, onProgress) {
    var Cap = global.Capacitor;
    var FS = Cap && Cap.Plugins && Cap.Plugins.Filesystem;
    if (!FS || !FS.downloadFile) return Promise.reject(new Error('原生下载能力不可用'));
    var name = 'grab_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8) + '.bin';
    // ★ 真实进度：Filesystem 的 progress 事件（bytes / contentLength）⇒ 原生下载也能给出百分比
    var pl = null;
    try {
      if (FS.addListener && onProgress) {
        pl = FS.addListener('progress', function (p) {
          try { if (p && p.contentLength > 0) onProgress(p.bytes || 0, p.contentLength); } catch (e) {}
        });
      }
    } catch (e) { /* 老版本无 progress 事件：静默降级为"下载中…" */ }
    function cleanup() { try { Promise.resolve(pl).then(function (h) { if (h && h.remove) h.remove(); }); } catch (e) {} }
    return FS.downloadFile({ url: url, path: name, directory: 'CACHE', headers: hdrs || {}, progress: true, recursive: true })
      .then(function () {
        return (FS.getUri ? FS.getUri({ path: name, directory: 'CACHE' }) : Promise.reject(new Error('no getUri')))
          .then(function (u) { return u && u.uri; });
      })
      .then(function (uri) {
        if (!uri || !Cap.convertFileSrc) throw new Error('无法生成本地文件 URL');
        var fileUrl = Cap.convertFileSrc(uri);   // file:// → http://localhost/_capacitor_file_/…（同源、无 CORS）
        return fetch(fileUrl).then(function (resp) {
          if (!resp.ok) throw new Error('本地读取失败 HTTP ' + resp.status);
          return resp.blob();
        }).then(function (b) {
          if (wantBlob) return b;
          return b.arrayBuffer().then(function (ab) { return new Uint8Array(ab); });
        });
      })
      .then(function (r) { cleanup(); return r; }, function (err) { cleanup(); throw err; });
  }
  function httpBinary(url, wantBlob, onProgress, isCancelled, headers) {
    var hdrs = headers || {};
    var webErr = null;
    return webGetBinary(url, wantBlob, onProgress, isCancelled, hdrs).catch(function (e) {
      webErr = e;
      // ① 原生流式下载：不经 base64、不受 CORS 限制（知天下这类无跨域头 CDN 的正解）
      var e1msg = null;
      var tryNative = nativeDownloadBinary(url, wantBlob, hdrs, onProgress).catch(function (e1) {
        e1msg = (e1 && e1.message) || String(e1);
        // ② 最后兜底：CapacitorHttp 分块（仅支持 Range 的文件；不支持则提前报错，不拉全量）
        if (hasNativeHttp()) return capGetBinary(url, wantBlob, onProgress, isCancelled, hdrs);
        throw e1;
      });
      return tryNative.catch(function (e2) {
        // ★ 2026-10-25：三级通道各自的失败原因全部保留，不再吞掉原生流式(FS)错误
        var seg = [];
        if (e1msg) seg.push('原生流式(FS): ' + e1msg);
        if (e2 && e2.message) seg.push('原生Http(Range): ' + e2.message);
        seg.push('WebView直连: ' + ((webErr && webErr.message) || webErr || '无'));
        throw new Error('下载失败 — ' + seg.join('；'));
      });
    });
  }

  // ★ 2026-10-27（用户定稿「抓取只抓取、不转换」）：.sog 打包能力已迁入 convert-local.js
  //   （window.LocalConvert.buildSog），本模块不再持有 ZIP 写入器。
  // ---------- 知天下 ----------
  function egFetchDetail(modelId) {
    return httpText(prox(EG_API_BASE + '/api/public/models/' + encodeURIComponent(modelId)), EG_API_HEADERS)
      .then(function (txt) { return JSON.parse(txt); })
      .then(function (j) {
        if (!j || !j.succ || !j.data) throw new Error('详情接口返回异常（模型不存在或未公开）');
        return j.data;
      });
  }

  function egPickSog(detail) {
    var ready = detail.ready_files || [];
    for (var i = 0; i < ready.length; i++) {
      var rf = ready[i];
      if (rf.kind === 'sog' && rf.status === 'done' && rf.url) return rf;
    }
    if (typeof detail.url === 'string' && detail.url.slice(-4) === '.sog') {
      return { url: detail.url, kind: 'sog', status: 'done' };
    }
    return null;
  }

  function egNoSogMessage(detail) {
    var hasLod = (detail.ready_files || []).some(function (rf) {
      return (rf.kind === 'playcanvas_lod' || rf.kind === 'lod') && rf.status === 'done';
    });
    return hasLod
      ? '该模型仅提供 LOD 八叉树格式，暂不支持手机端下载（公开接口不下发逐瓦片签名）'
      : '该知天下模型尚未生成 SOG 格式，暂不支持下载（需平台先完成转码）';
  }

  function egPreview(modelId) {
    return egFetchDetail(modelId).then(function (d) {
      var sog = egPickSog(d);
      return {
        ok: !!sog,
        platform: 'explorerglobal',
        title: d.name || modelId,
        sizeMb: d.splat_size || 0,
        // ★ 2026-10-26（用户定稿）：解析卡直接展示格式与创建时间——产物格式固定 SOG
        //   （知天下 .sog 直链）；创建时间多候选透传详情 API 字段，取不到则 UI 不显示。
        format: 'SOG · 高斯泼溅',
        createdAt: d.created_at || d.createTime || d.create_time || d.updated_at || d.update_time || '',
        coverUrl: d.cover_image || d.cover_video || '',
        message: sog ? '' : egNoSogMessage(d),
      };
    });
  }

  function grabEg(o) {
    o.onStage('获取知天下模型详情…', 2);
    return egFetchDetail(o.modelId).then(function (detail) {
      var sog = egPickSog(detail);
      if (!sog) throw new Error(egNoSogMessage(detail));
      var title = detail.name || o.modelId;
      var sizeMb = detail.splat_size || 0;
      o.onStage('下载 ' + title + (sizeMb ? '（约' + Math.round(sizeMb) + 'MB）' : '') + '…', 5);
      // ★ 2026-10-25 修 bug：原来写 httpBinary(prox(sog.url), …)，而 httpBinary 内部又会 prox()，
      //   导致 URL 被双重代理包裹（配了 devproxy 时会拼出无效地址）。此处传原始 URL 即可。
      return httpBinary(sog.url, true, function (loaded, total) {
        o.onProgress(loaded, total || (sizeMb * 1048576) || 0);
      }, o.isCancelled, EG_FILE_HEADERS).then(function (blob) {
        return { blob: blob, title: title, sizeMb: sizeMb || (blob.size / 1048576) };
      });
    });
  }

  // ---------- SuperSplat ----------
  function spFetchMeta(url) {
    return httpText(prox(url), SP_HEADERS).then(function (t) {
      return { raw: t, meta: JSON.parse(t) };
    });
  }

  /** 并行探测全部 版本×CDN 的 meta.json，按探测序列取第一个命中；
   *  全失败时再探 lod-meta.json 区分「仅 LOD」与「不存在」（与后端语义一致）。 */
  function spProbe(modelId) {
    var seq = [];
    SP_VERSIONS.forEach(function (v) {
      SP_CDNS.forEach(function (c) { seq.push({ v: v, c: c }); });
    });
    var id = encodeURIComponent(modelId);
    var metaReq = seq.map(function (s) {
      return spFetchMeta(s.c + '/' + id + '/v' + s.v + '/meta.json')
        .then(function (hit) { return { hit: s, raw: hit.raw, meta: hit.meta }; })
        .catch(function () { return null; });
    });
    return Promise.all(metaReq).then(function (results) {
      for (var i = 0; i < results.length; i++) {
        if (results[i]) return results[i];
      }
      var lodReq = seq.map(function (s) {
        return fetch(s.c + '/' + id + '/v' + s.v + '/lod-meta.json')
          .then(function (r) { return r.ok ? r.text() : null; })
          .catch(function () { return null; });
      });
      return Promise.all(lodReq).then(function (lods) {
        for (var k = 0; k < lods.length; k++) {
          if (lods[k]) {
            // ★ 2026-10-26：探到 LOD 八叉树清单 → 支持整包抓取入库（不再拒绝）。
            //   lod-meta.json 含完整 filenames 清单，引擎 GSplatOctreeParser 同源格式
            //   （SuperSplat 即 playcanvas 生态，与后台 converted 目录同构）。
            return { lod: true, hit: seq[k], lodRaw: lods[k] };
          }
        }
        throw new Error('所有 CDN/版本均不可达。常见原因：① 模型未公开/已删除；' +
          '② SuperSplat 已改版——新版「/scene/」分享的数据接口需登录鉴权，纯前端直连暂不可用' +
          '（可在电脑端打开链接导出 .sog 后导入手机）；③ 网络被拦截');
      });
    });
  }

  /** 从 meta.json 结构推导分片列表（后端 _infer_files_from_meta 的移植，兼容 v1/v2/v3） */
  function spInferFiles(meta) {
    var files = {};
    var v2Map = {
      means: ['means_l.webp', 'means_u.webp'],
      quats: ['quats.webp'],
      scales: ['scales.webp'],
    };
    Object.keys(v2Map).forEach(function (key) {
      if (key in meta) v2Map[key].forEach(function (fn) { files[fn] = 1; });
    });
    if ('colors' in meta) files['colors.webp'] = 1;
    if ('opacities' in meta) files['opacities.webp'] = 1;
    if ('sh' in meta || Object.keys(meta).some(function (k) { return k.indexOf('sh') === 0; })) {
      files['sh0.webp'] = 1;
    }
    if (meta.shN && typeof meta.shN === 'object' && Array.isArray(meta.shN.files)) {
      meta.shN.files.forEach(function (f) {
        if (typeof f === 'string' && /\.webp$/.test(f)) files[f] = 1;
      });
    }
    ['covariances', 'normals', 'features'].forEach(function (a) {
      if (a in meta) files[a + '.webp'] = 1;
    });
    if (Array.isArray(meta.files)) {
      meta.files.forEach(function (f) {
        if (typeof f === 'string' && /\.webp$/.test(f) && f !== 'meta.json') files[f] = 1;
      });
    }
    var out = Object.keys(files);
    if (!out.length) {
      // 兜底候选（与后端一致）
      out = ['means_l.webp', 'means_u.webp', 'quats.webp', 'scales.webp', 'sh0.webp',
        'colors.webp', 'opacities.webp', 'splat.webp', 'covariances.webp', 'normals.webp', 'features.webp'];
    }
    return out.sort();
  }

  /** SuperSplat LOD 八叉树整包抓取（2026-10-26 新支持）：下载 lod-meta.json + 其 filenames
   *  清单全部瓦片 → 组装文件集，调用方走 __wbLodImport.importFromFiles 直接入库，
   *  viewer octree 流式播放。与后台 converted 目录同构（lod-meta.json 在包根、瓦片相对路径平级）。 */
  function grabSpLod(o, hit) {
    var cdn = hit.hit.c, version = hit.hit.v;
    var base = cdn + '/' + encodeURIComponent(o.modelId) + '/v' + version + '/';
    var meta;
    try { meta = JSON.parse(hit.lodRaw); } catch (e) { throw new Error('lod-meta.json 解析失败：' + e.message); }
    if (!Array.isArray(meta.filenames) || !meta.filenames.length) throw new Error('lod-meta.json 无 filenames 清单，无法整包下载');
    var title = meta.name || o.modelId || 'LOD 包';
    var files = [{ name: 'lod-meta.json', data: new TextEncoder().encode(hit.lodRaw) }];
    var total = meta.filenames.length, done = 0, bytes = 0;
    o.onStage('LOD 八叉树：' + total + ' 个瓦片，开始整包下载…', 5);
    function next(i) {
      if (i >= total) return Promise.resolve({ lodFiles: files, title: title, sizeMb: bytes / 1048576 });
      var rel = meta.filenames[i], tries = 0;
      function attempt() {
        tries++;
        return httpBinary(prox(base + rel), false, function (loaded) {
          o.onProgress(bytes + loaded, 0);
        }, o.isCancelled, SP_HEADERS).then(function (u8) {
          files.push({ name: rel, data: u8 });
          bytes += u8.length; done++;
          o.onStage('瓦片 ' + done + '/' + total + '（' + (bytes / 1048576).toFixed(1) + 'MB）',
            5 + Math.round(done / total * 90));
          return next(i + 1);
        }, function (err) {
          if (o.isCancelled()) throw err;           // 取消不重试
          if (tries < 3) return attempt();          // 瓦片级 3 次重试
          throw new Error('瓦片 ' + rel + ' 下载失败：' + err.message);
        });
      }
      return attempt();
    }
    return next(0);
  }

  /** 从 meta.json 声明推导分片集合（引擎 SogParser 实际会请求的集合），保证「抓什么存什么」。
   *  ★ 2026-10-27（用户定稿「抓取只抓取、不转换」）：优先用 meta 自己的
   *    means/scales/quats/sh0/shN.files（与引擎解析口径完全一致），避免 spInferFiles 硬编码名
   *    与 meta 声明不符 → 入库名对不上 → 渲染 404。极简 meta 才回退启发式。 */
  function spRawFiles(meta) {
    var set = {};
    ['means', 'scales', 'quats', 'sh0', 'shN'].forEach(function (k) {
      var v = meta[k];
      if (v && Array.isArray(v.files)) v.files.forEach(function (f) { if (/\.webp$/.test(f)) set[f] = 1; });
    });
    if (Array.isArray(meta.files)) meta.files.forEach(function (f) { if (/\.webp$/.test(f)) set[f] = 1; });
    if (typeof meta.splat === 'string' && /\.webp$/.test(meta.splat)) set[meta.splat] = 1;
    var out = Object.keys(set);
    if (!out.length) out = spInferFiles(meta);
    return out.sort();
  }

  // ---------- SuperSplat 单模型抓取：原样下载松散 meta.json + webp 集合，不做 .sog 重打包 ----------
  //  ★ 2026-10-27（用户定稿「抓取只抓取、不转换；转换有专门的功能」）：
  //    原实现把 webp 分片在手机端本地 zip 成 .sog（等于重做了后端转换的事），既越界又易引入
  //    文件名错位黑屏。现改为：把 meta.json + webp 以「松散资源集合」原样入库（与 LOD 抓取同源
  //    的逐条目存储），viewer 经 SogParser 按 meta.json URL 相对解析兄弟 webp 直接渲染。
  function grabSp(o) {
    o.onStage('探测 SuperSplat CDN…', 2);
    return spProbe(o.modelId).then(function (hit) {
      if (hit.lod) return grabSpLod(o, hit);      // ★ LOD 八叉树整包（松散集合入库，原样）
      var cdn = hit.hit.c, version = hit.hit.v;   // spProbe 返回结构为 { hit:{v,c}, raw, meta }
      var files = spRawFiles(hit.meta);
      if (!files.length) throw new Error('未能从 meta.json 推导分片列表');
      var base = cdn + '/' + encodeURIComponent(o.modelId) + '/v' + version + '/';
      // 松散集合：meta.json 文本 + 各 webp 分片，结构即 SuperSplat 原生形态，引擎零转换直读
      var collected = [{ name: 'meta.json', data: new TextEncoder().encode(hit.raw) }];
      var total = files.length, done = 0, bytesDone = 0;
      o.onStage('发现 ' + total + ' 个分片，开始直连下载（原样保存，不打包）…', 5);

      function next(i) {
        if (i >= total) {
          o.onStage('✅ 资源集合就绪（' + (bytesDone / 1048576).toFixed(1) + 'MB，松散保存，未打包）', 100);
          return {
            rawFiles: collected,
            title: hit.meta.name || o.modelId,
            sizeMb: bytesDone / 1048576,
          };
        }
        var tries = 0;
        function attempt() {
          tries++;
          return httpBinary(prox(base + files[i]), false, function (loaded) {
            o.onProgress(bytesDone + loaded, 0);
          }, o.isCancelled, SP_HEADERS).then(function (u8) {
            collected.push({ name: files[i], data: u8 });
            bytesDone += u8.length;
            done++;
            o.onStage('分片 ' + done + '/' + total + '（' + (bytesDone / 1048576).toFixed(1) + 'MB）',
              5 + Math.round(done / total * 88));
            return next(i + 1);
          }, function (err) {
            if (o.isCancelled()) throw err;          // 取消不重试
            if (tries < 3) return attempt();          // 分片级 3 次重试
            throw new Error('分片 ' + files[i] + ' 下载失败：' + err.message);
          });
        }
        return attempt();
      }
      return next(0);
    });
  }

  function spPreview(modelId) {
    return spProbe(modelId).then(function (hit) {
      if (hit.lod) {
        // ★ 2026-10-26：LOD 八叉树场景可整包抓取入库（原先报"暂不支持"）
        var lm = {};
        try { lm = JSON.parse(hit.lodRaw); } catch (e) {}
        return {
          ok: true,
          platform: 'supersplat',
          title: lm.name || modelId,
          version: hit.hit.v,
          shardCount: (lm.filenames || []).length,
          sizeMb: 0,
          message: 'LOD 八叉树格式 · 整包下载后自动入库（octree 流式播放）',
        };
      }
      var files = spInferFiles(hit.meta);
      return {
        ok: true,
        platform: 'supersplat',
        title: hit.meta.name || modelId,
        version: hit.version,
        shardCount: files.length,
        sizeMb: 0,        // 分片总大小需逐个请求才能得知，解析阶段不预知
        message: '',
      };
    });
  }

  // ---------- 对外 API（手机端独立直连，零后端 / 零 Admin Token） ----------
  global.PlatformGrab = {
    /** 解析预览：PlatformGrab.preview(platform, modelId) → {ok,title,sizeMb,coverUrl,version,shardCount,message} */
    preview: function (platform, modelId) {
      return platform === 'explorerglobal' ? egPreview(modelId) : spPreview(modelId);
    },
    /** 抓取：PlatformGrab.grab({platform, modelId, title?, onStage(msg,pct), onProgress(loaded,total), isCancelled()})
     *  → Promise<{blob, title, sizeMb}>（知天下 .sog / SuperSplat 本地打包 .sog，均单文件） */
    grab: function (o) {
      return o.platform === 'explorerglobal' ? grabEg(o) : grabSp(o);
    },
  };
})(window);
