#!/usr/bin/env node
// ════════════════════════════════════════════════════════════════════
// Web3D 手机端 APK 打包脚本（2026-10-26，用户定稿）
//
//   环境信息在 admin 后台「手机端管理 → 打包配置」维护（唯一配置入口），
//   本脚本打 APK 前自动拉取写入 www/app-config.json —— 手机端环境由打包
//   固化（打包即定死），App 内零配置调整。
//
// 用法（在 mobile-apps/ 目录下）：
//   node build-apk.mjs                # 不拉配置，直接按现有 app-config.json 打包
//   node build-apk.mjs --pull         # 先从后台拉「打包配置」再打包
//   W3D_ADMIN_TOKEN=xxx node build-apk.mjs --pull
//   W3D_API_BASE=http://192.168.2.5:8000 node build-apk.mjs --pull
//
// 前置：后端已启动；--pull 需要 admin Token（环境变量 W3D_ADMIN_TOKEN）。
// ════════════════════════════════════════════════════════════════════
import { readFileSync, writeFileSync, copyFileSync, mkdirSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const CAP = path.resolve(path.dirname(fileURLToPath(import.meta.url)));           // mobile-apps/capacitor-app
const ROOT = path.resolve(CAP, '..', '..');                                       // web3D 项目根
const WWW = path.join(CAP, 'www');
const AND = path.join(CAP, 'android');
const AND_ASSETS = path.join(AND, 'app', 'src', 'main', 'assets', 'public');
const HAR_WWW = path.join(CAP, 'harmonyos', 'entry', 'src', 'main', 'resources', 'rawfile', 'www');

const cfgPath = path.join(WWW, 'app-config.json');
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));

function sh(cmd, cwd) {
  console.log('> ' + cmd + (cwd ? '  (cwd: ' + cwd + ')' : ''));
  execSync(cmd, { cwd, stdio: 'inherit', shell: true });
}
function robomirror(src, dst) {
  // robocopy 退出码 0-7 都是成功（1=有文件复制），≥8 才是错误；execSync 视非 0 为异常需容错
  try {
    execSync('robocopy "' + src + '" "' + dst + '" /MIR /NFL /NDL /NJH /NJS /NP', { shell: true, stdio: 'ignore' });
  } catch (e) {
    if ((e.status | 0) >= 8) throw e;
  }
  console.log('  已镜像同步: ' + dst);
}
function bumpSwVersion(ver) {
  // ★ SW 版本串铁律：改了 sw.js / convert-sw.js 内容必须同步递增三页 register + importScripts 的 ?v=
  //   本脚本按「整次打包」递增一次（版本串由后台 buildVersion 或日期给出）。
  const files = ['index.html', 'create.html', 'viewer.html', 'sw.js'].map((f) => path.join(WWW, f));
  for (const f of files) {
    let s = readFileSync(f, 'utf8');
    s = s.replace(/sw\.js\?v=[0-9a-zA-Z]+/g, 'sw.js?v=' + ver)
         .replace(/convert-sw\.js\?v=[0-9a-zA-Z]+/g, 'convert-sw.js?v=' + ver);
    writeFileSync(f, s);
  }
  console.log('  SW 版本串已同步为 ?v=' + ver + '（index/create/viewer + importScripts）');
}

// 主流程封装为可导出函数：CLI 直接跑，也可被测试脚本 import 同进程调用
// （闭环验证 tests/verify_build_config.mjs import 后传 opts，避免子进程环境差异）。
export async function main(opts = {}) {
  const doPull = !!opts.pull;
  const noBuild = !!opts.noBuild; // 闭环验证用：只拉配置+同步资源，不跑 gradle
  const backend = (process.env.W3D_API_BASE || cfg.apiBase || 'http://127.0.0.1:8000').replace(/\/+$/, '');
  const token = process.env.W3D_ADMIN_TOKEN || '';
  const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, '');

  // ① 从后台拉「打包配置」写入 app-config.json（--pull 时）
  if (doPull) {
    console.log('[1/5] 拉取后台打包配置（' + backend + '/api/v1/settings/mobile-build-config）...');
    let r;
    try {
      r = await fetch(backend + '/api/v1/settings/mobile-build-config', {
        headers: token ? { Authorization: 'Bearer ' + token } : {},
      });
    } catch (e) {
      // 网络层失败必须带出底层原因（cause.code：ECONNREFUSED / ENOTFOUND 等），否则无法诊断
      console.error('  拉取失败（网络）：' + (e.cause && e.cause.code ? e.cause.code + ' ' : '') + e.message);
      throw e;
    }
    if (!r.ok) {
      console.error('  拉取失败 HTTP ' + r.status + (token ? '' : ' —— 未设置 W3D_ADMIN_TOKEN 环境变量'));
      throw new Error('HTTP ' + r.status);
    }
    const j = await r.json();
    const v = j.value || {};
    cfg.env = v.env || cfg.env || 'dev';
    if (v.apiBase) cfg.apiBase = v.apiBase;
    if (v.webBase) cfg.webBase = v.webBase;
    writeFileSync(cfgPath, JSON.stringify(cfg, null, 2) + '\n');
    console.log('  app-config.json ← env=' + cfg.env + '  apiBase=' + cfg.apiBase);
    // ★ 默认版本串必须唯一：同一天多次打包若都叫 20261026a，SW 更新检测会因 URL
    //   相同而被 WebView 缓存跳过 → 铁律失效。无 buildVersion 时用日期+时间尾缀。
    bumpSwVersion(v.buildVersion || (dateTag + 'v' + Math.floor(Date.now() / 1000).toString(36).slice(-4)));
  }

  // ② 同步 www → Android assets + 鸿蒙 rawfile
  console.log('[2/5] 同步 www → Android assets / 鸿蒙 rawfile ...');
  mkdirSync(AND_ASSETS, { recursive: true });
  robomirror(WWW, AND_ASSETS);
  mkdirSync(HAR_WWW, { recursive: true });
  robomirror(WWW, HAR_WWW);

  // ③ gradle 打 APK（--no-build 跳过：闭环验证只验配置拉取与资源同步）
  if (noBuild) {
    console.log('[3/5] --no-build：跳过 gradle（闭环验证模式）');
    console.log('[5/5] 完成（no-build 模式，无产物）✅');
    console.log('  环境: env=' + cfg.env + '  apiBase=' + cfg.apiBase);
    return;
  }
  console.log('[3/5] gradlew assembleDebug ...');
  sh('gradlew.bat assembleDebug --console=plain --no-daemon', AND);

  // ④ 拷产物
  console.log('[4/5] 拷贝产物 ...');
  const src = path.join(AND, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  const out = path.join(CAP, '..', 'web3d-capture-' + dateTag + '-debug.apk');
  copyFileSync(src, out);
  const mb = (statSync(out).size / 1048576).toFixed(1);

  console.log('[5/5] 完成 ✅');
  console.log('  APK: ' + out + '  (' + mb + ' MB)');
  console.log('  环境: env=' + cfg.env + '  apiBase=' + cfg.apiBase);
}

const __isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (__isCli) {
  const args = new Set(process.argv.slice(2));
  main({ pull: args.has('--pull'), noBuild: args.has('--no-build') })
    .catch((e) => { console.error('打包失败：', e.message); process.exit(1); });
}
