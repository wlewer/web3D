/*
 * db-sqlite.js — 手机端本地 SQLite 离线优先存储层 + 同步引擎
 * --------------------------------------------------
 * 目标：
 *   1. 海报/镜头、模型列表缓存落本地 SQLite（@capacitor-community/sqlite），
 *      做到「离线优先 + 重装更新(adb install -r)不丢」。
 *   2. 提供本地优先的同步引擎（DB.sync），与后端 /api/v1/sync/* 契约对齐。
 *
 * 分层策略（每个读写方法内部）：
 *   1. 原生插件可用  → 读写 SQLite（本地真库，survives adb install -r）
 *   2. 原生不可用/出错 → 自动回退 localStorage（开发/Playwright E2E/纯浏览器）
 *   * 后端同步由本文件的 DB.sync 命名空间统一负责；其余读写方法只管本地存储。
 *
 * ⚠️ 防混乱铁律（避免数据表无法使用）：
 *   - 真实 schema 版本由 PRAGMA user_version 管理，迁移幂等（探测列存在再 ALTER），旧库升级零丢数据。
 *   - 写操作一律通过统一入口，自动追加 change_log；禁止裸写散落各处。
 *   - sync_meta 维护 last_pull_time / last_push_time 游标，防止重复/丢失。
 *   - 字段完整性在 init 后校验；缺列直接报错，绝不静默写脏。
 *
 * 重要：本文件绝不因插件缺失/异常而 throw。所有方法都返回 Promise，且失败静默回退。
 *       E2E 环境(window.Capacitor.Plugins.CapacitorSQLite 不存在)下完全走 localStorage 分支。
 */
(function (global) {
  'use strict';

  var DB_NAME = 'web3d';
  var SCHEMA_VERSION = 2;          // 真实版本存于 PRAGMA user_version；这里仅作代码侧常量
  var LS_KEY = 'web3d_viewer_snapshots'; // 与 viewer.html 现有 localStorage key 保持一致，兼容旧数据

  // 同步 API 基础路径（可由 app-config 覆盖）
  function syncBaseUrl() {
    try {
      if (global.APP_CONFIG && global.APP_CONFIG.apiBaseUrl) return global.APP_CONFIG.apiBaseUrl;
    } catch (e) {}
    return '/api/v1';
  }
  function authToken() {
    try { return (global.localStorage && localStorage.getItem('auth_token')) || ''; } catch (e) { return ''; }
  }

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
  var schemaValid = false;    // 字段完整性校验结果

  function lsGetAll() {
    try { return JSON.parse(localStorage.getItem(LS_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function lsSetAll(obj) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(obj)); } catch (e) {}
  }
  function safeParse(s) { try { return JSON.parse(s); } catch (e) { return null; } }
  function safeUuid() {
    try { if (global.crypto && global.crypto.randomUUID) return global.crypto.randomUUID(); } catch (e) {}
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
      var r = Math.random() * 16 | 0, v = c === 'x' ? r : (r & 0x3 | 0x8); return v.toString(16);
    });
  }

  // ───────────────────────── schema 迁移（幂等，防混乱核心） ─────────────────────────
  // 用 PRAGMA user_version 记录真实版本；每次 init 比对并增量迁移。
  function getCurrentUserVersion(db) {
    return db.query('PRAGMA user_version').then(function (res) {
      var v = (res && res.values && res.values[0] && res.values[0].user_version) || 0;
      return Number(v) || 0;
    });
  }
  function setUserVersion(db, v) {
    return db.execute('PRAGMA user_version = ' + v);
  }
  // 探测列是否存在，存在才返回 false（无需 ALTER）
  function ensureColumn(db, table, col, ddl) {
    return db.query('PRAGMA table_info(' + table + ')').then(function (res) {
      var rows = (res && res.values) || [];
      var has = rows.some(function (r) { return r.name === col; });
      if (has) return false;
      return db.execute('ALTER TABLE ' + table + ' ADD COLUMN ' + ddl).then(function () { return true; });
    });
  }

  function migrate(db) {
    // 基表（v1 既有结构，保持兼容）
    return db.execute(
      'CREATE TABLE IF NOT EXISTS posters (' +
      'model_key TEXT PRIMARY KEY NOT NULL,' +
      'poster TEXT,' +
      'camera TEXT,' +
      'backend_id TEXT,' +
      'saved_at INTEGER)'
    )
    .then(function () {
      return db.execute(
        'CREATE TABLE IF NOT EXISTS models (' +
        'model_key TEXT PRIMARY KEY NOT NULL,' +
        'data TEXT,' +
        'saved_at INTEGER)'
      );
    })
    // v2：同步所需字段对齐远程 schema
    .then(function () {
      return ensureColumn(db, 'posters', 'sync_uuid', 'sync_uuid TEXT');
    })
    .then(function () {
      return ensureColumn(db, 'posters', 'sync_version', 'sync_version INTEGER DEFAULT 1 NOT NULL');
    })
    .then(function () {
      return ensureColumn(db, 'posters', 'deleted_at', 'deleted_at INTEGER DEFAULT 0 NOT NULL');
    })
    .then(function () {
      return ensureColumn(db, 'models', 'updated_at', 'updated_at INTEGER DEFAULT 0 NOT NULL');
    })
    // v2：同步支撑表
    .then(function () {
      return db.execute(
        'CREATE TABLE IF NOT EXISTS change_log (' +
        'id INTEGER PRIMARY KEY AUTOINCREMENT,' +
        'entity TEXT NOT NULL,' +          // 'poster' | 'model'
        'model_key TEXT NOT NULL,' +
        'op TEXT NOT NULL,' +              // 'upsert' | 'delete'
        'sync_uuid TEXT,' +
        'payload TEXT,' +                  // JSON 快照
        'created_at INTEGER NOT NULL)'
      );
    })
    .then(function () {
      return db.execute(
        'CREATE TABLE IF NOT EXISTS sync_meta (' +
        'key TEXT PRIMARY KEY NOT NULL,' +
        'value TEXT)'
      );
    })
    .then(function () { return getCurrentUserVersion(db); })
    .then(function (v) {
      if (v < SCHEMA_VERSION) return setUserVersion(db, SCHEMA_VERSION);
      return null;
    });
  }

  // 字段完整性校验：缺关键列则标记 schemaValid=false，阻止脏写
  function validateSchema(db) {
    var required = [
      ['posters', 'sync_uuid'], ['posters', 'sync_version'], ['posters', 'deleted_at'],
      ['models', 'updated_at'], ['change_log', 'id'], ['sync_meta', 'key']
    ];
    var checks = required.map(function (pair) {
      return db.query('PRAGMA table_info(' + pair[0] + ')').then(function (res) {
        var rows = (res && res.values) || [];
        var has = rows.some(function (r) { return r.name === pair[1]; });
        if (!has) throw new Error('schema missing column ' + pair[0] + '.' + pair[1]);
        return true;
      });
    });
    return Promise.all(checks).then(function () { return true; });
  }

  // 初始化 SQLite 连接（幂等）
  function init() {
    if (initPromise) return initPromise;
    initPromise = (function () {
      var sqlite = getSqlite();
      if (!sqlite) {
        sqliteAvailable = false;
        schemaValid = false;
        return Promise.resolve(false);
      }
      return Promise.resolve()
        .then(function () { return sqlite.initialize ? sqlite.initialize() : null; })
        .then(function () {
          return sqlite.createConnection({
            database: DB_NAME,
            version: SCHEMA_VERSION,  // 仅用于连接创建；真实版本以 PRAGMA 为准
            encrypted: false,
            mode: 'SQLite'
          });
        })
        .then(function (db) {
          conn = db;
          return db.open();
        })
        .then(function () { return migrate(conn); })
        .then(function () { return validateSchema(conn); })
        .then(function (ok) {
          schemaValid = !!ok;
          sqliteAvailable = true;
          return true;
        })
        .catch(function (e) {
          console.warn('[db-sqlite] init failed, fallback localStorage', e && e.message);
          sqliteAvailable = false;
          schemaValid = false;
          conn = null;
          return false;
        });
    })();
    return initPromise;
  }

  // ───────────────────────── change_log 写入（统一入口） ─────────────────────────
  function appendChange(entity, modelKey, op, syncUuid, payload) {
    if (!conn || !schemaValid) return Promise.resolve(false);
    try {
      return conn.run(
        'INSERT INTO change_log (entity, model_key, op, sync_uuid, payload, created_at) VALUES (?,?,?,?,?,?)',
        [entity, modelKey, op, syncUuid || null, payload != null ? JSON.stringify(payload) : null, Date.now()]
      ).then(function () { return true; }).catch(function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }
  function getMeta(key) {
    if (!conn || !schemaValid) return Promise.resolve(null);
    return conn.query('SELECT value FROM sync_meta WHERE key = ?', [key])
      .then(function (res) {
        var rows = (res && res.values) || [];
        return rows.length ? rows[0].value : null;
      }).catch(function () { return null; });
  }
  function setMeta(key, value) {
    if (!conn || !schemaValid) return Promise.resolve(false);
    return conn.run(
      'INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?,?)',
      [key, String(value)]
    ).then(function () { return true; }).catch(function () { return false; });
  }

  // ───────────────────────── 海报 / 镜头 ─────────────────────────
  var posters = {
    // 返回 { poster, camera, savedAt, backendId, syncUuid, syncVersion, deletedAt } 或 null
    get: function (key) {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.query('SELECT * FROM posters WHERE model_key = ? AND deleted_at = 0', [key])
            .then(function (res) {
              var rows = (res && res.values) || [];
              if (!rows.length) return null;
              var r = rows[0];
              return {
                poster: r.poster || null,
                camera: r.camera ? safeParse(r.camera) : null,
                savedAt: r.saved_at || 0,
                backendId: r.backend_id || null,
                syncUuid: r.sync_uuid || null,
                syncVersion: r.sync_version || 1,
                deletedAt: r.deleted_at || 0
              };
            })
            .catch(function () { return lsGet(key); });
        }
        return lsGet(key);
      });
    },
    // 写入 { poster, camera, savedAt, backendId }；同步生成 sync_uuid（若缺）并记 change_log
    set: function (key, data) {
      data = data || {};
      return init().then(function (ok) {
        if (ok && conn && schemaValid) {
          var cameraStr = data.camera != null ? JSON.stringify(data.camera) : '';
          var syncUuid = data.syncUuid || safeUuid();
          var syncVersion = data.syncVersion || 1;
          return conn.run(
            'INSERT OR REPLACE INTO posters (model_key, poster, camera, backend_id, saved_at, sync_uuid, sync_version, deleted_at) ' +
            'VALUES (?,?,?,?,?,?,?,0)',
            [key, data.poster || '', cameraStr, data.backendId || '', data.savedAt || Date.now(), syncUuid, syncVersion]
          )
          .then(function () {
            return appendChange('poster', key, 'upsert', syncUuid, {
              poster: data.poster || '', camera: data.camera, backendId: data.backendId || '', syncUuid: syncUuid, syncVersion: syncVersion
            });
          })
          .then(function () { return true; })
          .catch(function () { lsSet(key, data); return false; });
        }
        lsSet(key, data);
        return false;
      });
    },
    // 软删：标记 deleted_at 并记 change_log（op=delete）
    remove: function (key) {
      return init().then(function (ok) {
        if (ok && conn && schemaValid) {
          var ts = Date.now();
          return conn.run('UPDATE posters SET deleted_at = ? WHERE model_key = ?', [ts, key])
            .then(function () { return appendChange('poster', key, 'delete', null, { deleted_at: ts }); })
            .then(function () { return true; })
            .catch(function () { return false; });
        }
        return false;
      });
    },
    // 返回所有未删海报记录数组
    getAll: function () {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.query('SELECT * FROM posters WHERE deleted_at = 0')
            .then(function (res) {
              var rows = (res && res.values) || [];
              return rows.map(function (r) {
                return {
                  key: r.model_key,
                  poster: r.poster || null,
                  camera: r.camera ? safeParse(r.camera) : null,
                  savedAt: r.saved_at || 0,
                  backendId: r.backend_id || null,
                  syncUuid: r.sync_uuid || null,
                  syncVersion: r.sync_version || 1,
                  deletedAt: r.deleted_at || 0
                };
              });
            })
            .catch(function () { return lsGetAllArray(); });
        }
        return lsGetAllArray();
      });
    },
    // 一次性迁移：从 localStorage 旧快照导入 SQLite（仅在 SQLite 为空时）
    // 作用：防从「旧版走 localStorage 分支」的 APK 升级到「原生 SQLite」时本地海报丢失。
    //       SQLite 已有数据则跳过，绝不覆盖；导入成功后清掉 localStorage 旧快照。
    // 注意：正常 release 包（@capacitor-community/sqlite 可用）拍照一直写 SQLite，本函数为 no-op。
    importFromLocalStorage: function () {
      return init().then(function (ok) {
        if (!ok || !conn || !schemaValid) return Promise.resolve(false);
        var legacy = lsGetAllArray();
        if (!legacy.length) return Promise.resolve(false);
        return posters.getAll().then(function (existing) {
          if (existing && existing.length) return Promise.resolve(false); // SQLite 已有权威数据，不覆盖
          var chain = Promise.resolve();
          legacy.forEach(function (r) {
            if (!r || !r.key) return;
            chain = chain.then(function () {
              return conn.run(
                'INSERT OR REPLACE INTO posters (model_key, poster, camera, backend_id, saved_at, sync_uuid, sync_version, deleted_at) VALUES (?,?,?,?,?,?,?,0)',
                [r.key, r.poster || '', JSON.stringify(r.camera || {}), r.backendId || '', r.savedAt || Date.now(), safeUuid(), 1]
              ).catch(function () {});
            });
          });
          return chain.then(function () {
            try { localStorage.removeItem(LS_KEY); } catch (e) {}
            return true;
          }).catch(function () { return false; });
        });
      });
    },
    // 清空所有本地海报/镜头（用于「清除缓存」按钮）
    clearAll: function () {
      return init().then(function (ok) {
        if (ok && conn) {
          return conn.execute('DELETE FROM posters')
            .then(function () { return conn.execute('DELETE FROM change_log WHERE entity = "poster"'); })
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
    // 缓存后端模型列表（数组，每项为内部模型对象）；带 updated_at 游标与 change_log
    cache: function (list, updatedAt) {
      if (!Array.isArray(list) || !list.length) return Promise.resolve(false);
      return init().then(function (ok) {
        if (ok && conn && schemaValid) {
          var chain = Promise.resolve();
          list.forEach(function (m) {
            var k = m && (m.backendId || m.key || m.path);
            if (!k) return;
            chain = chain.then(function () {
              var ua = (m.updated_at ? new Date(m.updated_at).getTime() : 0) || (updatedAt || Date.now());
              return conn.run(
                'INSERT OR REPLACE INTO models (model_key, data, saved_at, updated_at) VALUES (?,?,?,?)',
                [String(k), JSON.stringify(m), Date.now(), ua]
              ).then(function () {
                return appendChange('model', String(k), 'upsert', null, { updated_at: ua, data: m });
              }).catch(function () {});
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

  // ───────────────────────── 同步引擎（DB.sync） ─────────────────────────
  var sync = {
    // 读取所有未同步的本地变更（按 created_at 升序，保证回放顺序）
    pendingChanges: function () {
      return init().then(function (ok) {
        if (!ok || !conn || !schemaValid) return [];
        return conn.query('SELECT * FROM change_log ORDER BY created_at ASC, id ASC')
          .then(function (res) { return (res && res.values) || []; })
          .catch(function () { return []; });
      });
    },
    // 清空已回放的变更
    clearChanges: function (ids) {
      if (!conn || !schemaValid || !Array.isArray(ids) || !ids.length) return Promise.resolve(false);
      var ph = ids.map(function () { return '?'; }).join(',');
      return conn.execute('DELETE FROM change_log WHERE id IN (' + ph + ')', ids)
        .then(function () { return true; }).catch(function () { return false; });
    },
    // 上行：把本地 change_log 回放给后端 /sync/push（CAS 乐观锁）
    push: function () {
      return sync.pendingChanges().then(function (changes) {
        if (!changes.length) return { pushed: 0, conflicts: [] };
        // 按 sync_uuid 归并，软删优先于 upsert
        var byUuid = {};
        changes.forEach(function (c) {
          var key = c.sync_uuid || (c.entity + ':' + c.model_key);
          byUuid[key] = c; // 后者覆盖前者（同 key 内 delete 应在 upsert 后发生，按 created_at 已排序）
        });
        var payload = Object.keys(byUuid).map(function (k) {
          var c = byUuid[k];
          var p = c.payload ? safeParse(c.payload) : {};
          return {
            entity: c.entity,
            model_key: c.model_key,
            op: c.op,
            sync_uuid: c.sync_uuid || null,
            base_version: (p && p.syncVersion) || 1,
            data: p || {}
          };
        });
        return global.fetch(syncBaseUrl() + '/sync/push', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + authToken() },
          body: JSON.stringify({ changes: payload })
        }).then(function (resp) {
          return resp.json().then(function (body) {
            var conflicts = (body && body.conflicts) || [];
            // 成功回放的本地变更（非冲突）清除；冲突标记保留待人工/重试
            var okIds = changes.filter(function (c) {
              return !conflicts.some(function (cf) {
                return (cf.sync_uuid && cf.sync_uuid === c.sync_uuid) || (cf.model_key && cf.model_key === c.model_key);
              });
            }).map(function (c) { return c.id; });
            return sync.clearChanges(okIds).then(function () {
              return { pushed: okIds.length, conflicts: conflicts };
            });
          });
        }).catch(function (e) {
          return { pushed: 0, conflicts: [], error: (e && e.message) || 'network' };
        });
      });
    },
    // 下行：从后端 /sync/pull(since) 拉取增量并落本地
    pull: function () {
      return getMeta('last_pull_time').then(function (since) {
        var sinceTs = since ? Number(since) : 0;
        return global.fetch(syncBaseUrl() + '/sync/pull?since=' + encodeURIComponent(sinceTs), {
          method: 'GET',
          headers: { 'Authorization': 'Bearer ' + authToken() }
        }).then(function (resp) {
          return resp.json().then(function (body) {
            var items = (body && body.changes) || [];
            return applyPull(items).then(function () {
              var maxTs = sinceTs;
              items.forEach(function (it) {
                var t = it.updated_at ? new Date(it.updated_at).getTime() : 0;
                if (t > maxTs) maxTs = t;
              });
              return setMeta('last_pull_time', maxTs).then(function () {
                return { pulled: items.length, last_pull_time: maxTs };
              });
            });
          });
        }).catch(function (e) {
          return { pulled: 0, error: (e && e.message) || 'network' };
        });
      });
    },
    // 一键同步：先 pull 再 push（顺序保证远端先合入，降低冲突率）
    syncOnce: function () {
      return sync.pull().then(function (pr) {
        return sync.push().then(function (ps) {
          return { pull: pr, push: ps };
        });
      });
    }
  };

  // 将后端 pull 回来的变更落到本地（posters / models）
  function applyPull(items) {
    if (!conn || !schemaValid || !Array.isArray(items) || !items.length) return Promise.resolve(true);
    var chain = Promise.resolve();
    items.forEach(function (it) {
      chain = chain.then(function () {
        if (it.entity === 'model') {
          var ua = it.updated_at ? new Date(it.updated_at).getTime() : Date.now();
          var data = it.data || {};
          if (it.deleted) {
            return conn.run('DELETE FROM models WHERE model_key = ?', [String(it.model_key)]).catch(function () {});
          }
          return conn.run(
            'INSERT OR REPLACE INTO models (model_key, data, saved_at, updated_at) VALUES (?,?,?,?)',
            [String(it.model_key), JSON.stringify(data), Date.now(), ua]
          ).catch(function () {});
        }
        // poster
        var ts = it.updated_at ? new Date(it.updated_at).getTime() : Date.now();
        if (it.deleted) {
          return conn.run('UPDATE posters SET deleted_at = ? WHERE model_key = ?', [ts, it.model_key]).catch(function () {});
        }
        return conn.run(
          'INSERT OR REPLACE INTO posters (model_key, poster, camera, backend_id, saved_at, sync_uuid, sync_version, deleted_at) VALUES (?,?,?,?,?,?,?,0)',
          [it.model_key, it.poster || '', JSON.stringify(it.camera || {}), it.backend_id || '', ts, it.sync_uuid || safeUuid(), it.sync_version || 1]
        ).catch(function () {});
      });
    });
    return chain.then(function () { return true; }).catch(function () { return true; });
  }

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

  global.DB = {
    init: init,
    isAvailable: function () { return sqliteAvailable === true; },
    isNative: isNative,
    schemaValid: function () { return schemaValid === true; },
    posters: posters,
    models: models,
    sync: sync
  };
})(typeof window !== 'undefined' ? window : this);
