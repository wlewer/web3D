// 验证技术雷达抓取节奏（3 天缓存 / 手动 30 分钟冷却 / 403 退避）是否真实生效
// 用法：node scripts/verify-tech-radar-cadence.mjs
const API = process.env.API_BASE || 'http://127.0.0.1:8000';

const login = async () => {
  const r = await fetch(`${API}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
  });
  const j = await r.json();
  return j.access_token || j.token || j.data?.access_token || '';
};

const main = async () => {
  const token = await login();
  if (!token) throw new Error('登录失败');
  const H = { Authorization: `Bearer ${token}` };

  const stats1 = await (await fetch(`${API}/api/v1/system/tech-radar/stats`, { headers: H })).json();
  console.log('1) stats:', JSON.stringify({
    total: stats1.total, last_refresh_at: stats1.last_refresh_at,
    refresh_days: stats1.refresh_days, manual_cooldown_min: stats1.manual_cooldown_min,
    next_refresh_at: stats1.next_refresh_at, cooldown_until: stats1.cooldown_until,
    rate_limited_until: stats1.rate_limited_until, rate_limited: stats1.rate_limited,
    cache_minutes: stats1.cache_minutes, stale: stats1.stale,
  }));

  const r1 = await (await fetch(`${API}/api/v1/system/tech-radar/refresh?force=true`, { method: 'POST', headers: H })).json();
  console.log('2) 手动刷新(第1次):', JSON.stringify({
    ok: r1.ok, skipped: r1.skipped, reason: r1.reason, hint: r1.hint,
    cooldown_until: r1.cooldown_until, rate_limited_until: r1.rate_limited_until,
    counts: r1.counts, errors: (r1.errors || []).slice(0, 2),
  }));

  const r2 = await (await fetch(`${API}/api/v1/system/tech-radar/refresh?force=true`, { method: 'POST', headers: H })).json();
  console.log('3) 手动刷新(立即第2次):', JSON.stringify({
    ok: r2.ok, skipped: r2.skipped, reason: r2.reason, hint: r2.hint,
  }));

  const r3 = await (await fetch(`${API}/api/v1/system/tech-radar/refresh?force=false`, { method: 'POST', headers: H })).json();
  console.log('4) 自动刷新(force=false):', JSON.stringify({
    ok: r3.ok, skipped: r3.skipped, reason: r3.reason, hint: r3.hint,
  }));

  const stats2 = await (await fetch(`${API}/api/v1/system/tech-radar/stats`, { headers: H })).json();
  console.log('5) stats after:', JSON.stringify({
    last_refresh_at: stats2.last_refresh_at, last_attempt_at: stats2.last_attempt_at,
    next_refresh_at: stats2.next_refresh_at, cooldown_until: stats2.cooldown_until,
    rate_limited: stats2.rate_limited, rate_limited_until: stats2.rate_limited_until,
    rate_remaining: stats2.rate_remaining, last_error: (stats2.last_error || '').slice(0, 120),
  }));
};

main().catch((e) => { console.error('FAIL:', e.message); process.exit(1); });
