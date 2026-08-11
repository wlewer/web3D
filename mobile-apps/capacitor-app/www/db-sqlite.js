/*
 * db-sqlite.js — 手机端本地 SQLite 离线优先存储层
 * --------------------------------------------------
 * 目标：海报/镜头、模型列表缓存落本地 SQLite（@capacitor-community/sqlite），
 *       做到「离线优先 + 重装更新(adn install -r)不丢」。
 *
 * 分层策略（每个读写方法内部）：
 *   1. 原生插件可用  → 读写 SQLite（本地真库，survives adb install -r）
 *   2. 原生不可用/出错 → 自动回退 localStorage（开发/Playwright E2E/纯浏览器）
 *   * 后端同步由调用方(viewer/me/index)各自负责，本层只管本地存储。
 *
 * 重要：本文件绝不因插件缺失/异常而 throw。所有方法都返回 Promise，且失败静默回退。
 *       E2E 环境(window.Capacitor.Plugins.CapacitorSQLite 不存在)下完全走 localStorage 分支。
 */
(function (global) {
  'use strict';

  var DB_NAME = 'web3d';
  var DB_VERSION = 1;
  var LS_KEY = 'web3d_viewer_snapshots'; // 与 viewer.html 现有 localStorage key 保持一致，兼容旧数据

  // 能力探测
  function getSqlite() {
    try {
      if (global.Capacitor && global.Capacitor.Plugins && global.Capacitor.Plugins.CapacitorSQLite) {
        return global.Capacitor.Plugins.CapacitorSQLite;
      }
    } catch (e) {}
    return null;
  }
  function isNative() {
    try {
      return !!(global.Capacitor && typeof global.Capacitor.isNativePlatform === 'function' && global.Capacitor.isNativePlatform());
    } catch (e) { return false; }
  }

  var conn = null;        // SQLiteDatabaseConnection
  var initPromise = null;
  var sqliteAvailable = null; // 三态：null=未探测, true/false

  function lsGetAll() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function lsSetAll(obj) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(obj)); } catch (e) {}
  }

  // 初始化 SQLite 连接（幂等）
  function init() {
    if (initPromise) return initPromise;
    initPromise = (function () {
      var sqlite = getSqlite();
      if (!sqlite) {
        sqliteAvailable = false;
        return Promise.resolve(false);
      }
      return Promise.resolve()
        .then(function () { return sqlite.initialize ? sqlite.initialize() : null; })
        .then(function () {
          return sqlite.createConnection({
            database: DB_NAME,
            version: DB_VERSION,
            encrypted: false,
            mode: 'SQLite'
          });
        })
        .then(function (db) {
          conn = db;
          return db.open();
        })
        .then(function () {
          return conn.execute(
            'CREATE TABLE IF NOT EXISTS posters (' +
            'model_key TEXT PRIMARY KEY NOT NULL,' +
            'poster TEXT,' +
            'camera TEXT,' +
            'backend_id TEXT,' +
            'saved_at INTEGER)'
          );
        })
        .then(function () {
          return conn.execute(
            'CREATE TABLE IF NOT EXISTS models (' +
            'model_key TEXT PRIMARY KEY NOT NULL,' +
            'data TEXT,' +
            'saved_at INTEGER)'
          );
        })
        .then(function () { sqliteAvailable = true; return true; })
        .catch(function (e) {
          console.warn('[db-sqlite] init failed, fallback localStorage', e && e.message);
          sqliteAvailable = false;
          conn = null;
          return false;
        });
    })();
    return initPromise;
  }

  // ───────────────────────── 海报 / 镜头 ─────────────────────────
  var posters = {
    // 返回 { poster, camera, savedAt, backendId } 或 null
    get: function (key) {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.query('SELECT * FROM posters WHERE model_key = ?', [key])
            .then(function (res) {
              var rows = (res && res.values) || [];
              if (!rows.length) return null;
              var r = rows[0];
              return {
                poster: r.poster || null,
                camera: r.camera ? safeParse(r.camera) : null,
                savedAt: r.saved_at || 0,
                backendId: r.backend_id || null
              };
            })
            .catch(function () { return lsGet(key); });
        }
        return lsGet(key);
      });
    },
    // 写入 { poster, camera, savedAt, backendId }
    set: function (key, data) {
      data = data || {};
      return init().then(function (ok) {
        if (ok && conn) {
          var cameraStr = data.camera != null ? JSON.stringify(data.camera) : '';
          return conn.run(
            'INSERT OR REPLACE INTO posters (model_key, poster, camera, backend_id, saved_at) VALUES (?,?,?,?,?)',
            [key, data.poster || '', cameraStr, data.backendId || '', data.savedAt || Date.now()]
          ).then(function () { return true; })
           .catch(function () { lsSet(key, data); return false; });
        }
        lsSet(key, data);
        return false;
      });
    },
    // 返回所有海报记录数组
    getAll: function () {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.query('SELECT * FROM posters')
            .then(function (res) {
              var rows = (res && res.values) || [];
              return rows.map(function (r) {
                return {
                  key: r.model_key,
                  poster: r.poster || null,
                  camera: r.camera ? safeParse(r.camera) : null,
                  savedAt: r.saved_at || 0,
                  backendId: r.backend_id || null
                };
              });
            })
            .catch(function () { return lsGetAllArray(); });
        }
        return lsGetAllArray();
      });
    },
    // 清空所有本地海报/镜头（用于「清除缓存」按钮）
    clearAll: function () {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.execute('DELETE FROM posters')
            .then(function () { lsClear(); return true; })
            .catch(function () { lsClear(); return false; });
        }
        lsClear();
        return false;
      });
    }
  };

  // ───────────────────────── 模型列表缓存 ─────────────────────────
  var models = {
    // 缓存后端模型列表（数组，每项为内部模型对象）
    cache: function (list) {
      if (!Array.isArray(list) || !list.length) return Promise.resolve(false);
      return init().then(function (ok) {
        if (ok && conn) {
          // 逐条 upsert（SQLite 批量用 run 循环；数量小，足够）
          var chain = Promise.resolve();
          list.forEach(function (m) {
            var k = m && (m.backendId || m.key || m.path);
            if (!k) return;
            chain = chain.then(function () {
              return conn.run(
                'INSERT OR REPLACE INTO models (model_key, data, saved_at) VALUES (?,?,?)',
                [String(k), JSON.stringify(m), Date.now()]
              ).catch(function () {});
            });
          });
          return chain.then(function () { return true; }).catch(function () { return false; });
        }
        return false;
      });
    },
    getAll: function () {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.query('SELECT * FROM models')
            .then(function (res) {
              var rows = (res && res.values) || [];
              return rows.map(function (r) {
                try { return JSON.parse(r.data); } catch (e) { return null; }
              }).filter(Boolean);
            })
            .catch(function () { return []; });
        }
        return [];
      });
    }
  };

  // localStorage 回退实现
  function lsGet(key) {
    var all = lsGetAll();
    var rec = all[key];
    if (!rec) return null;
    return { poster: rec.poster || null, camera: rec.camera || null, savedAt: rec.savedAt || 0, backendId: rec.backendId || null };
  }
  function lsSet(key, data) {
    var all = lsGetAll();
    all[key] = { poster: data.poster || null, camera: data.camera || null, savedAt: data.savedAt || (data.savedAt), backendId: data.backendId || null };
    lsSetAll(all);
  }
  function lsGetAllArray() {
    var all = lsGetAll();
    return Object.keys(all).map(function (k) {
      var r = all[k];
      return { key: k, poster: r.poster || null, camera: r.camera || null, savedAt: r.savedAt || 0, backendId: r.backendId || null };
    });
  }
  function lsClear() { try { localStorage.removeItem(LS_KEY); } catch (e) {} }
  function safeParse(s) { try { return JSON.parse(s); } catch (e) { return null; } }

  global.DB = {
    init: init,
    isAvailable: function () { return sqliteAvailable === true; },
    isNative: isNative,
    posters: posters,
    models: models
  };
})(typeof window !== 'undefined' ? window : this);
