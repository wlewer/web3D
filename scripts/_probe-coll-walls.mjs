/** 取证：《千年处州入画来》碰撞是否"只封外圈、内部可穿" */
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
const OUT='.workbuddy/tmp-probe/coll-walls'; mkdirSync(OUT,{recursive:true});
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const scene=process.env.SCENE||'千年处州';
const b=await chromium.launch({args:['--use-gl=angle','--use-angle=swiftshader','--enable-unsafe-swiftshader']});
const p=await b.newPage({viewport:{width:1280,height:720}});
await p.goto('http://127.0.0.1:5173/showcase',{waitUntil:'domcontentloaded'});
await sleep(3000);
await p.evaluate((s)=>{const cs=[...document.querySelectorAll('.showcase-card')];(cs.find(x=>new RegExp(s).test(x.textContent))||cs[0]).click();},scene);
let f=null;for(let i=0;i<60;i++){await sleep(1500);const x=p.frames().find(y=>/supersplat-viewer26/.test(y.url()));const ok=x&&await x.evaluate(()=>!!(window.__wbCollision&&window.__wbCollision()&&window.__wbSceneBound)).catch(()=>false);if(ok){f=x;break;}}
if(!f) throw new Error('未就绪');
await sleep(4000);
const info=await f.evaluate(async()=>{
  const g=window.__wbGlobal(); const col=window.__wbCollision(); const sb=window.__wbSceneBound;
  const mn=sb.getMin(), mx=sb.getMax();
  const ctr={x:(mn.x+mx.x)/2,y:(mn.y+mx.y)/2,z:(mn.z+mx.z)/2};
  const out={colType:col&&col.constructor?col.constructor.name:String(col), bound:{min:[mn.x,mn.y,mn.z].map(v=>+v.toFixed(2)),max:[mx.x,mx.y,mx.z].map(v=>+v.toFixed(2))}, rays:[]};
  const H=(y)=>y;
  // 从中心向 16 个水平方向打射线（眼高 1.2m 与 2.0m 相对地面：用 bound 底部+高度）
  const floorY=mn.y;
  for(const h of [1.2,2.0]){
    for(let k=0;k<16;k++){
      const a=k*Math.PI/8; const dx=Math.cos(a), dz=Math.sin(a);
      const o={x:ctr.x, y:floorY+h, z:ctr.z};
      let hit=null;
      try{ hit=col.queryRay(o.x,o.y,o.z,dx,0,dz,200); }catch(e){ hit={err:String(e).slice(0,60)}; }
      const dist = hit&&hit.x!==undefined ? Math.hypot(hit.x-o.x,hit.z-o.z) : null;
      out.rays.push({h,a:Math.round(a*180/Math.PI),hit:!!hit,dist:dist!=null?+dist.toFixed(2):null});
    }
  }
  // 内部采样：在包围盒内均匀取若干点，向 4 个方向 2m 内是否有障碍（判断内部是否有实体）
  const inner=[];
  for(let ix=-2;ix<=2;ix++) for(let iz=-3;iz<=3;iz++){
    const x=ctr.x+ix*(mx.x-mn.x)/6, z=ctr.z+iz*(mx.z-mn.z)/8, y=floorY+1.2;
    let near=0;
    for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
      let h2=null; try{h2=col.queryRay(x,y,z,dx,0,dz,2.0);}catch(e){}
      if(h2&&h2.x!==undefined) near++;
    }
    if(near>0) inner.push({x:+x.toFixed(1),z:+z.toFixed(1),near});
  }
  out.innerObstacles=inner;
  // 地面高度判定：从上方垂直下打
  let gt=null; try{ gt=col.queryRay(ctr.x,mx.y+5,ctr.z,0,-1,0,200);}catch(e){}
  out.groundHitY = gt&&gt.y!==undefined?+gt.y.toFixed(2):null;
  return out;
});
console.log(JSON.stringify({bound:info.bound,colType:info.colType,groundHitY:info.groundHitY},null,1));
const dists=info.rays.map(r=>r.dist);
console.log('眼高1.2m 射线距 =',JSON.stringify(info.rays.filter(r=>r.h===1.2).map(r=>r.dist)));
console.log('眼高2.0m 射线距 =',JSON.stringify(info.rays.filter(r=>r.h===2.0).map(r=>r.dist)));
console.log('内部障碍采样命中数 =',info.innerObstacles.length,'/',5*7);
console.log('内部障碍点(前20) =',JSON.stringify(info.innerObstacles.slice(0,20)));
await p.screenshot({path:OUT+'/scene.png'});
await b.close();
