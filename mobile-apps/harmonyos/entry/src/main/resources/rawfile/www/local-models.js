/**
 * 手机端「本地模型目录」—— 单一真源（2026-10-12 制作页简化）
 *
 * 解决什么问题：
 *   此前「本地模型预览」用的是 blob URL，关页即失；抓取下来的模型也无处安放。
 *   本模块把模型**持久化**到 IndexedDB，并在 localStorage 留一份轻量索引，
 *   使首页（index.html）网格能直接列出、离线可看。
 *
 * 为什么是 IndexedDB + localStorage 双写：
 *   - IndexedDB 存 blob（数百 MB 也不塞爆内存，且持久化）；
 *   - localStorage 存**索引元数据**（不含 blob）：首页渲染列表不必开库、
 *     不必把 blob 读进内存（getAll() 会把所有 blob 拉进内存 —— 手机直接 OOM）。
 *   两者不一致时以 localStorage 索引为准做展示，缺 blob 时取用会明确报错。
 *
 * ⚠ 约定：
 *   - id 必须稳定可复现（如 `eg:4xd0d792`），重复抓取=覆盖，不产生副本。
 *   - 调用方负责 revokeObjectURL；本模块不持有 URL 引用。
 *   - IndexedDB 不可用（隐私模式/配额）时降级为内存存储，并置 persistent=false，
 *     由 UI 明确提示"仅本次会话可用"，不静默失败。
 */
(function () {
  'use strict';

  var DB_NAME = 'web3d_local_models';
  var DB_VER = 1;
  var STORE = 'models';
  var LS_KEY = 'web3d_local_models_index';
  var MAX_SINGLE_BYTES = 300 * 1024 * 1024; // 单模型上限 300MB

  var memStore = Object.create(null); // IndexedDB 不可用时的兜底
  var persistent = true;

  /* ────────── IndexedDB 基础设施 ────────── */

  function openDB() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') { reject(new Error('no-idb')); return; }
      var req;
      try { req = indexedDB.open(DB_NAME, DB_VER); }
      catch (e) { reject(e); return; }
      req.onupgradeneeded = function () {
        var db = req.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'id' });
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('open-failed')); };
      req.onblocked = function () { reject(new Error('open-blocked')); };
    });
  }

  /** 统一事务封装：fn(store) 返回 request，事务完成后 resolve(request.result) */
  function tx(mode, fn) {
    return openDB().then(function (db) {
      return new Promise(function (resolve, reject) {
        var t;
        try { t = db.transaction(STORE, mode); }
        catch (e) { reject(e); return; }
        var req = fn(t.objectStore(STORE));
        t.oncomplete = function () { resolve(req && 'result' in req ? req.result : undefined); };
        t.onerror = function () { reject(t.error || new Error('tx-error')); };
        t.onabort = function () { reject(t.error || new Error('tx-abort')); };
      });
    });
  }

  /* ────────── localStorage 索引 ────────── */

  function readIndex() {
    try {
      var v = JSON.parse(localStorage.getItem(LS_KEY) || '[]');
      return Array.isArray(v) ? v : [];
    } catch (e) { return []; }
  }
  function writeIndex(arr) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(arr)); } catch (e) {}
  }
  function metaOf(rec) {
    return {
      id: rec.id, name: rec.name, format: rec.format, ext: rec.ext,
      size: rec.size, cover: rec.cover || '', platform: rec.platform || '',
      addedAt: rec.addedAt || 0,
    };
  }
  function upsertIndex(meta) {
    var arr = readIndex().filter(function (m) { return m.id !== meta.id; });
    arr.unshift(meta);                       // 新抓的排最前
    writeIndex(arr);
  }

  /* ────────── 对外 API ────────── */

  var LocalModels = {
    MAX_SINGLE_BYTES: MAX_SINGLE_BYTES,

    /** IndexedDB 是否真的可用（false ⇒ 仅内存兜底，关页即失） */
    isPersistent: function () { return persistent; },

    /** 列表（轻量元数据，不含 blob） */
    list: function () {
      return Promise.resolve(readIndex().slice());
    },

    /** 取单条记录（含 blob） */
    get: function (id) {
      if (!persistent) return Promise.resolve(memStore[id] || null);
      return tx('readonly', function (s) { return s.get(id); })
        .then(function (rec) { return rec || null; })
        .catch(function () { return memStore[id] || null; });
    },

    /**
     * 保存模型
     * @param {{id,name,format,ext,size,cover,platform,blob}} rec  blob: Blob
     */
    save: function (rec) {
      if (!rec || !rec.id || !rec.blob) return Promise.reject(new Error('缺少 id 或 blob'));
      if (rec.size && rec.size > MAX_SINGLE_BYTES) {
        return Promise.reject(new Error('模型超过 ' + Math.round(MAX_SINGLE_BYTES / 1048576) + 'MB 上限，建议改用「上传云端」'));
      }
      var full = {
        id: rec.id,
        name: rec.name || rec.id,
        format: rec.format || '',
        ext: rec.ext || '',
        size: rec.size || (rec.blob && rec.blob.size) || 0,
        cover: rec.cover || '',
        platform: rec.platform || '',
        addedAt: Date.now(),
        blob: rec.blob,
      };
      var write = persistent
        ? tx('readwrite', function (s) { return s.put(full); })
        : Promise.resolve();
      return write
        .catch(function (e) {
          // 库写失败 → 降级内存，并让 UI 知道不持久
          persistent = false;
          memStore[full.id] = full;
          throw e;
        })
        .then(function () {
          if (!persistent) memStore[full.id] = full;
          upsertIndex(metaOf(full));
          return metaOf(full);
        });
    },

    /** 删除 */
    remove: function (id) {
      var write = persistent
        ? tx('readwrite', function (s) { return s.delete(id); })
        : Promise.resolve();
      return write
        .catch(function () { return null; })
        .then(function () {
          delete memStore[id];
          writeIndex(readIndex().filter(function (m) { return m.id !== id; }));
        });
    },

    /** 清空 */
    clear: function () {
      var write = persistent
        ? tx('readwrite', function (s) { return s.clear(); })
        : Promise.resolve();
      return write.catch(function () { return null; }).then(function () {
        memStore = Object.create(null);
        writeIndex([]);
      });
    },

    /** 取可直接喂给 viewer 的 blob URL（调用方负责 revokeObjectURL） */
    objectUrl: function (id) {
      return LocalModels.get(id).then(function (rec) {
        if (!rec || !rec.blob) throw new Error('本地模型不存在或已损坏：' + id);
        return { url: URL.createObjectURL(rec.blob), rec: rec };
      });
    },

    /**
     * 更新封面（首帧自动截图 / 平台封面下载后写入）
     * ★ 封面闭环的关键一环：viewer 渲染成功后把画面写回，网格卡片与下次打开的海报即用真图。
     * @param {string} id 模型 id（稳定可复现）
     * @param {string} dataURL JPEG dataURL（调用方已压缩，建议 ≤ 512px 宽、<200KB）
     */
    setCover: function (id, dataURL) {
      if (!id || !dataURL) return Promise.reject(new Error('setCover 缺参'));
      return LocalModels.get(id).then(function (rec) {
        if (!rec) throw new Error('本地模型不存在：' + id);
        rec.cover = dataURL;
        var write = persistent
          ? tx('readwrite', function (s) { return s.put(rec); })
          : Promise.resolve();
        return write.catch(function (e) {
          if (!persistent) memStore[id] = rec;
          throw e;
        }).then(function () {
          if (!persistent) memStore[id] = rec;
          upsertIndex(metaOf(rec));
          return metaOf(rec);
        });
      });
    },

    /** 存储余量提示（不保证所有浏览器都有） */
    estimate: function () {
      if (!navigator.storage || !navigator.storage.estimate) return Promise.resolve(null);
      return navigator.storage.estimate().catch(function () { return null; });
    },

    /** 人类可读体积 */
    fmtSize: function (n) {
      if (!n) return '0MB';
      if (n < 1048576) return Math.max(1, Math.round(n / 1024)) + 'KB';
      return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + 'MB';
    },
  };

  // 启动即探一次可用性：不可用就把 persistent 置 false，UI 可据此提示
  openDB().catch(function () { persistent = false; });

  window.LocalModels = LocalModels;
})();
