/**
 * 会话记忆「质量门」E2E：
 *  1) 同步接口 500 时，聊天不受影响、且不弹全局错误（silent 生效、不进异常采集）
 *  2) 批量删除必须二次确认，确认后服务端与列表都减少
 *  3) 列表展示部门名称列（对齐设计稿）
 */
import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const auth={Authorization:`Bearer ${token}`,'Content-Type':'application/json'};
const post=async(u,b)=> (await fetch(`${API}${u}`,{method:'POST',headers:auth,body:JSON.stringify(b)})).json();
// 造两条测试会话
await post('/api/v1/ai/conversations/sync',{conversation_id:'qa-batch-1',title:'QA批量-1',message:{id:'qa1',role:'user',content:'测试1'}});
await post('/api/v1/ai/conversations/sync',{conversation_id:'qa-batch-2',title:'QA批量-2',message:{id:'qa2',role:'user',content:'测试2'}});

const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t})=>{
  localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);
  localStorage.setItem('ai-chats-v1','[]');localStorage.removeItem('ai-active-chat-v1');
  localStorage.setItem('ai-model-v1','95ccda6b-4b3f-45d4-9114-47f5deb8d3bc');
},{t:token});

// —— 1) 同步 500：聊天不受影响、无全局错误提示 ——
await p.route('**/api/v1/ai/conversations/sync', r => r.fulfill({status:500,contentType:'application/json',body:'{"detail":"boom"}'}));
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1600);
await p.locator('button:has-text("开启新对话")').first().click(); await p.waitForTimeout(500);
await p.locator('textarea').first().fill('模型列表在哪'); await p.locator('textarea').first().press('Enter');
let answered=false, toastSeen=false;
for(let i=0;i<12;i++){
  await p.waitForTimeout(700);
  const txt=await p.evaluate(()=>document.body.innerText);
  const errCount=await p.locator('.ant-message-error').count();
  if(txt.includes('知识卡直答')) answered=true;
  if(errCount>0) toastSeen=true;
}
console.log('① 同步失败不影响回答:',answered,'| 未弹全局错误:',!toastSeen);
await p.unroute('**/api/v1/ai/conversations/sync');

// —— 2) 批量删除（需确认）+ 部门名称列 ——
await p.goto(`${BASE}/admin/ai/memory`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
const hasDept=await p.evaluate(()=>document.body.innerText.includes('部门名称'));
await p.locator('input[placeholder="请输入标题"]').fill('QA批量'); await p.locator('button').filter({hasText:/查\s*询/}).first().click();
await p.waitForTimeout(1200);
const before=await p.evaluate(()=>document.body.innerText);
console.log('② 部门名称列:',hasDept,'| 命中2条:',(before.match(/QA批量-/g)||[]).length>=2);
await p.locator('.ant-table-thead input[type="checkbox"]').first().check();
await p.waitForTimeout(400);
await p.locator('button').filter({hasText:/批量删除/}).first().click();
await p.waitForTimeout(400);
await p.locator('.ant-popover button').filter({hasText:/删\s*除/}).first().click();
await p.waitForTimeout(1500);
const after=await p.evaluate(()=>document.body.innerText);
const remain=(await fetch(`${API}/api/v1/ai/conversations?title=QA批量`,{headers:auth}).then(r=>r.json())).total;
console.log('③ 批量删除后列表清空:',!after.includes('QA批量-'),'| 服务端剩余:',remain);
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-memory-quality.png'});
await b.close();
