// PC 前端 vite dev 启动探针（单脚本·规则210）：验证 strictPort:false 修复后可正常启动。
// 直接 spawn vite.js（绕过 cmd 层，kill 干净），探测 Local: 端口后 HTTP 探活，自动退出。
import { spawn } from 'node:child_process';
import http from 'node:http';

const CWD = 'src/web-frontend';
const child = spawn(process.execPath, ['../../node_modules/vite/bin/vite.js'], {
  cwd: CWD, stdio: ['ignore', 'pipe', 'pipe'],
});
let out = '', port = null, done = false;

const timer = setTimeout(() => finish(new Error('25s 内未检测到 dev server 就绪')), 25000);
function finish(err) {
  if (done) return; done = true; clearTimeout(timer);
  try { child.kill(); } catch (e) {}
  if (err) console.log('[vite 输出尾部]\n' + out.slice(-600));
  console.log(err ? ('❌ FAIL：' + err.message) : ('✅ PASS：vite dev 正常启动 @ http://localhost:' + port));
  setTimeout(() => process.exit(err ? 1 : 0), 300);
}
child.stdout.on('data', d => {
  out += d.toString();
  const plain = out.replace(/\x1b\[[0-9;]*m/g, '');   // 剥 ANSI 色码（vite 输出带色）
  const m = plain.match(/localhost:(\d+)/);
  if (m && !port) {
    port = m[1];
    const req = http.get('http://localhost:' + port + '/', res => {
      finish(res.statusCode === 200 ? null : new Error('HTTP ' + res.statusCode));
    });
    req.on('error', e => { /* vite 可能刚打印还没 listen，1s 后重试一次 */ setTimeout(() => {
      const r2 = http.get('http://localhost:' + port + '/', res2 => finish(res2.statusCode === 200 ? null : new Error('HTTP ' + res2.statusCode)));
      r2.on('error', e2 => finish(new Error('探活失败 ' + e2.message)));
    }, 1500); });
  }
});
child.stderr.on('data', d => { out += d.toString(); });
child.on('exit', code => { if (!done && code && code !== 0) finish(new Error('vite 提前退出 code=' + code + '\n' + out.slice(-400))); });
