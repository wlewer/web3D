import { chromium } from 'playwright';
const URL='http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const login=await fetch('http://localhost:8000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})}).then(r=>r.json());
const b=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--ignore-gpu-blocklist','--enable-unsafe-swiftshader','--use-angle=d3d11']});
const c=await b.newContext({viewport:{width:1680,height:950}});await c.addInitScript(t=>localStorage.setItem('access_token',t),login.data.access_token);
const p=await c.newPage();p.on('console',m=>{if(m.type()==='error'||m.type()==='warning')console.log('CONSOLE',m.type(),m.text().slice(0,300))});p.on('pageerror',e=>console.log('PAGEERR',e.message));
await p.goto(URL,{waitUntil:'domcontentloaded',timeout:120000});await p.waitForSelector('.sc-root',{timeout:60000});await p.waitForTimeout(3000);
console.log('URL',p.url());console.log('BODY', (await p.locator('body').innerText()).slice(0,1200));
console.log('items',await p.locator('.sc-institem').count(),'hud',await p.locator('.sc-transform-panel').count());
if(await p.locator('.sc-institem').count()){await p.locator('.sc-institem__main').first().click({timeout:10000});console.log('clicked');}
for(let i=0;i<8;i++){await p.waitForTimeout(5000);console.log('t',i,'hud',await p.locator('.sc-transform-panel').count(),'canvas',await p.locator('canvas').count(),'text',(await p.locator('.sc-col--center').innerText()).slice(0,100));if(await p.locator('.sc-transform-panel').count())break;}
await p.screenshot({path:'tests/data/composer-audit/current-debug.png',timeout:60000}).catch(e=>console.log('shot',e.message));
await b.close();
