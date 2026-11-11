import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
await p.addInitScript(({t})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);},{t:token});
await p.goto(`${BASE}/admin/ai/assistant`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(1800);
await p.getByRole('button',{name:'成长'}).first().click(); await p.waitForTimeout(1200);
const t1=await p.evaluate(()=>document.body.innerText);
console.log('成长面板:',t1.includes('智能体成长'),'| 统计:',/经验 \d+/.test(t1),'| 经验页签:',t1.includes('经验库'));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-growth-lessons.png'});
// 切到改进提案
await p.getByRole('tab',{name:/改进提案/}).click(); await p.waitForTimeout(1000);
const t2=await p.evaluate(()=>document.body.innerText);
console.log('提案页签:',t2.includes('用最新数据重新分析'),'| 有证据:',t2.includes('证据'),'| 有验证方法:',t2.includes('怎么证明有效'));
// 重新分析
await p.getByRole('button',{name:/用最新数据重新分析/}).click(); await p.waitForTimeout(2500);
const t3=await p.evaluate(()=>document.body.innerText);
console.log('重新分析提示:',/已用最新数据重新分析|新增/.test(t3));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-growth-proposals.png'});
// 研究想法页签（只验证表单必填校验，不写脏数据）
await p.getByRole('tab',{name:/研究想法/}).click(); await p.waitForTimeout(600);
await p.getByRole('button',{name:'提交想法'}).click(); await p.waitForTimeout(600);
const t4=await p.evaluate(()=>document.body.innerText);
console.log('想法必填校验:',t4.includes('标题和')&&t4.includes('必须填写'));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/ai-growth-ideas.png'});
await b.close();
