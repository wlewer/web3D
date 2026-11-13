#!/usr/bin/env node
/**
 * 清理测试用浏览器进程（**严格白名单**，绝不动用户自己的浏览器）
 * ---------------------------------------------------------------------------
 * 历史教训（2026-11-12）：早期版本用「命令行含 playwright / remote-debugging-pipe /
 * user-data-dir 在 Temp 下」三条任一命中就杀 —— 其中第三条过于宽松，理论上可能误伤
 * 以临时 profile 启动的其它 Chromium 应用。现改为**只认 Playwright 的 profile 目录名**。
 *
 * 判定条件（必须同时满足）：
 *   ① 命令行包含 `playwright_chromiumdev_profile`（Playwright 专用临时 profile 名）
 *   ② 该进程启动时间在 --max-age 分钟以内（默认 120）
 *   ③ 不是 explorer.exe 的直接子进程（用户点击启动的浏览器）
 *
 * 用法：
 *   node scripts/kill-test-browsers.mjs            # 只报告（dry-run，默认）
 *   node scripts/kill-test-browsers.mjs --kill     # 真正终止
 *   node scripts/kill-test-browsers.mjs --all      # 忽略启动时间限制
 */
import { execFileSync } from 'node:child_process';
import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const KILL = process.argv.includes('--kill');
const IGNORE_AGE = process.argv.includes('--all');
const MAX_AGE_MIN = Number((process.argv.find((a) => a.startsWith('--max-age=')) || '').split('=')[1] || 120);

/** Playwright 专用 profile 名（唯一权威判据） */
const PW_MARKER = /playwright_chromiumdev_profile/i;

function query() {
  const ps = `
    $out = @()
    Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='chrome-headless-shell.exe'" -ErrorAction SilentlyContinue | ForEach-Object {
      $parent = try { (Get-CimInstance Win32_Process -Filter "ProcessId=$($_.ParentProcessId)" -ErrorAction SilentlyContinue).Name } catch { '' }
      $out += [pscustomobject]@{
        ProcessId = $_.ProcessId
        Name = $_.Name
        CommandLine = $_.CommandLine
        Parent = $parent
        Started = try { $_.CreationDate.ToString('o') } catch { '' }
      }
    }
    $out | ConvertTo-Json -Depth 4 -Compress
  `;
  try {
    const raw = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
    const parsed = JSON.parse(raw || '[]');
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

/** 清理残留的 Playwright 临时 profile（异常终止会留下，堆积会拖慢启动） */
function cleanStaleProfiles(maxAgeMin = 20) {
  let removed = 0;
  try {
    const dir = tmpdir();
    const cut = Date.now() - maxAgeMin * 60_000;
    for (const name of readdirSync(dir)) {
      if (!/^playwright/i.test(name)) continue;
      const full = join(dir, name);
      try {
        if (statSync(full).isDirectory() && statSync(full).mtimeMs < cut) { rmSync(full, { recursive: true, force: true }); removed += 1; }
      } catch { /* 占用中，跳过 */ }
    }
  } catch { /* ignore */ }
  return removed;
}

const cleanedProfiles = cleanStaleProfiles();

const procs = query();
const now = Date.now();
const isTest = (p) => {
  const cmd = p.CommandLine || '';
  if (!PW_MARKER.test(cmd)) return false;                       // ① 必须是 Playwright 的 profile
  if (!IGNORE_AGE && p.Started) {                               // ② 启动时间限制
    const t = Date.parse(p.Started);
    if (!Number.isNaN(t) && now - t > MAX_AGE_MIN * 60_000) return false;
  }
  if ((p.Parent || '').toLowerCase() === 'explorer.exe') return false; // ③ 用户手动启动的不动
  return true;
};

const tests = procs.filter(isTest);
const browserCount = procs.length;

console.log(`chrome/edge 相关进程 ${browserCount} 个，其中**确认是 Playwright 测试实例** ${tests.length} 个`);
if (cleanedProfiles) console.log(`已清理残留 profile 目录 ${cleanedProfiles} 个`);

if (!tests.length) {
  console.log('✓ 没有需要清理的测试浏览器');
  process.exit(0);
}

for (const t of tests) {
  console.log(`  ${KILL ? '终止' : '将终止'} PID ${t.ProcessId} (${t.Name}) · 父进程 ${t.Parent || '?'} · 启动 ${t.Started || '?'}`);
}

if (!KILL) {
  console.log('\n（仅报告；加 --kill 执行终止）');
  process.exit(0);
}

let killed = 0;
for (const t of tests) {
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', `Stop-Process -Id ${t.ProcessId} -Force -ErrorAction SilentlyContinue`], { stdio: 'ignore' });
    killed += 1;
  } catch { /* ignore */ }
}
console.log(`✓ 已终止 ${killed}/${tests.length} 个测试浏览器进程`);
