import { chromium } from 'playwright';
import fs from 'node:fs';
const URL='http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const login=await fetch('http://localhost:8000/api/v1/auth/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username:'admin',password:'Admin123456'})}).then(r=>r.json());
const TOKEN=login?.data?.access_token;
const b=await chromium.launch({channel:'chrome',headless:true,args:['--enable-gpu','--ignore-gpu-blocklist','--enable-unsafe-swiftshader','--use-angle=d3d11']});
const c=await b.newContext({viewport:{width:1680,height:950}});await c.addInitScript(t=>localStorage.setItem('access_token',t),TOKEN);
const p=await c.newPage();await p.goto(URL,{waitUntil:'domcontentloaded',timeout:120000});await p.waitForSelector('.sc-root',{timeout:60000});
await p.locator('.sc-institem').first().click({timeout:10000});
console.log('waiting HUD...');await p.waitForSelector('.sc-transform-panel',{timeout:60000});console.log('HUD ready at',Date.now());
const out={};for(const [w,h] of [[1680,950],[1440,900],[1366,768],[1280,800],[1180,800],[1024,768]]){await p.setViewportSize({width:w,height:h});await p.waitForTimeout(300);out[w+'x'+h]=await p.evaluate(()=>{const R=s=>{const el=document.querySelector(s);if(!el)return null;const r=el.getBoundingClientRect();return{x:Math.round(r.x),y:Math.round(r.y),w:Math.round(r.width),h:Math.round(r.height),right:Math.round(r.right),bottom:Math.round(r.bottom)}};const hud=R('.sc-transform-panel'),cam=R('.sc-cammode'),center=R('.sc-col--center');return{center,hud,cam,hudOverCenter:hud&&center?(hud.x<center.x||hud.right>center.right):null,hudCamOverlap:hud&&cam?!((hud.right<cam.x)||(hud.x>cam.right)||(hud.bottom<cam.y)||(hud.y>cam.bottom)):null,hudScroll:document.querySelector('.sc-transform-panel')?{sw:document.querySelector('.sc-transform-panel').scrollWidth,cw:document.querySelector('.sc-transform-panel').clientWidth}:null}})}
fs.writeFileSync('tests/data/composer-audit/hud-responsive.json',JSON.stringify(out,null,2));console.log(JSON.stringify(out,null,2));await b.close();
