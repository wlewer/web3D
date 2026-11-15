/*
 * sqlite-mock.js — 最小化内存版 CapacitorSQLite 模拟器
 * 仅实现 db-sqlite.js 实际用到的 API：
 *   - initialize()
 *   - createConnection({database, version, encrypted, mode})
 *   - open()
 *   - execute(sql)             // 多条以 ; 分隔，仅 CREATE/PRAGMA/DELETE 走这里
 *   - run(sql, params)         // 单条 INSERT/UPDATE/DELETE
 *   - query(sql, params)       // SELECT / PRAGMA table_info / PRAGMA user_version
 * 支持：CREATE TABLE IF NOT EXISTS、ALTER TABLE ADD COLUMN、PRAGMA user_version 读写、
 *       PRAGMA table_info、INSERT OR REPLACE、简单 WHERE 与 ORDER BY。
 * 目的：在 Node 下验证 db-sqlite.js 的迁移幂等/字段完整性/防混乱逻辑，不依赖原生插件。
 */
'use strict';

function MockDB(name) {
  this.name = name;
  this.version = 0;
  this.tables = {};        // name -> { cols: [{name,type}], rows: [{}] }
  this.opened = false;
}

MockDB.prototype.open = function () { this.opened = true; return Promise.resolve(); };

MockDB.prototype._ensureTable = function (t) {
  if (!this.tables[t]) this.tables[t] = { cols: [], rows: [] };
  return this.tables[t];
};

MockDB.prototype._colNames = function (t) { return (this.tables[t] && this.tables[t].cols.map(function (c) { return c.name; })) || []; };

// 极简 SQL 解析（只覆盖本项目实际使用形态）
MockDB.prototype.execute = function (sql) {
  var self = this;
  var stmts = String(sql).split(';').map(function (s) { return s.trim(); }).filter(Boolean);
  stmts.forEach(function (stmt) { self._execOne(stmt); });
  return Promise.resolve({ changes: { changes: 0 } });
};

MockDB.prototype._execOne = function (stmt) {
  var self = this;
  stmt = stmt.trim();
  // PRAGMA user_version = N
  var m = stmt.match(/^PRAGMA\s+user_version\s*=\s*(\d+)$/i);
  if (m) { this.version = Number(m[1]); return; }
  // CREATE TABLE IF NOT EXISTS
  m = stmt.match(/^CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([\w]+)\s*\(([\s\S]+)\)$/i);
  if (m) {
    var tname = m[1];
    var defs = m[2].split(',').map(function (d) { return d.trim(); }).filter(Boolean);
    var t = this._ensureTable(tname);
    if (t.cols.length) return; // 已存在
    defs.forEach(function (d) {
      var parts = d.split(/\s+/);
      var colName = parts[0].replace(/[^A-Za-z0-9_]/g, '');
      var type = (parts[1] || '').toUpperCase();
      // 跳过约束行（PRIMARY KEY / NOT NULL 单独出现）
      if (/^(PRIMARY|FOREIGN|UNIQUE|CHECK|CONSTRAINT)/i.test(parts[0])) return;
      t.cols.push({ name: colName, type: type });
    });
    return;
  }
  // ALTER TABLE t ADD COLUMN col type...
  m = stmt.match(/^ALTER\s+TABLE\s+([\w]+)\s+ADD\s+COLUMN\s+([\w]+)\s+([\w]+)/i);
  if (m) {
    var tn = m[1], cn = m[2], ct = m[3].toUpperCase();
    var tbl = this._ensureTable(tn);
    if (tbl.cols.some(function (c) { return c.name === cn; })) return;
    tbl.cols.push({ name: cn, type: ct });
    // 给已有行补默认值
    tbl.rows.forEach(function (r) { if (!(cn in r)) r[cn] = (ct === 'INTEGER') ? 0 : ''; });
    return;
  }
  // DELETE FROM t
  m = stmt.match(/^DELETE\s+FROM\s+([\w]+)$/i);
  if (m) { var dt = this._ensureTable(m[1]); dt.rows = []; return; }
  // DELETE FROM t WHERE id IN (?,...)
  m = stmt.match(/^DELETE\s+FROM\s+([\w]+)\s+WHERE\s+id\s+IN\s*\(([^)]+)\)$/i);
  if (m) {
    var dt2 = this._ensureTable(m[1]);
    var ids = m[2].split(',').map(function (x) { return Number(x.trim()); });
    dt2.rows = dt2.rows.filter(function (r) { return ids.indexOf(Number(r.id)) === -1; });
    return;
  }
  // 其他语句忽略（不影响测试）
};

MockDB.prototype.run = function (sql, params) {
  params = params || [];
  sql = String(sql);
  var self = this;
  // INSERT OR REPLACE INTO t (cols) VALUES (?,...)
  var m = sql.match(/^INSERT\s+OR\s+REPLACE\s+INTO\s+([\w]+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)$/i);
  if (m) {
    var tname = m[1];
    var cols = m[2].split(',').map(function (c) { return c.trim(); });
    var tbl = this._ensureTable(tname);
    var row = {}; cols.forEach(function (c, i) { row[c] = params[i]; });
    // 主键取第一个主键列（约定第一个 col 为主键）
    var pk = cols[0];
    var idx = tbl.rows.findIndex(function (r) { return String(r[pk]) === String(row[pk]); });
    if (idx >= 0) { tbl.rows[idx] = Object.assign({}, tbl.rows[idx], row); }
    else {
      // 自增 id（若为 change_log）
      if (tname === 'change_log') row.id = (tbl.rows.reduce(function (mx, r) { return Math.max(mx, r.id || 0); }, 0)) + 1;
      tbl.rows.push(row);
    }
    return Promise.resolve({ changes: { changes: 1 } });
  }
  // UPDATE t SET col = ? WHERE col = ?
  m = sql.match(/^UPDATE\s+([\w]+)\s+SET\s+([\w]+)\s*=\s*\?\s*WHERE\s+([\w]+)\s*=\s*\?$/i);
  if (m) {
    var ut = this._ensureTable(m[1]);
    var setCol = m[2], whereCol = m[3];
    var cnt = 0;
    ut.rows.forEach(function (r) { if (String(r[whereCol]) === String(params[1])) { r[setCol] = params[0]; cnt++; } });
    return Promise.resolve({ changes: { changes: cnt } });
  }
  // INSERT INTO t (...) VALUES (...)
  m = sql.match(/^INSERT\s+INTO\s+([\w]+)\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)$/i);
  if (m) {
    var it = this._ensureTable(m[1]);
    var icols = m[2].split(',').map(function (c) { return c.trim(); });
    var irow = {}; icols.forEach(function (c, i) { irow[c] = params[i]; });
    if (m[1] === 'change_log') irow.id = (it.rows.reduce(function (mx, r) { return Math.max(mx, r.id || 0); }, 0)) + 1;
    it.rows.push(irow);
    return Promise.resolve({ changes: { changes: 1 } });
  }
  return Promise.resolve({ changes: { changes: 0 } });
};

MockDB.prototype.query = function (sql, params) {
  params = params || [];
  sql = String(sql).trim();
  var self = this;
  // PRAGMA user_version
  var m = sql.match(/^PRAGMA\s+user_version$/i);
  if (m) return Promise.resolve({ values: [{ user_version: this.version }] });
  // PRAGMA table_info(t)
  m = sql.match(/^PRAGMA\s+table_info\(([\w]+)\)$/i);
  if (m) {
    var t = this.tables[m[1]];
    var vals = (t ? t.cols : []).map(function (c, i) {
      return { cid: i, name: c.name, type: c.type, notnull: 0, dflt_value: null, pk: (i === 0 ? 1 : 0) };
    });
    return Promise.resolve({ values: vals });
  }
  // SELECT * FROM t WHERE col = ? AND col2 = ?
  m = sql.match(/^SELECT\s+\*\s+FROM\s+([\w]+)\s*(WHERE\s+([\s\S]+))?$/i);
  if (m) {
    var tn = m[1];
    var tbl = this.tables[tn] || { cols: [], rows: [] };
    var rows = tbl.rows.slice();
    if (m[3]) {
      // 解析简单 WHERE a = ? AND b = ?
      var conds = m[3].split(/\s+AND\s+/i).map(function (c) { return c.trim(); });
      // 提取占位符顺序
      var phOrder = [];
      conds.forEach(function (c) { if (/\?/.test(c)) phOrder.push(c.replace(/\?/g, '').trim()); });
      conds.forEach(function (c, i) {
        var cm = c.match(/^([\w]+)\s*=\s*\??$/);
        if (!cm) return;
        var col = cm[1];
        // 找对应的 ? 参数（按出现顺序）
        var qidx = 0;
        for (var k = 0; k < i; k++) if (/\?/.test(conds[k])) qidx++;
        var val = params[qidx];
        rows = rows.filter(function (r) { return String(r[col]) === String(val); });
      });
    }
    return Promise.resolve({ values: rows });
  }
  // SELECT * FROM t ORDER BY ...
  m = sql.match(/^SELECT\s+\*\s+FROM\s+([\w]+)\s+ORDER\s+BY\s+([\w]+)\s+ASC/i);
  if (m) {
    var t2 = this.tables[m[1]] || { cols: [], rows: [] };
    var sorted = t2.rows.slice().sort(function (a, b) { return (a[m[2]] || 0) - (b[m[2]] || 0); });
    return Promise.resolve({ values: sorted });
  }
  return Promise.resolve({ values: [] });
};

// 模拟 CapacitorSQLite 插件
function makeMockPlugin() {
  var dbs = {};
  return {
    initialize: function () { return Promise.resolve(); },
    createConnection: function (opts) {
      // 复用已 seed 的库（模拟真实 SQLite 连接同一文件），保证 v1 升级场景数据不丢
      if (dbs[opts.database]) return Promise.resolve(dbs[opts.database]);
      var db = new MockDB(opts.database);
      dbs[opts.database] = db;
      return Promise.resolve(db);
    },
    // 测试辅助：预置一个 v1 旧库（无 sync 字段）
    _seedV1: function () {
      var db = new MockDB('web3d');
      db.tables['posters'] = { cols: [
        { name: 'model_key', type: 'TEXT' }, { name: 'poster', type: 'TEXT' },
        { name: 'camera', type: 'TEXT' }, { name: 'backend_id', type: 'TEXT' }, { name: 'saved_at', type: 'INTEGER' }
      ], rows: [{ model_key: 'old1', poster: 'p1', camera: '{}', backend_id: 'b1', saved_at: 100 }] };
      db.tables['models'] = { cols: [
        { name: 'model_key', type: 'TEXT' }, { name: 'data', type: 'TEXT' }, { name: 'saved_at', type: 'INTEGER' }
      ], rows: [] };
      db.version = 1;
      dbs['web3d'] = db;
      return db;
    },
    _getDB: function () { return dbs['web3d']; }
  };
}

export { makeMockPlugin, MockDB };
