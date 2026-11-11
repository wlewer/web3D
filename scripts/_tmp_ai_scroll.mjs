import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res = await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const now=Date.now(); const turns=[];
for(let k=0;k<6;k++){
  turns.push({id:`u${k}`,role:'user',text:`第 ${k+1} 个问题：检查一下运行时异常并说明处置建议。`,createdAt:now-(60000*(6-k))});
  turns.push({id:`a${k}`,role:'assistant',text:`第 ${k+1} 轮回答：\n\n- 现状：有 4 类未处理异常\n- 建议：先按指纹归因，再决定是否静默。\n\n这是一段较长文本，用于验证滚动行为与右侧轨道刻度是否随消息数量增加而可读。`,createdAt:now-(60000*(6-k))+5000,tools:['health.issues','error.recent'],durationMs:8000+k*1000});
}
const session={id:'s',title:'长会话滚动与轨道',createdAt:now-3600000,updatedAt:now,turns};
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t,u,s})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);localStorage.setItem('user_info',JSON.stringify(u));localStorage.setItem('ai-chats-v1',JSON.stringify([s]));},{t:token,u:b0?.data?.user||{},s:session});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1800);
await p.locator('text=长会话滚动与轨道').first().click();
await p.waitForTimeout(700);
// ★ 必须用真实滚轮：page.evaluate 里直接改 scrollTop 不会触发 scroll 事件，按钮不会出现（实测 btns:0）
await p.mouse.move(900, 500);
await p.mouse.wheel(0, -700);
await p.waitForTimeout(900);
const n = await p.locator('button[aria-label="回到底部"]').count();
console.log('回到底部按钮:', n);
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-scroll.png'});
await b.close();
