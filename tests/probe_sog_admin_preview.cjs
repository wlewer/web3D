/*
 * 端到端验证：admin 预览组件修复后，知天下 SOG 单文件（model.sog）经 viewer26 iframe 加载。
 * 判据（记忆铁律）：看 viewer:first-frame / phase=L4 done=true；无头 SwiftShader 可能出不了
 * 首帧（既有认知），故最低验收 = 引擎发起 model.sog 请求且全程无解析错误/JS 异常。
 */
const { chromium } = require('playwright');

(async () => {
  const SOG = '/static-models/supersplat/6l77zegl/model.sog';
  const VIEWER = 'http://localhost:8000/static/supersplat-viewer26/index.html';
  const url = `${VIEWER}?content=${encodeURIComponent(SOG)}&fmt=sog&webgl=1&noanim=1&ministats=true&fullload=1&budget=16`;

  const b = await chromium.launch({ headless: true, args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader'] });
  const p = await b.newPage();
  const logs = [], reqs = [], errs = [];
  p.on('console', m => logs.push('[' + m.type() + '] ' + m.text()));
  p.on('pageerror', e => errs.push(e.message));
  p.on('request', r => { if (/model\.sog|content=/.test(r.url())) reqs.push(r.url().slice(0, 120)); });

  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await p.waitForTimeout(25000);

  const sogFetched = reqs.some(u => u.includes('model.sog') || u.includes('6l77zegl'));
  const parseErr = logs.filter(t => /invalid|parse.*fail|EOCDR|Unexpected|not a (valid|zip)|bad magic/i.test(t));
  const firstFrame = logs.some(t => /viewer:first-frame/.test(t));
  const phaseL4 = logs.some(t => /phase=L4 done=true/.test(t));
  const dataReady = (logs.find(t => /dataReady=true/.test(t)) || '').slice(0, 60);

  console.log('引擎请求 model.sog :', sogFetched ? '✔ 已发起' : '❌ 未发起');
  console.log('相关请求(去重)    :', JSON.stringify([...new Set(reqs)].slice(0, 3)));
  console.log('SOG 解析错误      :', parseErr.length ? '❌ ' + parseErr.slice(0, 2).join(' | ') : '✔ 无');
  console.log('JS 异常           :', errs.length ? '❌ ' + errs.slice(0, 2).join(' | ') : '✔ 无');
  console.log('dataReady=true    :', dataReady ? '✔ ' + dataReady : '（未见，无头软渲染可能未到）');
  console.log('首帧/L4（真机KPI）:', firstFrame ? '✔ first-frame' : (phaseL4 ? '✔ L4 done' : '⚠ 无头未出（已知限制，需真机验收）'));

  await b.close();
  const ok = sogFetched && !parseErr.length && !errs.length;
  console.log('\n结论：' + (ok ? '✅ PASS——.sog 经 iframe 链路可达且引擎无解析错误（首帧需真机确认）' : '❌ FAIL'));
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('探针异常:', e.message); process.exit(1); });
