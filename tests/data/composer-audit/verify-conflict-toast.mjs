import { chromium } from 'playwright';
import fs from 'node:fs';
const API='http://localhost:8000/api/v1';
const login=await fetch(`${API}/auth/login`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})}).then(r=>r.json());
const TOKEN=login?.data?.access_token;const auth={Authorization:`Bearer ${TOKEN}`,'Content-Type':'application/json'};
const src=await fetch(`${API}/scenes/7e461ffb-c992-4e8c-8c59-30e98dadfc73`,{headers:auth}).then(r=>r.json());
const created=await fetch(`${API}/scenes`,{method:'POST',headers:auth,body:JSON.stringify({name:'__conflict_audit_tmp__'})}).then(r=>r.json());
const temp=created.data;if(!temp?.id)throw new Error('create fail');
const inst=structuredClone(src.data.instances[0]);inst.hotspot=inst.hotspot?{...inst.hotspot,seq:1}:null;
const body={name:temp.name,status:'draft',version:temp.version,room:null,instances:[inst],cruise:{enabled:false,intervalMs:4000,loop:true,mode:'orbit',waypoints:[]},panels:[],coverUrl:null,data:null};
await fetch(`${API}/scenes/${temp.id}`,{method:'PUT',headers:auth,body:JSON.stringify(body)});
const current=await fetch(`${API}/scenes/${temp.id}`,{headers:auth}).then(r=>r.json());
const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--ignore-gpu-blocklist','--enable-unsafe-swiftshader','--use-angle=d3d11']});
const ctx=await browser.newContext({viewport:{width:1680,height:950}});await ctx.addInitScript(t=>localStorage.setItem('access_token',t),TOKEN);const page=await ctx.newPage();const errs=[];page.on('pageerror',e=>errs.push(e.message));page.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
try{
 await page.goto(`http://localhost:5173/admin/scene-composer?scene=${temp.id}`,{waitUntil:'domcontentloaded',timeout:120000});await page.waitForSelector('.sc-root',{timeout:60000});await page.waitForTimeout(1600);
 await page.locator('.sc-institem__main').first().click({timeout:10000});await page.waitForTimeout(500);
 // external update bumps server version
 const d=structuredClone(current.data);d.instances[0].alias='服务端改名';
 // 不传 version = 强制覆盖，专门制造服务端版本前进
 const put=await fetch(`${API}/scenes/${temp.id}`,{method:'PUT',headers:auth,body:JSON.stringify({name:d.name,status:d.status,room:d.room,instances:d.instances,cruise:d.cruise,panels:d.panels,coverUrl:d.coverUrl,data:d.data})});
 console.log('external put',put.status);
 await page.keyboard.press('Control+d'); // local edit -> autosave with stale version -> 409
 await page.waitForTimeout(1400);
 const at1400=await page.evaluate(()=>({notices:[...document.querySelectorAll('.ant-notification-notice')].map(n=>n.innerText),alerts:[...document.querySelectorAll('.ant-alert')].map(n=>n.innerText).filter(t=>t.includes('版本冲突')),save:document.querySelector('.sc-save-state')?.innerText,conflictBlock:document.body.innerText.includes('版本冲突：该场景已被他人更新')}));
 await page.waitForTimeout(4800);
 const after=await page.evaluate(()=>({notices:document.querySelectorAll('.ant-notification-notice').length,save:document.querySelector('.sc-save-state')?.innerText,bodyConflict:document.body.innerText.includes('版本冲突：该场景已被他人更新')}));
 console.log(JSON.stringify({at1400,after,errs:errs.filter(e=>!e.includes('antd: message'))},null,2));
 fs.writeFileSync('tests/data/composer-audit/conflict-toast-result.json',JSON.stringify({at1400,after,errs},null,2));
}finally{await browser.close();await fetch(`${API}/scenes/${temp.id}`,{method:'DELETE',headers:auth}).catch(()=>{});console.log('deleted',temp.id)}
