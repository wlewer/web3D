/**
 * 运维中心验收（任务管理 + 运维管理 + 巡检监督）
 * ------------------------------------------------------------------
 * 用法：node scripts/verify-ops-center.mjs
 *   PACK=1 node scripts/verify-ops-center.mjs   # 额外真实跑一次后端打包（需要 Docker；会真构建）
 *
 * 覆盖：summary / db 状态 / 任务列表 / 手动执行 + 执行记录 / cron 非法拒绝 /
 *       打包白名单 / 调度器启停 / 巡检 ops_jobs 是否把失败暴露出来。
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

  const s = await call('/api/v1/system/ops/summary');
  ok(s.status === 200 && !!s.body?.db, 'summary 可用', `engine=${s.body?.db?.engine} tables=${s.body?.db?.tables}`);
  ok(typeof s.body?.scheduler?.running === 'boolean', '调度器状态可读', `running=${s.body?.scheduler?.running}`);

  const d = await call('/api/v1/system/ops/db');
  ok(d.status === 200 && ['sqlite', 'postgresql'].includes(d.body?.engine), '数据库状态可用',
    `${d.body?.engine} ${d.body?.size_mb ?? '-'}MB ${d.body?.url_masked || ''}`);

  const t = await call('/api/v1/system/ops/tasks');
  const codes = (t.body?.items || []).map((x) => x.code);
  ok(codes.includes('log_cleanup') && codes.includes('health_check'), '内置任务已就绪', codes.join(','));

  // cron 非法要被拒（防止存坏表达式）
  const bad = await call('/api/v1/system/ops/tasks', {
    method: 'POST', body: JSON.stringify({ code: 'verify_bad', name: '非法cron', cron: 'oops', handler: 'log_cleanup' }),
  });
  ok(bad.body?.ok === false, '非法 cron 被拒绝', bad.body?.error || '');

  // 手动执行 + 执行记录
  const run = await call('/api/v1/system/ops/tasks/log_cleanup/run', { method: 'POST' });
  ok(run.status === 200 && run.body?.ok === true, '手动执行成功',
    `${run.body?.status} ${run.body?.duration_ms}ms ${JSON.stringify(run.body?.result || {})}`);
  const runs = await call('/api/v1/system/ops/runs?limit=5');
  ok((runs.body?.items || []).some((r) => r.code === 'log_cleanup' && r.status === 'success'), '执行记录已留痕',
    (runs.body?.items || []).map((r) => `${r.code}/${r.status}`).join(' '));

  // 打包：不支持的 kind 必须拒绝（安全）
  const badPack = await call('/api/v1/system/ops/pack', {
    method: 'POST', body: JSON.stringify({ kind: 'shutdown -h now', confirm: true }),
  });
  ok(badPack.body?.ok === false, '打包白名单拒绝未知类型', badPack.body?.error || '');

  if (process.env.PACK === '1') {
    const p = await call('/api/v1/system/ops/pack', {
      method: 'POST', body: JSON.stringify({ kind: 'pack_backend', confirm: true }),
    });
    ok(p.body?.ok === true, '打包作业已创建', p.body?.job_id || '');
    await new Promise((r) => setTimeout(r, 8000));
    const jobs = await call('/api/v1/system/ops/jobs?limit=3');
    const j = (jobs.body?.items || [])[0];
    ok(!!j && ['running', 'success', 'failed'].includes(j.status), '打包作业状态可查',
      `${j?.status} ${j?.message || ''}`);
    if (j) {
      const lg = await call(`/api/v1/system/ops/jobs/${j.id}/log?tail=20`);
      ok(Array.isArray(lg.body?.lines), '构建日志可读', `${(lg.body?.lines || []).length} 行`);
    }
  }

  // 调度器启停
  const stop = await call('/api/v1/system/ops/scheduler/stop', { method: 'POST' });
  ok(stop.body?.state?.running === false || stop.body?.ok === true, '调度器可停止');
  const start = await call('/api/v1/system/ops/scheduler/start', { method: 'POST' });
  ok(start.body?.ok === true, '调度器可启动');

  // 巡检监督
  const hc = await call('/api/v1/system/health/checks?kinds=ops_jobs&persist=false');
  ok((hc.body?.checks_run || []).includes('ops_jobs'), '巡检项 ops_jobs 已注册并执行',
    `issues=${(hc.body?.issues || []).length}`);

  console.log(`\n${fails.length ? '❌ 失败：' + fails.join(' | ') : '✅ 全部通过'}`);
  process.exit(fails.length ? 1 : 0);
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
