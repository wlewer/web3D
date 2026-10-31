import { chromium } from 'playwright';
const URL='http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const login=await fetch('http://localhost:8000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})}).then(r=>r.json());
const b=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--ignore-gpu-blocklist','--enable-unsafe-swiftshader','--use-angle=d3d11']});
const c=await b.newContext({viewport:{width:1680,height:950}});await c.addInitScript(t=>localStorage.setItem('access_token',t),login.data.access_token);const p=await c.newPage();const errs=[];p.on('pageerror',e=>errs.push(e.message));p.on('console',m=>{if(m.type()==='error')errs.push(m.text())});
await p.goto(URL,{waitUntil:'domcontentloaded',timeout:120000});await p.waitForSelector('.sc-root',{timeout:60000});
// wait for bottom room model ready; otherwise viewer auto-fit moves camera during the test
for(let i=0;i<90;i++){const st=await p.evaluate(()=>window.__viewer?.current?.getStats?.());if(st?.loaded)break;await p.waitForTimeout(1000);}
await p.waitForTimeout(1200);
// open first content panel
await p.locator('.sc-objitem__main').first().click({timeout:10000});await p.waitForTimeout(1200);
const field = p.locator('.sc-col--right .sc-field').filter({hasText:/^位置/}).first();
const count = await field.count();
const info = await p.evaluate(()=>{const v=window.__viewer?.current;const oc=v?.getOrbitControls?.();const cam=v?.getCamera?.();return{target:oc?.target?.toArray?.(),camera:cam?.position?.toArray?.(),right:document.querySelector('.sc-col--right')?.innerText.slice(0,250)}});
let result={count,info};
if(count){
 const input = field.locator('input').first();
 const orig = await input.inputValue();
 const next = String(Number(orig)+0.25);
 await input.fill(next);await input.press('Enter');await p.waitForTimeout(700);
 result.edit={orig,next,after:await input.inputValue()};
 result.after=await p.evaluate(()=>{const v=window.__viewer?.current;const oc=v?.getOrbitControls?.();const cam=v?.getCamera?.();return{target:oc?.target?.toArray?.(),camera:cam?.position?.toArray?.()}});
}
console.log(JSON.stringify({result,errs:errs.filter(e=>!e.includes('antd: message'))},null,2));await b.close();
