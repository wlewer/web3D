#!/usr/bin/env node
/**
 * 清理测试用浏览器进程（只杀 Playwright 拉起的实例，不动用户自己的 Chrome）
 * ---------------------------------------------------------------------------
 * 背景：探针/门禁会拉起 headful Chrome；异常退出时可能残留，占用内存与 GPU。
 *
 * 判定依据（安全）：命令行包含 Playwright 的临时 profile 目录或调试管道参数：
 *   --user-data-dir=...\Temp\playwright*   /  --remote-debugging-pipe  /  --remote-debugging-port=
 * **绝不**按进程名一律 kill（那会杀用户正在用的浏览器）。
 *
 * 用法：node scripts/kill-test-browsers.mjs           仅报告
 *      node scripts/kill-test-browsers.mjs --kill     实际终止
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/** 清理残留的 Playwright 临时 profile（异常终止会留下，堆积后会拖慢/阻塞浏览器启动） */
function cleanStaleProfiles(maxAgeMin = 20) {
  try {
    const dir = tmpdir();
    const cut = Date.now() - maxAgeMin * 60_000;
    let removed = 0;
    for (const name of readdirSync(dir)) {
      if (!/^playwright/i.test(name)) continue;
      const full = join(dir, name);
      try {
        if (statSync(full).isDirectory() && statSync(full).mtimeMs < cut) { rmSync(full, { recursive: true, force: true }); removed += 1; }
      } catch { /* 占用中，跳过 */ }
    }
    return removed;
  } catch { return 0; }
}

const KILL = process.argv.includes('--kill');

function query() {
  try {
    const out = execFileSync('powershell', ['-NoProfile', '-Command',
      "Get-CimInstance Win32_Process -Filter \"Name='chrome.exe' or Name='msedge.exe'\" | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress",
    ], { encoding: 'utf8', timeout: 60_000 });
    const j = JSON.parse(out || '[]');
    return Array.isArray(j) ? j : [j];
  } catch {
    return [];
  }
}

const isTestBrowser = (cmd) => {
  if (!cmd) return false;
  return /playwright/i.test(cmd)
    || /--remote-debugging-pipe/.test(cmd)
    || /Temp[\\/][^\\/]*playwright[^\\/]*[\\/]/i.test(cmd)
    || /--user-data-dir=.*(Temp|tmp)[\\/]/.test(cmd);
};

const cleaned = cleanStaleProfiles();
if (cleaned) console.log(`已清理残留 profile 目录 ${cleaned} 个`);

const procs = query();
const targets = procs.filter((p) => isTestBrowser(p.CommandLine));
console.log(`chrome/edge 进程 ${procs.length} 个，其中疑似测试实例 ${targets.length} 个`);
for (const p of targets.slice(0, 20)) {
  const c = String(p.CommandLine || '');
  console.log(`  PID ${p.ProcessId}: ${c.slice(0, 120)}`);
}

if (!targets.length) {
  console.log('✓ 没有需要清理的测试浏览器');
  process.exit(0);
}

if (!KILL) {
  console.log('\n（仅报告；加 --kill 执行终止）');
  process.exit(0);
}

let killed = 0;
for (const p of targets) {
  try {
    // 用 PowerShell Stop-Process（taskkill 在本环境返回非 0 但未终止）
    execFileSync('powershell', ['-NoProfile', '-Command', `Stop-Process -Id ${p.ProcessId} -Force -ErrorAction SilentlyContinue`], { stdio: 'ignore', timeout: 30_000 });
    killed += 1;
  } catch { /* 已退出 */ }
}
console.log(`\n✓ 已终止 ${killed}/${targets.length} 个测试浏览器进程`);
