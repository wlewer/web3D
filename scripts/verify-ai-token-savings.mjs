import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
const calls=[]; p.on('request',r=>{const u=r.url(); if(u.includes('/api/v1/llm/')||u.includes('knowledge/search')) calls.push(u.replace(API,''));});
await p.addInitScript(({t,u,mid})=>{
  localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);
  localStorage.setItem('user_info',JSON.stringify(u));
  localStorage.setItem('ai-chats-v1','[]'); localStorage.removeItem('ai-active-chat-v1');
  localStorage.removeItem('ai-answer-cache-v1');
  // 用已配置好的网关模型（系统默认 DeepSeek 在本机无 Key，会返回空回答）
  localStorage.setItem('ai-model-v1',mid);
},{t:token,u:b0?.data?.user||{},mid:'95ccda6b-4b3f-45d4-9114-47f5deb8d3bc'});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'});
await p.waitForTimeout(1600);
const chatCalls=()=>calls.filter(u=>u.includes('/stream')||u.includes('/chat')).length;
const lastMeta=()=>p.evaluate(()=>{
  const rows=[...document.querySelectorAll('div')].filter(d=>d.id&&d.id.startsWith('ai-msg-'));
  const last=rows[rows.length-1]; return last?last.innerText:'';
});
const send=async(txt)=>{for(let i=0;i<40;i++){if(!(await p.locator('button[title="停止"]').count()))break;await p.waitForTimeout(500);}const ta=p.locator('textarea').first();await ta.fill(txt);await p.waitForTimeout(150);await ta.press('Enter');};
const waitIdle=async()=>{let last='';for(let i=0;i<60;i++){await p.waitForTimeout(1200);const t=await lastMeta();const running=await p.locator('button[title="停止"]').count();if(!running&&t===last&&t.length>30)return t;last=t;}return last;};

// ① 知识卡直答（0 次模型调用）
await send('模型列表在哪');
await p.waitForTimeout(2500);
const turn1=await lastMeta();
console.log('① 知识卡直答:',turn1.includes('知识卡直答 · 未调用模型'),'| 模型对话调用:',chatCalls());
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-kb-direct.png'});

// ② 纯知识问答走模型一次，同问第二次命中缓存（0 次调用）
await send('你好，简单介绍一下你能帮我做什么');
await waitIdle();
const afterFirst=chatCalls();
const turn2=await lastMeta();
console.log('② 首次模型回答:',afterFirst>0,'| 本次是否带缓存标签:',turn2.includes('缓存回答'));
await send('你好，简单介绍一下你能帮我做什么');
await p.waitForTimeout(2000);
const afterSecond=chatCalls();
const turn3=await lastMeta();
console.log('② 同问缓存命中:',turn3.includes('缓存回答'),'| 第二次未新增模型调用:',afterSecond===afterFirst);
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-answer-cache.png'});

// ④ 缓存回答点"重试"必须强制走模型（不能被缓存弹回同一条）
{
  const beforeRetry=chatCalls();
  const retries=p.locator('button[title="重试"]');
  const n=await retries.count();
  if(n){ await retries.nth(n-1).click(); await waitIdle(); }
  const t=await lastMeta();
  console.log('④ 重试强制走模型:',chatCalls()>beforeRetry,'| 重试后不再是缓存标签:',!t.includes('缓存回答'));
}

// ③ 实时类必须走模型（不能被知识卡截胡）
const before=chatCalls();
await send('帮我查一下巡检现状');
await waitIdle();
const turn4=await lastMeta();
console.log('③ 实时问题走模型:',chatCalls()>before,'| 未误用知识卡:',!turn4.includes('知识卡直答'));
console.log('网络:',JSON.stringify(calls.filter(u=>!u.includes('/llm/models'))));
await b.close();
