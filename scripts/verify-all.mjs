/**
 * verify-all.mjs —— 一键跑完所有验收脚本（门禁 + 端到端），产出可核账的验收证据
 *
 * 用法（项目根目录）：
 *   node scripts/verify-all.mjs            # 默认跳过在线评测（省钱）
 *   ONLINE_EVAL=1 node scripts/verify-all.mjs
 *
 * 产物：docs/04-开发文档/验收证据-<YYYY-MM-DD>.md（每条命令 + 退出码 + 耗时 + 末几行输出）
 * 退出码：任一失败 = 1。
 */
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')), '..');
const FE = path.join(ROOT, 'src', 'web-frontend');
const PY = process.env.PY || 'py';

const steps = [
  { name: '后端单测（全量）', cmd: PY, args: ['-m', 'pytest', 'tests/', '-q', '--ignore=tests/test_import_smoke.py'], cwd: path.join(ROOT, 'backend'), timeout: 420_000 },
  { name: '前端类型检查', cmd: 'npx', args: ['tsc', '-b'], cwd: FE, timeout: 420_000 },
  { name: '智能体单测/守卫', cmd: 'npx', args: ['vitest', 'run', 'src/agent/__tests__', '--reporter=dot'], cwd: FE, timeout: 420_000 },
  { name: '离线契约门禁', cmd: PY, args: ['scripts/agent_eval.py'], cwd: ROOT, timeout: 180_000 },
  { name: 'E2E·模型管理连通性', script: 'verify-model-test-ui.mjs', timeout: 300_000 },
  { name: 'E2E·AI 参数顾问自检', script: 'verify-settings-ai-llm-ui.mjs', timeout: 300_000 },
  { name: 'E2E·静默规则', script: 'verify-health-silence.mjs', timeout: 300_000 },
  { name: 'E2E·前端异常页签', script: 'verify-frontend-errors-ui.mjs', timeout: 300_000 },
  { name: 'E2E·后端异常采集', script: 'verify-backend-error-capture.mjs', timeout: 300_000 },
  { name: 'E2E·巡检→AI 诊断', script: 'verify-health-agent-handoff.mjs', timeout: 420_000 },
  { name: 'E2E·诊断卡留存', script: 'verify-health-diagnosis.mjs', timeout: 420_000 },
  { name: 'E2E·AI 按指令静默', script: 'verify-agent-silence.mjs', timeout: 420_000 },
  { name: 'E2E·仪表盘运行时指标', script: 'verify-dashboard-runtime-metric.mjs', timeout: 300_000 },
  { name: 'E2E·前端异常全链路', script: 'verify-error-reporting.mjs', timeout: 420_000 },
  { name: 'E2E·接口 5xx 采集', script: 'verify-api-error-reporting.mjs', timeout: 300_000 },
  { name: 'E2E·通知彩色分级', script: 'verify-notify-colors.mjs', timeout: 300_000 },
  { name: 'E2E·网关模型对话', script: 'verify-agent-gateway-chat.mjs', timeout: 420_000 },
  { name: 'E2E·手机端布局（设备模式）', script: 'verify-admin-mobile-layout.mjs', timeout: 300_000 },
  { name: 'E2E·切页中止不误报', script: 'verify-abort-noise.mjs', timeout: 240_000 },
  { name: 'E2E·进程自证可见', script: 'verify-runtime-witness.mjs', timeout: 240_000 },
];

if (process.env.ONLINE_EVAL === '1') {
  steps.push({
    name: '在线评测（真模型 9 题）',
    cmd: 'npx',
    args: ['vitest', 'run', 'src/agent/__tests__/online.eval.test.ts', '--testTimeout=180000', '--reporter=dot'],
    cwd: FE, timeout: 900_000,
  });
}

const results = [];
for (const s of steps) {
  const cmd = s.script ? 'node' : s.cmd;
  const args = s.script ? [`scripts/${s.script}`] : s.args;
  const cwd = s.script ? ROOT : s.cwd;
  const t0 = Date.now();
  console.log(`\n=== ${s.name} ===`);
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf-8',
    timeout: s.timeout,
    // ★ Windows 下 Python 子进程 stdout 默认 GBK：输出 ✅/中文会 UnicodeEncodeError（实测踩过）
    env: {
      ...process.env,
      NODE_PATH: path.join(ROOT, 'node_modules'),
      ONLINE_EVAL: process.env.ONLINE_EVAL || '',
      PYTHONIOENCODING: 'utf-8',
      PYTHONUTF8: '1',
    },
    shell: process.platform === 'win32',
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const tail = out.trim().split('\n').slice(-8).join('\n');
  const ok = r.status === 0;
  results.push({ name: s.name, ok, ms: Date.now() - t0, code: r.status, tail });
  console.log(ok ? '✅ 通过' : `❌ 失败（exit=${r.status}）`);
  if (!ok) console.log(tail);
}

const passed = results.filter((r) => r.ok).length;
const day = new Date().toISOString().slice(0, 10);
const md = [
  `# 验收证据（${day}）`,
  '',
  `- 通过：**${passed}/${results.length}**`,
  `- 环境：本地 dev（前端 5173 / 后端 8000）；手机端一律 Chrome 设备模式口径（Playwright devices['iPhone 13']）`,
  '',
  '| # | 项目 | 结果 | 耗时(s) | 末行 |',
  '|:--|:---|:---|:---|:---|',
  ...results.map((r, i) => `| ${i + 1} | ${r.name} | ${r.ok ? '✅' : '❌'} | ${(r.ms / 1000).toFixed(1)} | ${(r.tail.split('\n').pop() || '').replace(/\|/g, '/').slice(0, 80)} |`),
  '',
  '## 明细',
  '',
  ...results.map((r) => `### ${r.name} ${r.ok ? '✅' : '❌'}\n\`\`\`\n${r.tail}\n\`\`\`\n`),
].join('\n');

const out = path.join(ROOT, 'docs', '04-开发文档', `验收证据-${day}.md`);
writeFileSync(out, md, 'utf-8');
console.log(`\n===== ${passed}/${results.length} 通过 =====\n📄 ${out}`);
process.exit(passed === results.length ? 0 : 1);
