import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const now=Date.now(); const turns=[];
for(let k=0;k<6;k++){turns.push({id:`u${k}`,role:'user',text:`第 ${k+1} 个问题：检查。`,createdAt:now-60000*(6-k)});turns.push({id:`a${k}`,role:'assistant',text:`第 ${k+1} 轮回答：ok`,createdAt:now-60000*(6-k)+5000});}
const s={id:'s',title:'滚动',createdAt:now-3600000,updatedAt:now,turns};
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t,u,s})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);localStorage.setItem('user_info',JSON.stringify(u));localStorage.setItem('ai-chats-v1',JSON.stringify([s]));},{t:token,u:b0?.data?.user||{},s});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1800);
await p.locator('text=滚动').first().click(); await p.waitForTimeout(600);
await p.mouse.move(900, 500);
await p.mouse.wheel(0, -700);
await p.waitForTimeout(900);
const info=await p.evaluate(()=>{const el=[...document.querySelectorAll('div')].find(d=>d.scrollHeight>d.clientHeight+100&&d.querySelector('[id^="ai-msg-"]'));return{btns:document.querySelectorAll('button[aria-label="回到底部"]').length,top:el?.scrollTop};});
console.log('after-wheel',JSON.stringify(info));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-scroll.png'});
await b.close();
