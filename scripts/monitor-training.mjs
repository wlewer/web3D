/**
 * 训练整夜监控：每分钟记录一次进度；终态后自动调用日志体检并写报告。
 * 用法: node scripts/monitor-training.mjs <uid>
 */
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';

const uid = process.argv[2];
if (!uid) { console.error('usage: node scripts/monitor-training.mjs <uid>'); process.exit(2); }
const API = 'http://127.0.0.1:8000/api/v1';
const progressFile = `.workbuddy/train-progress-${uid}.log`;
const reportFile = `.workbuddy/training-report-${uid}.md`;

function append(line) {
  fs.appendFileSync(progressFile, `${new Date().toISOString()} ${line}\n`);
}

append('monitor start');
let final = null;
for (;;) {
  try {
    const r = await fetch(`${API}/experimental/task/${uid}`);
    const j = await r.json();
    const d = j?.data || j;
    const line = `progress=${d?.progress ?? '?'} status=${d?.status ?? '?'} step=${d?.step_info || d?.message || ''}`.slice(0, 180);
    append(line);
    if (['completed', 'success', 'failed', 'cancelled'].includes(String(d?.status))) { final = d; break; }
    if (d?.result_url) { final = d; break; }
  } catch (e) {
    append(`poll-error ${String(e).slice(0, 120)}`);
  }
  await new Promise((res) => setTimeout(res, 60000));
}
append(`final ${JSON.stringify({ status: final?.status, progress: final?.progress, result_url: final?.result_url })}`);

let audit = null;
try {
  const out = execFileSync(process.execPath, ['scripts/analyze-training-log.mjs', uid], { encoding: 'utf8' });
  audit = out;
  fs.appendFileSync(progressFile, `\n[audit]\n${out}\n`);
} catch (e) {
  fs.appendFileSync(progressFile, `\n[audit-error] ${String(e).slice(0, 300)}\n`);
}

const logFile = `backend/logs/opensplat/${uid}.log`;
const lines = fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n') : [];
const first = lines.find((l) => l.includes('PROGRESS=')) || '';
const last = [...lines].reverse().find((l) => l.includes('PROGRESS=')) || '';
const total = [...lines].reverse().find((l) => l.includes('耗时=')) || '';
const report = `# 训练闭环报告 · ${uid}\n\n` +
  `- 终态：${final?.status ?? 'unknown'}\n` +
  `- 产物：${final?.result_url ?? '（见任务详情）'}\n` +
  `- 日志：${logFile}\n` +
  `- 首条进度：${first}\n` +
  `- 末条进度：${last}\n` +
  `- 总耗时行：${total}\n\n` +
  `## 素材体检\n\n\`\`\`\n${audit ?? '（失败）'}\n\`\`\`\n`;
fs.writeFileSync(reportFile, report);
console.log(`DONE ${final?.status} report=${reportFile}`);
