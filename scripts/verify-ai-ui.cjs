/* AI 助手界面渲染验证（设计图对齐回归）
 * 注入假 token 绕过前端守卫（守卫只查存在性）→ 逐层点击验证
 */
const { chromium } = require('playwright');

(async () => {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push('PAGEERROR: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('CONSOLE: ' + m.text()); });

  const BASE = 'http://localhost:5173';
  const out = (k, v) => console.log(`${k}: ${v}`);

  // 1. 真实登录（开发者模式快速登录，后端签发真实 token）
  await page.goto(BASE + '/admin/login', { waitUntil: 'domcontentloaded' });
  await page.getByText(/快速登录/).first().click();
  await page.waitForTimeout(2500);

  // 2. 打开 AI 助手页
  await page.goto(BASE + '/admin/ai/assistant', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(2000);
  const body1 = await page.evaluate(() => document.body.innerText);
  out('ERROR_BOUNDARY', body1.includes('渲染崩溃') ? '❌ 存在' : '✅ 无');
  out('HAS_AI_TITLE', body1.includes('AI 智能助手') ? '✅' : '❌');
  await page.screenshot({ path: 'verify-1-main.png' });

  // 3. 左下角齿轮 → 菜单
  await page.locator('button:has(.anticon-setting)').last().click();
  await page.waitForTimeout(500);
  const body2 = await page.evaluate(() => document.body.innerText);
  out('MENU_PERSONAL', body2.includes('个人中心') ? '✅' : '❌');
  out('MENU_SETTINGS', body2.includes('设置') ? '✅' : '❌');
  out('MENU_LOGOUT', body2.includes('退出登录') ? '✅' : '❌');
  await page.screenshot({ path: 'verify-2-dropdown.png' });

  // 4. 点「设置」→ 配置中心抽屉
  await page.locator('.ant-dropdown-menu-item', { hasText: '设置' }).click();
  await page.waitForTimeout(1000);
  const body3 = await page.evaluate(() => document.body.innerText);
  out('DRAWER_CONFIG_CENTER', body3.includes('配置中心') ? '✅' : '❌');
  out('DRAWER_CURRENT_USE', body3.includes('当前使用') ? '✅' : '❌');
  out('DRAWER_EMPTY_GUIDE', body3.includes('添加你的第一个 AI 模型') ? '✅' : '❌');
  await page.screenshot({ path: 'verify-3-drawer.png' });

  // 5. 点「立即添加」→ 新增模型 Modal
  await page.getByText('立即添加').click();
  await page.waitForTimeout(800);
  const body4 = await page.evaluate(() => document.body.innerText);
  out('MODAL_TITLE', body4.includes('新增模型') ? '✅' : '❌');
  out('MODAL_PRESET', body4.includes('预设') ? '✅' : '❌');
  out('MODAL_TEMPERATURE', body4.includes('Temperature') ? '✅' : '❌');
  out('MODAL_ADD_USE', body4.includes('新增并使用') ? '✅' : '❌');
  await page.screenshot({ path: 'verify-4-modal.png' });

  // 6. 点预设 → 6 厂商
  await page.locator('span:has-text("预设")').last().click();
  await page.waitForTimeout(500);
  const body5 = await page.evaluate(() => document.body.innerText);
  const presets = ['OpenAI 官方', 'DeepSeek', '通义千问', '月之暗面 Moonshot', '智谱 GLM', 'Ollama'];
  out('PRESET_LIST', presets.every((p) => body5.includes(p)) ? '✅ 6 家齐全' : '❌ 缺失: ' + presets.filter((p) => !body5.includes(p)).join(','));
  await page.screenshot({ path: 'verify-5-presets.png' });

  // 7. 上下文 4 选项（先关 Modal + Drawer）
  await page.keyboard.press('Escape');
  await page.waitForTimeout(400);
  await page.locator('.ant-drawer-close').click();
  await page.waitForTimeout(600);
  await page.locator('span:has-text("▦")').first().click();
  await page.waitForTimeout(500);
  const body6 = await page.evaluate(() => document.body.innerText);
  const ctxs = ['系统默认', '数据分析库', '代码生成库', '文档问答库'];
  out('CONTEXT_4', ctxs.every((c) => body6.includes(c)) ? '✅ 4 项齐全' : '❌ 缺失: ' + ctxs.filter((c) => !body6.includes(c)).join(','));
  await page.screenshot({ path: 'verify-6-context.png' });

  out('JS_ERRORS', errors.length ? '❌ ' + errors.join(' | ') : '✅ 无');
  await browser.close();
})().catch((e) => { console.error('SCRIPT_ERROR:', e.message); process.exit(1); });
