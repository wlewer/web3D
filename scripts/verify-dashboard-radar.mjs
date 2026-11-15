import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1600,height:1000}});
const errs=[]; p.on('pageerror',e=>errs.push(String(e.message).slice(0,120)));
await p.addInitScript(({t})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);},{t:token});
await p.goto(`${BASE}/admin`,{waitUntil:'domcontentloaded'}); await p.waitForTimeout(3500);
const body=await p.evaluate(()=>document.body.innerText);
console.log('技术雷达卡片:',body.includes('开源技术雷达'),'| 真实仓库:',/playcanvas\/engine|three\.js|Hunyuan3D/.test(body));
// 切到"视频转 3D"分类
const videoTab=p.getByRole('tab',{name:/视频转 3D/});
if(await videoTab.count()){ await videoTab.first().click(); await p.waitForTimeout(1200); }
const t2=await p.evaluate(()=>document.body.innerText);
console.log('视频转3D有数据:',/topic|video|splat/i.test(t2)&&/★|\d+k/.test(t2),'| 早期方向提示:',t2.includes('星标普遍偏低'));
// 依赖库
const depTab=p.getByRole('tab',{name:/咱们依赖库/});
if(await depTab.count()){ await depTab.first().click(); await p.waitForTimeout(1000); }
const t3=await p.evaluate(()=>document.body.innerText);
console.log('依赖库版本信息:',t3.includes('本地')&&t3.includes('上游'),'| 有更新标记:',t3.includes('有更新'));
// 最近活动：按天页签 + 时间线
const t4=await p.evaluate(()=>document.body.innerText);
const days=(t4.match(/(今天|昨天|\d{2}-\d{2})\s*\d+/g)||[]).slice(0,5);
console.log('活动按天页签:',days.length>0, days, '| 无宽表格列:',!t4.includes('对象')||!t4.includes('操作\t'));
// 抓取节奏（3 天刷新 / 手动冷却 / 限流退避）：卡片头要如实显示，冷却期内刷新按钮应禁用
const card=p.locator('.ant-card',{hasText:'开源技术雷达'}).first();
const cardText=await card.innerText();
const cadence=/每 3 天刷新/.test(cardText);
const nextAt=/下次自动抓取/.test(cardText);
const refreshBtn=card.getByRole('button',{name:/刷新/}).first();
const disabled=await refreshBtn.isDisabled().catch(()=>null);
console.log('节奏显示:',{每3天刷新:cadence,下次自动抓取:nextAt,刷新按钮禁用:disabled},
  '| 配额显示:',/配额\s*\d+\/\d+/.test(cardText), '| 限流标记(应为 false):',/限流退避|暂停至/.test(cardText));
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/dashboard-radar.png',fullPage:false});
console.log('页面错误:',errs.length?errs:'无');
await b.close();
