import { chromium } from 'playwright';
const BASE='http://localhost:5173',API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const now=Date.now(); const turns=[];
for(let k=0;k<6;k++){turns.push({id:`u${k}`,role:'user',text:`问题 ${k+1}`,createdAt:now-k*1000});turns.push({id:`a${k}`,role:'assistant',text:'回答内容。'.repeat(60),createdAt:now-k*1000+500,tools:['x'],durationMs:1000});}
const s={id:'s',title:'滚动测试',createdAt:now,updatedAt:now,turns};
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1400,height:900}});
await p.addInitScript(({t,u,ss})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);localStorage.setItem('user_info',JSON.stringify(u));localStorage.setItem('ai-chats-v1',JSON.stringify([ss]));},{t:token,u:b0?.data?.user||{},ss:s});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1500);
await p.locator('text=滚动测试').first().click(); await p.waitForTimeout(600);
const info=await p.evaluate(()=>{
  const el=[...document.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+50 && d.querySelector('[id^="ai-msg-"]'));
  if(!el) return {found:false};
  el.scrollTop=Math.floor(el.scrollHeight/2);
  return {found:true, before:{st:el.scrollTop, sh:el.scrollHeight, ch:el.clientHeight}};
});
await p.waitForTimeout(800);
const after=await p.evaluate(()=>({btns:[...document.querySelectorAll('button[aria-label="回到底部"]')].length, txt:document.body.innerText.includes('思考中')}));
console.log(JSON.stringify({info,after}));
await b.close();
