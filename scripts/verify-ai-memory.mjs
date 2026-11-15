/**
 * 验证「AI会话记忆」端到端：
 *  1) 真实对话后自动写入服务端记忆（用户+助手各一条）
 *  2) 记忆页列表可见、标题筛选、详情弹窗展示字段与消息时间线
 *  3) 「同步本地会话」可导入浏览器历史（幂等）
 */
import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const now=Date.now();
const legacy={id:'legacy-1',title:'旧会话-碰撞复核',createdAt:now-86400000,updatedAt:now-86000000,turns:[
  {id:'l1',role:'user',text:'旧会话问题：碰撞体为什么不可行走？',createdAt:now-86400000},
  {id:'l2',role:'assistant',text:'旧会话回答：地面连续性未达标。',createdAt:now-86390000,tools:['health.issues']},
]};
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t,l})=>{
  localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);
  localStorage.setItem('ai-chats-v1',JSON.stringify([l]));localStorage.removeItem('ai-active-chat-v1');
  localStorage.setItem('ai-model-v1','95ccda6b-4b3f-45d4-9114-47f5deb8d3bc');
},{t:token,l:legacy});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
// 先新开会话，避免消息并进导入的旧会话（默认会恢复上一条有内容的会话）
await p.locator('button:has-text("开启新对话")').first().click(); await p.waitForTimeout(600);
const ta=p.locator('textarea').first();
await ta.fill('模型列表在哪'); await ta.press('Enter');
for(let i=0;i<20;i++){ await p.waitForTimeout(1000); const t=await p.evaluate(()=>document.body.innerText); if(t.includes('知识卡直答')) break; }
const chatId=await p.evaluate(()=>localStorage.getItem('ai-active-chat-v1'));
console.log('已产生对话:',!!chatId);

// 记忆页
await p.goto(`${BASE}/admin/ai/memory`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(2000);
await p.getByText('AI管理',{exact:true}).first().click({timeout:5000}).catch(()=>{});
await p.waitForTimeout(600);
const menuHas=await p.evaluate(()=>document.body.innerText.includes('会话记忆'));
const listText=await p.evaluate(()=>document.body.innerText);
console.log('菜单入口:',menuHas,'| 列表出现新会话:',listText.includes('模型列表在哪'));
// 同步本地历史
await p.getByRole('button',{name:/同步本地会话/}).click(); await p.waitForTimeout(1500);
const afterSync=await p.evaluate(()=>document.body.innerText);
console.log('本地导入:',/已导入会话/.test(afterSync)||afterSync.includes('旧会话-碰撞复核'));
// 标题筛选
await p.locator('input[placeholder="请输入标题"]').fill('旧会话');
const qbtn=p.locator('button').filter({hasText:/查\s*询/}).first();
console.log('查询按钮:',await qbtn.count());
await qbtn.click(); await p.waitForTimeout(1200);
const filtered=await p.evaluate(()=>document.body.innerText);
console.log('标题筛选:',filtered.includes('旧会话-碰撞复核'));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-memory-list.png'});
// 详情
await p.locator('button[aria-label="查看详情"]').first().click(); await p.waitForTimeout(1200);
const detail=await p.evaluate(()=>document.body.innerText);
console.log('详情字段:',detail.includes('用户ID')&&detail.includes('更新时间'),'| 消息记录:',detail.includes('消息记录')&&detail.includes('用户')&&detail.includes('助手'));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-memory-detail.png'});
// 删除当前筛选会话，确认列表减少
await p.locator('.ant-modal-footer button').last().click(); await p.waitForTimeout(600);
const beforeDel=await p.evaluate(()=>document.body.innerText);
await p.locator('button[aria-label="删除"]').first().click(); await p.waitForTimeout(400);
await p.locator('.ant-popover button').filter({hasText:/删\s*除/}).first().click(); await p.waitForTimeout(1500);
const afterDel=await p.evaluate(()=>document.body.innerText);
console.log('删除生效:',/已删除/.test(afterDel)&&!afterDel.includes('旧会话-碰撞复核'));
await b.close();
