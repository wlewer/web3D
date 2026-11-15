/**
 * 验收：作业历史的产物路径 + 「点开定位到文件」能力（2026-11-12 用户要求）
 * ------------------------------------------------------------------
 * 用法：node scripts/verify-ops-reveal.mjs
 *   1) /system/ops/jobs 每条成功作业带 files[]（path/exists/size），历史作业已按时间窗补录；
 *   2) POST /system/ops/reveal 真能在本机打开文件管理器（explorer /select）；
 *   3) 越界路径（仓库外）与不存在路径必须被拒绝——这个能力不能变成任意路径探测口。
 */
const API = process.env.API_URL || 'http://127.0.0.1:8000';
const fails = [];
const ok = (cond, label, extra = '') => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${extra ? '  · ' + extra : ''}`);
  if (!cond) fails.push(label);
};

const main = async () => {
  const lr = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
  });
  const token = (await lr.json())?.data?.access_token;
  if (!token) throw new Error('登录失败');
  const H = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const call = async (path, opt = {}) => {
    const r = await fetch(API + path, { headers: H, ...opt });
    return { status: r.status, body: await r.json().catch(() => null) };
  };

  const j = await call('/api/v1/system/ops/jobs?limit=20');
  const jobs = j.body?.items || [];
  ok(j.status === 200 && jobs.length > 0, '作业列表可用', `${jobs.length} 条`);
  const withFiles = jobs.filter((x) => (x.files || []).length > 0);
  const successJobs = jobs.filter((x) => x.status === 'success' && x.kind !== 'selfcheck');
  ok(withFiles.length > 0, '作业带产物路径', `${withFiles.length}/${jobs.length} 条有 files`);
  ok(successJobs.every((x) => (x.files || []).length > 0), '成功作业全部有产物（历史已补录）',
    successJobs.map((x) => `${x.kind}:${(x.files || []).length}`).join(' '));
  const allFiles = withFiles.flatMap((x) => x.files);
  ok(allFiles.every((f) => !!f.path), '产物都带完整路径');
  const cleaned = allFiles.filter((f) => !f.exists);
  console.log(`     其中已清理（点击退到所在目录）：${cleaned.length} 个，存在可点：${allFiles.length - cleaned.length} 个`);
  const sample = withFiles.flatMap((x) => x.files).find((f) => !f.is_dir);
  console.log('     样例产物：', sample ? `${sample.path} (${sample.size_mb}MB)` : '(无文件类产物)');

  // 真开一次文件管理器（用户要的就是"点开弹出文件目录"）
  if (sample) {
    const r = await call('/api/v1/system/ops/reveal', { method: 'POST', body: JSON.stringify({ path: sample.path }) });
    ok(r.status === 200 && r.body?.ok === true, 'reveal 打开文件管理器成功', r.body?.path || '');
  }
  const dir = withFiles.flatMap((x) => x.files).find((f) => f.is_dir);
  if (dir) {
    const r = await call('/api/v1/system/ops/reveal', { method: 'POST', body: JSON.stringify({ path: dir.path }) });
    ok(r.status === 200 && r.body?.ok === true, 'reveal 目录成功', r.body?.path || '');
  }

  // 安全边界
  const outside = await call('/api/v1/system/ops/reveal', { method: 'POST', body: JSON.stringify({ path: 'C:\\Windows' }) });
  ok(outside.body?.ok === false, '仓库外路径被拒绝', String(outside.body?.error).slice(0, 40));
  const missing = await call('/api/v1/system/ops/reveal', { method: 'POST', body: JSON.stringify({ path: 'outputs/ops/no-such-dir/x.zip' }) });
  ok(missing.body?.ok === false, '产物与目录都不存在被拒绝', String(missing.body?.error).slice(0, 40));
  const trav = await call('/api/v1/system/ops/reveal', { method: 'POST', body: JSON.stringify({ path: 'backend/..\\..\\..\\Windows' }) });
  ok(trav.body?.ok === false, '路径穿越被拒绝', String(trav.body?.error).slice(0, 40));

  // 已清理产物：退一步打开所在目录（不能静默无反应）
  if (cleaned.length) {
    const r = await call('/api/v1/system/ops/reveal', { method: 'POST', body: JSON.stringify({ path: cleaned[0].path }) });
    ok(r.body?.ok === true && r.body?.fallback === 'parent', '已清理产物 → 打开所在目录', r.body?.path || '');
  }

  // 产物清单带 path（顶部指标可点）
  const a = await call('/api/v1/system/ops/artifacts');
  ok(!!a.body?.convert_sql?.[0]?.path && !!a.body?.source_zip?.[0]?.path, '产物清单带完整 path');

  console.log(fails.length ? `\n${fails.length} 项未通过` : '\n全部通过');
  process.exit(fails.length ? 1 : 0);
};
main().catch((e) => { console.error('ERR', e); process.exit(1); });
