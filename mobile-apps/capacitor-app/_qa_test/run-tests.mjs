/*
 * run-tests.mjs — db-sqlite.js 防混乱逻辑验证
 * 使用 sqlite-mock 注入 CapacitorSQLite 插件，在 Node 下验证：
 *   T1 迁移幂等（两次 init 不报错、字段齐全）
 *   T2 旧库 v1 升级（无 sync 字段→补齐，存量数据不丢）
 *   T3 字段完整性校验（schemaValid=true）
 *   T4 change_log 写入（posters.set 自动记）
 *   T5 push 回放 + 冲突标记（模拟后端返回 conflicts）
 *   T6 pull 落本地 + last_pull_time 游标
 *   T7 防混乱：缺列时 schemaValid=false 阻止脏写
 */
import { makeMockPlugin } from './sqlite-mock.mjs';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const dbSrc = fs.readFileSync(path.join(__dirname, '..', 'www', 'db-sqlite.js'), 'utf8');

let pass = 0, fail = 0;
function assert(cond, msg) {
  if (cond) { pass++; console.log('  ✓ ' + msg); }
  else { fail++; console.log('  ✗ ' + msg); }
}

// 构造隔离 global 环境
function buildEnv(seedV1) {
  const plugin = makeMockPlugin();
  if (seedV1) plugin._seedV1();
  const g = {};
  g.Capacitor = { Plugins: { CapacitorSQLite: plugin }, isNativePlatform: () => true };
  g.localStorage = (() => {
    let store = {};
    return { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } };
  })();
  g.crypto = globalThis.crypto;
  g.fetch = (url, opts) => Promise.resolve({ json: () => Promise.resolve({ changes: [], conflicts: [] }) });
  g.APP_CONFIG = { apiBaseUrl: '/api/v1' };
  // 执行 db-sqlite.js（IIFE 挂到 g.DB）
  const fn = new Function('window', dbSrc + '\nreturn window.DB;');
  g.DB = fn(g);
  return { g, plugin };
}

async function main() {
  // T1: 迁移幂等
  console.log('T1 迁移幂等 + 字段齐全');
  {
    const { g } = buildEnv(false);
    const ok1 = await g.DB.init();
    const ok2 = await g.DB.init(); // 幂等
    assert(ok1 === true, '首次 init 成功');
    assert(ok2 === true, '二次 init 仍成功（幂等）');
    const db = g.Capacitor.Plugins.CapacitorSQLite._getDB();
    const cols = db.tables['posters'] ? db.tables['posters'].cols.map(c => c.name) : [];
    ['sync_uuid', 'sync_version', 'deleted_at'].forEach(c => assert(cols.includes(c), 'posters 含 ' + c));
    const mcols = db.tables['models'] ? db.tables['models'].cols.map(c => c.name) : [];
    assert(mcols.includes('updated_at'), 'models 含 updated_at');
    assert(db.tables['change_log'] && db.tables['sync_meta'], 'change_log/sync_meta 表存在');
    assert(g.DB.schemaValid() === true, 'schemaValid=true');
    assert(db.version === 2, 'PRAGMA user_version=2');
  }

  // T2: 旧库 v1 升级，存量不丢
  console.log('T2 旧库 v1 升级（存量不丢）');
  {
    const { g } = buildEnv(true); // 预置 v1 旧库，含 old1 记录
    const ok = await g.DB.init();
    assert(ok === true, 'v1 旧库升级成功');
    const db = g.Capacitor.Plugins.CapacitorSQLite._getDB();
    const oldRow = db.tables['posters'].rows.find(r => r.model_key === 'old1');
    assert(!!oldRow, '旧记录 old1 仍存在');
    assert('sync_uuid' in oldRow && 'sync_version' in oldRow && 'deleted_at' in oldRow, '旧记录已补齐 sync 字段');
    assert(db.version === 2, '升级后 user_version=2');
  }

  // T3: schemaValid 校验
  console.log('T3 schemaValid 校验');
  {
    const { g } = buildEnv(false);
    await g.DB.init();
    assert(g.DB.schemaValid() === true, '正常初始化后 schemaValid=true');
  }

  // T4: change_log 自动写入
  console.log('T4 posters.set 自动记 change_log');
  {
    const { g } = buildEnv(false);
    await g.DB.init();
    await g.DB.posters.set('m1', { poster: 'P', camera: { x: 1 }, backendId: 'b1' });
    const db = g.Capacitor.Plugins.CapacitorSQLite._getDB();
    const cl = db.tables['change_log'].rows.filter(r => r.entity === 'poster' && r.model_key === 'm1');
    assert(cl.length === 1, 'change_log 写入 1 条 poster 变更');
    assert(cl[0].op === 'upsert', 'op=upsert');
    assert(!!cl[0].sync_uuid, '自动生成 sync_uuid');
    // 软删
    await g.DB.posters.remove('m1');
    const cl2 = db.tables['change_log'].rows.filter(r => r.model_key === 'm1');
    assert(cl2.some(r => r.op === 'delete'), 'remove 记 delete 变更');
  }

  // T5: push 回放 + 冲突标记
  console.log('T5 push 回放 + 冲突标记');
  {
    const { g } = buildEnv(false);
    await g.DB.init();
    await g.DB.posters.set('m1', { poster: 'P', backendId: 'b1' });
    // 模拟后端返回冲突（m1 的 sync_uuid）
    const db = g.Capacitor.Plugins.CapacitorSQLite._getDB();
    const suuid = db.tables['change_log'].rows.find(r => r.model_key === 'm1').sync_uuid;
    g.fetch = (url, opts) => Promise.resolve({
      json: () => Promise.resolve({ changes: [], conflicts: [{ sync_uuid: suuid, model_key: 'm1' }] })
    });
    const res = await g.DB.sync.push();
    assert(res.pushed === 0, '冲突项不计入 pushed');
    assert(res.conflicts.length === 1, '返回 1 条冲突');
    const remain = db.tables['change_log'].rows.filter(r => r.model_key === 'm1');
    assert(remain.length === 1, '冲突项保留在 change_log 待重试');
  }

  // T6: pull 落本地 + 游标
  console.log('T6 pull 落本地 + last_pull_time');
  {
    const { g } = buildEnv(false);
    await g.DB.init();
    g.fetch = (url) => {
      if (url.indexOf('/sync/pull') >= 0) {
        return Promise.resolve({ json: () => Promise.resolve({
          changes: [
            { entity: 'poster', model_key: 'remote1', poster: 'RP', camera: {}, backend_id: 'rb', sync_uuid: 'u-remote', sync_version: 3, updated_at: '2026-08-24T10:00:00Z', deleted: false },
            { entity: 'model', model_key: 'rm1', data: { key: 'rm1' }, updated_at: '2026-08-24T11:00:00Z', deleted: false }
          ]
        }) });
      }
      return Promise.resolve({ json: () => Promise.resolve({}) });
    };
    const res = await g.DB.sync.pull();
    assert(res.pulled === 2, 'pull 落地 2 条');
    const db = g.Capacitor.Plugins.CapacitorSQLite._getDB();
    const rp = db.tables['posters'].rows.find(r => r.model_key === 'remote1');
    assert(!!rp && rp.poster === 'RP', '远端 poster 落地');
    const rm = db.tables['models'].rows.find(r => r.model_key === 'rm1');
    assert(!!rm, '远端 model 落地');
    const lp = db.tables['sync_meta'].rows.find(r => r.key === 'last_pull_time');
    assert(!!lp && Number(lp.value) > 0, 'last_pull_time 游标已更新');
  }

  // T7: 防混乱——init 失败（插件异常）时写入安全降级，绝不抛错/裸写真库
  console.log('T7 防混乱：init 失败时写入安全降级');
  {
    // 构造一个会抛错的插件，模拟原生不可用的真实防混乱路径
    const g = {};
    g.Capacitor = { Plugins: { CapacitorSQLite: {
      initialize: () => Promise.reject(new Error('plugin broken')),
      createConnection: () => Promise.reject(new Error('plugin broken')),
      _getDB: () => null
    } }, isNativePlatform: () => true };
    g.localStorage = (() => { let s = {}; return { getItem: k => (k in s ? s[k] : null), setItem: (k, v) => { s[k] = String(v); }, removeItem: k => { delete s[k]; } }; })();
    g.crypto = globalThis.crypto;
    g.fetch = () => Promise.resolve({ json: () => Promise.resolve({}) });
    g.APP_CONFIG = { apiBaseUrl: '/api/v1' };
    const fn = new Function('window', dbSrc + '\nreturn window.DB;');
    g.DB = fn(g);
    const r = await g.DB.posters.set('x1', { poster: 'x' });
    assert(r === false, 'init 失败时 set 安全返回 false（不抛错、不裸写真库）');
    assert(g.DB.isAvailable() === false, 'isAvailable=false（已降级 localStorage）');
  }

  console.log('\n==== 结果: ' + pass + ' passed, ' + fail + ' failed ====');
  process.exit(fail ? 1 : 0);
}

main().catch(e => { console.error('测试异常:', e); process.exit(2); });
