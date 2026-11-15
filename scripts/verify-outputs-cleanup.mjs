/** 验证「临时产物清理」页：入口、统计、dry-run 预览、设置保存 */
import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
const errs=[]; p.on('pageerror',e=>errs.push(String(e.message).slice(0,120)));
await p.addInitScript(({t})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);},{t:token});
await p.goto(`${BASE}/admin/settings/outputs`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(2500);
const txt=await p.evaluate(()=>document.body.innerText);
console.log('页面标题:',txt.includes('临时产物清理'),'| 统计:',txt.includes('临时总量')&&txt.includes('可清理'),'| 目标表:',txt.includes('运行产物 outputs')||txt.includes('清理目标'));
// 菜单入口（展开 系统管理）
await p.getByText('系统管理',{exact:true}).first().click().catch(()=>{});
await p.waitForTimeout(600);
console.log('侧栏入口:', (await p.evaluate(()=>document.body.innerText)).includes('临时产物清理'), '| 受保护:', (await p.evaluate(()=>document.body.innerText)).includes('受红线保护'));
// 造一个 10 天前的临时文件，确保预览有内容 -> 应弹确认框（不真正删除）
import fs from 'node:fs';
const oldFile = 'outputs/_qa_old_probe.bin';
fs.mkdirSync('outputs', { recursive: true });
fs.writeFileSync(oldFile, Buffer.alloc(1024 * 1024));
const old = new Date(Date.now() - 10 * 86400000);
fs.utimesSync(oldFile, old, old);
await p.locator('button:has-text("清理全部自动目标")').first().click(); await p.waitForTimeout(2500);
const dialog=await p.evaluate(()=>document.body.innerText);
const hasConfirm = await p.locator('.ant-modal-confirm').count();
console.log('dry-run 弹确认:', hasConfirm>0);
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/outputs-cleanup.png'});
if(hasConfirm){ await p.locator('.ant-modal-confirm button').filter({hasText:/取\s*消/}).first().click().catch(()=>{}); }
try { fs.unlinkSync(oldFile); } catch {}
console.log('页面错误:',errs.length?errs:'无');
await b.close();
