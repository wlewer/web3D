import { chromium, devices } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const now=Date.now();
const turns=[
 {id:'u1',role:'user',text:'平台巡检发现问题：类型 运行时异常（runtime_error）。请先调用 health.issues 核对现状，再给出处理步骤。',createdAt:now-600000},
 {id:'a1',role:'assistant',text:'## 现状\n\n- 未处理异常 4 条（前端 3 / 后端 1）\n- 慢请求 135 条，单列不计入异常\n\n建议按指纹归因后再决定是否静默。',createdAt:now-590000,tools:['health.issues','error.recent'],durationMs:5200},
];
const session={id:'s1',title:'运行时异常归因与静默',createdAt:now-900000,updatedAt:now-60000,turns};
const b=await chromium.launch();
const p1=await b.newPage({viewport:{width:1500,height:950}});
await p1.addInitScript(({t,u})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);localStorage.setItem('user_info',JSON.stringify(u));localStorage.setItem('ai-chats-v1','[]');},{t:token,u:b0?.data?.user||{}});
await p1.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p1.waitForTimeout(1600);
await p1.screenshot({path:'docs/04-开发文档/assets/model-test-ui/_review-welcome.png'});
const d=await p1.evaluate(()=>{const el=document.querySelector('main > div');const r=el.getBoundingClientRect();return{y:Math.round(r.y),h:Math.round(r.height),bottom:Math.round(r.bottom),winH:innerHeight};});
console.log('desktop',JSON.stringify(d));
const ctx=await b.newContext({...devices['iPhone 13']}); const p2=await ctx.newPage();
await p2.addInitScript(({t,u,s})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);localStorage.setItem('user_info',JSON.stringify(u));localStorage.setItem('ai-chats-v1',JSON.stringify([s]));},{t:token,u:b0?.data?.user||{},s:session});
await p2.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p2.waitForTimeout(1600);
await p2.screenshot({path:'docs/04-开发文档/assets/model-test-ui/_review-mobile.png'});
const btn=p2.locator('button[aria-label="会话列表"]');
if(await btn.count()){await btn.first().click();await p2.waitForTimeout(600);await p2.screenshot({path:'docs/04-开发文档/assets/model-test-ui/_review-mobile-drawer.png'});}
const m=await p2.evaluate(()=>{const r=(el)=>{const b=el?.getBoundingClientRect();return b?{x:Math.round(b.x),w:Math.round(b.width),bottom:Math.round(b.bottom)}:null;};const ta=document.querySelector('textarea');return{docW:document.documentElement.scrollWidth,winW:innerWidth,winH:innerHeight,ta:r(ta?.parentElement),root:r(document.querySelector('main > div'))};});
console.log('mobile',JSON.stringify(m));
await b.close();
