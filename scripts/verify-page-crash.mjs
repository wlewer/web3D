/**
 * 验证页面崩溃巡检链路：
 *  1) 打开后台页面会发 /system/page/heartbeat（200），写入 page_sessions；
 *  2) 页面无 JS 错误（崩溃是渲染进程级，不在这里复现）；
 *  3) /admin/templates 连续加载不崩。
 */
import { chromium } from 'playwright';
const BASE='http://localhost:5173', API='http://127.0.0.1:8000';
const res=await fetch(`${API}/api/v1/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})});
const b0=await res.json(); const token=b0?.data?.access_token;
const b=await chromium.launch(); const p=await b.newPage({viewport:{width:1500,height:950}});
const errs=[]; const beats=[];
p.on('pageerror',e=>errs.push(String(e.message).slice(0,120)));
p.on('response',r=>{ if(r.url().includes('/system/page/heartbeat')) beats.push(r.status()); });
await p.addInitScript(({t})=>{localStorage.setItem('access_token',t);localStorage.setItem('refresh_token',t);},{t:token});
for (let i=0;i<3;i++){
  await p.goto(`${BASE}/admin/templates`,{waitUntil:'domcontentloaded'});
  await p.waitForTimeout(2500);
}
console.log('心跳请求:',beats.length,'状态:',[...new Set(beats)],'| 页面错误:',errs.length?[...new Set(errs)]:'无');
const sid=await p.evaluate(()=>sessionStorage.getItem('page-session-id'));
console.log('session:',!!sid);
await p.screenshot({path:'docs/04-开发文档/assets/model-test-ui/page-crash-heartbeat.png'});
// 收尾：给本次测试会话发 leave，避免被当成"崩溃"（测试也要讲卫生）
if (sid) {
  await fetch(`${API}/api/v1/system/page/leave`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ session_id: sid, route: '/admin/templates' }),
  }).catch(() => {});
}
await b.close();
