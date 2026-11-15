import { chromium, devices } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const now=Date.now();
const session={id:'s-dock',title:'默认会话恢复验证',createdAt:now-600000,updatedAt:now-60000,turns:[
 {id:'u1',role:'user',text:'巡检现在有什么问题？',createdAt:now-600000},
 {id:'a1',role:'assistant',text:'我先核对巡检现状。',createdAt:now-599000,tools:['health.issues'],durationMs:4200},
]};
const b=await chromium.launch();
const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t,u,s})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);localStorage.setItem('user_info',JSON.stringify(u));localStorage.setItem('ai-chats-v1',JSON.stringify([s]));},{t:token,u:b0?.data?.user||{},s:session});
// 1) 首次进入 AI 页：既没有 ai-active-chat-v1 也应直接显示上次会话内容
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1800);
const restore=await p.evaluate(()=>({welcome:!!document.body.innerText.includes('我是您的专属 AI 助手'),msg:document.body.innerText.includes('巡检现在有什么问题'),saved:localStorage.getItem('ai-active-chat-v1')}));
console.log('恢复上次会话:',JSON.stringify(restore));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-restore-session.png'});
// 2) 到其他后台页：应有悬浮球；点开有抽屉 + 当前页上下文
await p.goto(`${BASE}/admin/models`,{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1500);
const ball=p.locator('button[aria-label="打开 AI 助手"]');
const hasBall=await ball.count();
console.log('悬浮球:',hasBall);
if(hasBall){
  await ball.first().click();
  await p.waitForTimeout(1200);
  const drawer=await p.evaluate(()=>({txt:document.body.innerText.slice(0,400),hasCtx:document.body.innerText.includes('当前页')}));
  console.log('抽屉上下文:',JSON.stringify(drawer));
  await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-dock.png'});
}
// 3) AI 页不应出现悬浮球
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1200);
console.log('AI页悬浮球(应为0):',await p.locator('button[aria-label="打开 AI 助手"]').count());
// 4) 手机端 Dock 全宽
const ctx=await b.newContext({...devices['iPhone 13']}); const m=await ctx.newPage();
await m.addInitScript(({t})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);},{t:token});
await m.goto(`${BASE}/admin/models`,{waitUntil:'domcontentloaded'}); await m.waitForTimeout(1500);
const mb=m.locator('button[aria-label="打开 AI 助手"]');
if(await mb.count()){ await mb.first().click(); await m.waitForTimeout(900); await m.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-dock-mobile.png'}); }
console.log('mobile docW:', await m.evaluate(()=>({docW:document.documentElement.scrollWidth,winW:innerWidth})));
await b.close();
