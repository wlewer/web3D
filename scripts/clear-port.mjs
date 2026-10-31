// 清障脚本：释放开发端口（默认 5173）—— 2026-10-27 用户定稿「5173 固定不能动，有冲突必须杀掉」
// ─────────────────────────────────────────────────────────────────────────────
// 背景：Windows 上 WPS 云服务(wpscloudsvr.exe) 等第三方进程会把 5173 抢作出站连接的
//       源端口（ESTABLISHED 长连），导致 vite strictPort 绑定失败。
// 行为：找到占用该端口的所有 PID → 解析进程名 → 按【护栏名单】过滤 → 逐个 taskkill。
// 护栏（绝不杀）：
//   · node.exe / electron.exe —— 可能是我们自己的 vite / IDE 本体（只警告不动手）
//   · Windows 关键系统进程（System/lsass/cssrss/…）
//   · 本脚本自身进程树
// 用法：node scripts/clear-port.mjs [port=5173]
// 退出码：0=端口已可用（含原本就空闲）；1=仍被占用（护栏拦截，输出人工处理建议）
import { execSync, spawnSync } from 'node:child_process';

const PORT = String(process.argv[2] || '5173');
const SELF_PID = process.pid;

// Windows 关键系统进程（杀了会蓝屏/系统不稳），绝不触碰
const SYSTEM_PROTECT = new Set([
  'system', 'idle', 'registry', 'smss.exe', 'csrss.exe', 'wininit.exe', 'winlogon.exe',
  'services.exe', 'lsass.exe', 'svchost.exe', 'explorer.exe', 'dwm.exe', 'fontdrvhost.exe',
]);
// 我们自己的技术栈（误杀=自杀），只警告
const SELF_STACK = new Set(['node.exe', 'electron.exe', 'codebuddy.exe']);

function netstatHolders(port) {
  let out = '';
  try { out = execSync('netstat -ano -p tcp', { encoding: 'utf8' }); } catch (e) { return []; }
  const pids = new Set();
  for (const line of out.split('\n')) {
    // 形如：TCP 192.168.2.5:5173 1.2.3.4:11111 ESTABLISHED 31492
    const m = line.trim().match(new RegExp('(?:^|\\s)(?:\\[::\\]|[^\\s]+):' + port + '\\s+[^\\s]+\\s+(\\w+)\\s+(\\d+)\\s*$', 'i'));
    if (m && /LISTENING|ESTABLISHED|SYN_SENT|SYN_RECEIVED/i.test(m[1]) && Number(m[2]) > 0) pids.add(m[2]);
  }
  return [...pids];
}

function imageOf(pid) {
  try {
    const out = execSync(`tasklist /FI "PID eq ${pid}" /FO CSV /NH`, { encoding: 'utf8' });
    const m = out.match(/"([^"]+)"/);
    return m ? m[1] : 'unknown';
  } catch (e) { return 'unknown'; }
}

function kill(pid) {
  const r = spawnSync('taskkill', ['/F', '/T', '/PID', String(pid)], { encoding: 'utf8' });
  return r.status === 0;
}

const holders = netstatHolders(PORT);
if (!holders.length) {
  console.log(`[clear-port] 端口 ${PORT} 当前空闲，无需清障 ✅`);
  process.exit(0);
}
console.log(`[clear-port] 端口 ${PORT} 被占用，开始清障：`);
let blocked = [];
for (const pid of holders) {
  if (Number(pid) === SELF_PID) { console.log(`  跳过 PID ${pid}（本脚本自身）`); continue; }
  const img = imageOf(pid);
  const low = img.toLowerCase();
  if (SELF_STACK.has(low)) {
    console.log(`  ⚠️ 跳过 PID ${pid} ${img} —— 属于我们自己的技术栈（可能是另一个 vite / IDE 本体），请人工确认后关闭`);
    blocked.push(`${img}(PID ${pid})`);
    continue;
  }
  if (SYSTEM_PROTECT.has(low)) {
    console.log(`  ⛔ 跳过 PID ${pid} ${img} —— Windows 关键系统进程，禁止触碰`);
    blocked.push(`${img}(PID ${pid})`);
    continue;
  }
  const ok = kill(pid);
  console.log(`  ${ok ? '✅ 已结束' : '❌ 结束失败'} PID ${pid} ${img}`);
  if (!ok) blocked.push(`${img}(PID ${pid})`);
}
// 复验
const remain = netstatHolders(PORT);
if (!remain.length) {
  console.log(`[clear-port] 端口 ${PORT} 已释放 ✅`);
  process.exit(0);
}
console.log(`[clear-port] ⚠️ 端口 ${PORT} 仍被占用：${remain.join(', ')}（含护栏拦截：${blocked.join('、') || '无'}）。请人工处理后再启动。`);
process.exit(1);
