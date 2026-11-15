#!/usr/bin/env node
// ════════════════════════════════════════════════════════════════════
// 打包配置链路闭环验证（2026-10-26，用户定稿"代码逻辑闭环分析好"）
//   链路：后台打包配置 → build-apk.mjs --pull 拉取 → 写 app-config.json
//         → SW 版本串递增（四文件一致）→ www 镜像同步（Android/鸿蒙）
//   方法：起 mock 后端返回 prod 配置 → 跑 build-apk.mjs --pull --no-build
//         → 断言每个环节产物 → 还原现场（不污染真实文件）。
//   不依赖真机 / 真实 Token / gradle（--no-build 跳过构建）。
// ════════════════════════════════════════════════════════════════════
import http from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CAP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'mobile-apps', 'capacitor-app');
const WWW = path.join(CAP, 'www');
const CFG = path.join(WWW, 'app-config.json');
const SW_FILES = ['index.html', 'create.html', 'viewer.html', 'sw.js'].map((f) => path.join(WWW, f));
const AND_CFG = path.join(CAP, 'android', 'app', 'src', 'main', 'assets', 'public', 'app-config.json');
const HAR_CFG = path.join(CAP, 'harmonyos', 'entry', 'src', 'main', 'resources', 'rawfile', 'www', 'app-config.json');
const PORT = 18099;

const MOCK = {
  env: 'prod',
  apiBase: 'https://api.example-test.com',
  webBase: 'https://www.example-test.com',
  buildVersion: '20261026z',
  note: '闭环验证',
};

let pass = 0, fail = 0;
function assert(name, cond, detail) {
  if (cond) { pass++; console.log('  ✅ ' + name); }
  else { fail++; console.log('  ❌ ' + name + (detail ? '  → ' + detail : '')); }
}

// ── 1) 备份现场 ──
const backup = readFileSync(CFG, 'utf8');
const swBackup = SW_FILES.map((f) => ({ f, s: readFileSync(f, 'utf8') }));

// ── 2) mock 后端 ──
const srv = http.createServer((req, res) => {
  if (req.url === '/api/v1/settings/mobile-build-config') {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ key: 'wb_mobile_build_config', value: MOCK }));
  } else { res.statusCode = 404; res.end('{}'); }
});
await new Promise((r) => srv.listen(PORT, r)); // 监听全部接口（绑 127.0.0.1 时子进程 fetch 偶发 failed）
console.log('mock 后端 :127.0.0.1:' + PORT);

// ── 3) 同进程调用打包脚本 main()（--pull --no-build；子进程 env 有差异故走 import）──
console.log('\n▶ build-apk.main({pull, noBuild})');
const { main } = await import('../mobile-apps/capacitor-app/build-apk.mjs');
process.env.W3D_API_BASE = 'http://127.0.0.1:' + PORT;
process.env.W3D_ADMIN_TOKEN = 'mock-token';
await main({ pull: true, noBuild: true });

// ── 4) 断言各环节 ──
console.log('\n断言：');
const cfg = JSON.parse(readFileSync(CFG, 'utf8'));
assert('① app-config.json ← 后台配置（env=prod）', cfg.env === MOCK.env, 'got ' + cfg.env);
assert('① app-config.json ← 后台配置（apiBase）', cfg.apiBase === MOCK.apiBase, 'got ' + cfg.apiBase);
assert('① 未涉及的键保留（useBackend）', cfg.useBackend === true);

const ver = MOCK.buildVersion;
const regs = swBackup.filter((x) => x.f.endsWith('.html')).map((x) => ({ f: x.f, s: readFileSync(x.f, 'utf8') }));
for (const { f, s } of regs) {
  const m = s.match(/navigator\.serviceWorker\.register\('\.\/sw\.js\?v=([^']+)'\)/);
  assert('② ' + path.basename(f) + ' register 版本串=' + ver, !!m && m[1] === ver, 'got ' + (m ? m[1] : 'null'));
}
const swS = readFileSync(path.join(WWW, 'sw.js'), 'utf8');
const mi = swS.match(/importScripts\('\.\/convert-sw\.js\?v=([^']+)'\)/);
assert('② sw.js importScripts 版本串=' + ver, !!mi && mi[1] === ver, 'got ' + (mi ? mi[1] : 'null'));
assert('② 版本串唯一（不同于旧 20261026b）', !regs.some(({ s }) => s.includes('?v=20261026b')));

const andCfg = JSON.parse(readFileSync(AND_CFG, 'utf8'));
assert('③ Android assets 镜像同步（env=prod）', andCfg.env === MOCK.env, 'got ' + andCfg.env);
const harCfg = JSON.parse(readFileSync(HAR_CFG, 'utf8'));
assert('③ 鸿蒙 rawfile 镜像同步（apiBase）', harCfg.apiBase === MOCK.apiBase, 'got ' + harCfg.apiBase);

// ── 5) 还原现场 ──
writeFileSync(CFG, backup);
for (const { f, s } of swBackup) writeFileSync(f, s);
console.log('\n现场已还原（app-config.json / SW 版本串恢复原值）');
srv.close();
console.log(fail === 0 ? '\n闭环验证全部通过 ✅（' + pass + ' 项断言）' : '\n存在失败 ❌ pass=' + pass + ' fail=' + fail);
process.exit(fail === 0 ? 0 : 1);
