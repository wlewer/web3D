/**
 * 验证"智能体自我成长"的闭环（真实模型 + 真实数据）：
 *   1) 让助手用工具取证后调用 growth.saveLesson 沉淀经验
 *   2) 经验必须是"待验证"（verified=false）——AI 不能自我验证
 *   3) 未验证经验不得出现在 kb.search（不能把推断当事实）
 *
 * 前置：后端 8000 / 前端 5173 已启动；存在可用的自建模型（DSH 网关）。
 */
import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const MODEL_ID='95ccda6b-4b3f-45d4-9114-47f5deb8d3bc';

const login=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await login.json(); const token=b0?.data?.access_token;
const auth={Authorization:`Bearer ${token}`};
const lessonsOf=async()=>{const r=await fetch(`${API}/api/v1/system/agent/lessons?limit=50`,{headers:auth});return (await r.json()).lessons||[];};

const before=await lessonsOf();
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t,mid})=>{
  localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);
  localStorage.setItem('ai-chats-v1','[]');localStorage.removeItem('ai-active-chat-v1');
  localStorage.removeItem('ai-answer-cache-v1');localStorage.setItem('ai-model-v1',mid);
},{t:token,mid:MODEL_ID});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
const ta=p.locator('textarea').first();
await ta.fill('请先调用 error.recent 查最近运行时异常，针对排名第一的指纹，直接调用 growth.saveLesson 沉淀一条经验：标题写清问题，root_cause 写具体根因，steps 写可复现的处置顺序，evidence 只填 error.recent 返回的真实字段；不要标记已验证，也不要再问我确认。');
await ta.press('Enter');
let finished=false;
for(let i=0;i<60;i++){
  await p.waitForTimeout(2000);
  const running=await p.locator('button[title="停止"]').count();
  const txt=await p.evaluate(()=>document.body.innerText);
  if(!running && (txt.includes('执行工具')||txt.includes('调用失败'))){finished=true;break;}
}
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-growth-agent-save.png'});

const after=await lessonsOf();
const created=after.length>before.length ? after[0] : null;
console.log('模型执行结束:',finished);
console.log('新增经验:',!!created,'| verified(必须为 false):',created?.verified);
console.log('标题:',created?.title?.slice(0,60));

// 真实性门：未验证经验不得出现在 kb.search
let leaked=false;
if(created){
  const r=await fetch(`${API}/api/v1/system/agent/knowledge/search`,{method:'POST',headers:{...auth,'Content-Type':'application/json'},body:JSON.stringify({q:created.title.slice(0,40),limit:5})});
  const d=await r.json();
  leaked=(d.cards||[]).some(c=>c.type==='lesson'&&c.id===`lesson-${created.id}`);
}
console.log('未验证经验是否泄漏到检索:',leaked,'(必须 false)');
await b.close();
