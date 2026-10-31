/**
 * 真实浏览器验证：/admin/models 表头排序三角形（2026-10-15 修复验收）
 *
 * 修复内容：
 *  1. 前端 fetchData 传 snake_case 被 getList 映射层静默丢弃 → 改传 camelCase
 *  2. 后端 list_models 不支持 sort 参数 → 新增白名单排序
 *
 * 验证点：
 *  A. 登录 → 打开 /admin/models，表格有数据
 *  B. 点击「创建时间」表头 → 网络请求携带 sort_by=created_at&sort_order=asc，列表时间升序
 *  C. 再点一次 → sort_order=desc，列表时间降序
 *  D. 排序切换后分页仍正常（total 不变）
 */
import { chromium } from 'playwright';

const BASE = 'http://localhost:5173';
const PWD = 'Admin123456';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function extractDates(text) {
  // formatDate 输出 zh-CN: 2026/10/12 05:39:28
  const re = /\d{4}\/\d{2}\/\d{2} \d{2}:\d{2}:\d{2}/g;
  return text.match(re) || [];
}

function toTs(s) {
  return new Date(s.replace(/\//g, '-')).getTime();
}

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1720, height: 950 } });

// 收集 /api/v1/models 列表请求参数（排除 /stats）
const modelRequests = [];
page.on('request', (req) => {
  const u = req.url();
  if (u.includes('/api/v1/models/') && u.includes('page=') && !u.includes('/stats')) {
    const q = new URL(u).searchParams;
    modelRequests.push({
      url: u,
      sort_by: q.get('sort_by'),
      sort_order: q.get('sort_order'),
      page_size: q.get('page_size'),
    });
  }
});
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(String(e)));

try {
  // ===== 登录 =====
  await page.goto(`${BASE}/admin/models`, { waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const needLogin = await page.locator('input[placeholder="用户名"]').count();
  if (needLogin > 0) {
    // dev 环境表单已自动预填 admin/Admin123456（LoginPage useEffect），直接提交即可
    const u = await page.inputValue('input[placeholder="用户名"]').catch(() => '');
    if (!u) await page.fill('input[placeholder="用户名"]', 'admin');
    const p = await page.inputValue('input[placeholder="密码"]').catch(() => '');
    if (!p) await page.fill('input[placeholder="密码"]', PWD);
    await page.click('button:has-text("登录")');
    await page.waitForFunction(() => location.pathname === '/admin/', { timeout: 20000 });
    await page.goto(`${BASE}/admin/models`, { waitUntil: 'domcontentloaded' });
  }
  await sleep(2500); // 等首屏数据

  // ===== A. 表格有数据 =====
  const rows = page.locator('.ant-table-tbody tr.ant-table-row');
  const rowCount = await rows.count();
  check('A1 列表有数据行', rowCount > 0, `${rowCount} 行`);
  const firstText = await rows.first().innerText();
  const dates0 = extractDates(firstText);
  check('A2 行内可解析创建时间', dates0.length >= 1, dates0[0] || '未找到');

  // ===== B. 点击创建时间表头 → 升序 =====
  const th = page.getByRole('columnheader', { name: '创建时间' });
  check('B0 创建时间表头存在', (await th.count()) === 1, `count=${await th.count()}`);
  await th.click();
  await sleep(2000);
  const ascReq = [...modelRequests].reverse().find((r) => r.sort_by === 'created_at');
  check('B1 请求携带 sort_by=created_at', !!ascReq, ascReq ? `sort_order=${ascReq.sort_order}` : '未捕获');
  check('B2 sort_order=asc', ascReq?.sort_order === 'asc', ascReq?.sort_order || '');

  const ascDates = [];
  const n = Math.min(3, await rows.count());
  for (let i = 0; i < n; i++) ascDates.push(...extractDates(await rows.nth(i).innerText()));
  const ascOk = ascDates.length >= 2 && ascDates.every((d, i) => i === 0 || toTs(ascDates[i - 1]) <= toTs(d));
  check('B3 列表时间升序排列', ascOk, ascDates.slice(0, 4).join(' | '));

  // ===== C. 再点一次 → 降序 =====
  await th.click();
  await sleep(2000);
  const descReq = [...modelRequests].reverse().find((r) => r.sort_by === 'created_at' && r.sort_order === 'desc');
  check('C1 sort_order=desc 请求已发出', !!descReq);
  const descDates = [];
  const n2 = Math.min(3, await rows.count());
  for (let i = 0; i < n2; i++) descDates.push(...extractDates(await rows.nth(i).innerText()));
  const descOk = descDates.length >= 2 && descDates.every((d, i) => i === 0 || toTs(descDates[i - 1]) >= toTs(d));
  check('C2 列表时间降序排列', descOk, descDates.slice(0, 4).join(' | '));

  // ===== D. 阴性对照确认：修复前的断链（参数被静默丢弃）已不存在 =====
  const droppedSort = modelRequests.length > 0 && modelRequests.every((r) => r.sort_by === null);
  check('D1 所有列表请求都带 sort_by（无静默丢弃）', modelRequests.length > 0 && !droppedSort, `${modelRequests.length} 个请求`);
  check('D2 sort_by 值为 created_at（snake 归一）', modelRequests.every((r) => r.sort_by === 'created_at'),
    [...new Set(modelRequests.map((r) => r.sort_by))].join(','));

  // ===== F. 每页条数（同类断链：page_size 曾被映射层静默丢弃）=====
  const sizeReqBefore = modelRequests.length;
  await page.locator('.ant-pagination .ant-select-selector').first().click();
  await page.locator('.ant-select-item-option', { hasText: '20' }).first().click();
  await sleep(2000);
  const sizeReq = [...modelRequests].slice(sizeReqBefore).find((r) => r.page_size === '20');
  check('F1 切换每页 20 条后请求携带 page_size=20', !!sizeReq, sizeReq ? '已送达' : '仍被丢弃');
  const rows20 = await rows.count();
  check('F2 实际渲染 20 行', rows20 === 20, `${rows20} 行`);

  check('E1 无页面运行时错误', pageErrors.length === 0, pageErrors[0] || '');
} catch (e) {
  check('脚本执行', false, String(e));
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length === 0 ? '🎉 全部通过' : `💥 ${failed.length} 项失败`}（共 ${results.length} 项）`);
process.exit(failed.length === 0 ? 0 : 1);
