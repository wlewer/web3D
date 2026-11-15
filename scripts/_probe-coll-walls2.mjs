import { chromium } from 'playwright';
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
  const col=window.__wbCollision(); const sb=window.__wbSceneBound;
  const mn=sb.getMin(), mx=sb.getMax();
  const Y0=mx.y+10;
  // 1) 俯视扫描找地面点
  const hits=[];
  for(let ix=0;ix<=20;ix++)for(let iz=0;iz<=20;iz++){
    const x=mn.x+(mx.x-mn.x)*ix/20, z=mn.z+(mx.z-mn.z)*iz/20;
    let h=null; try{h=col.queryRay(x,Y0,z,0,-1,0,(Y0-mn.y)+5);}catch(e){}
    if(h&&h.y!==undefined) hits.push([+x.toFixed(1),+h.y.toFixed(2),+z.toFixed(1)]);
  }
  const ys=hits.map(h=>h[1]).sort((a,b)=>a-b);
  const medY=ys.length?ys[Math.floor(ys.length/2)]:null;
  const xs=hits.map(h=>h[0]), zs=hits.map(h=>h[2]);
  const rect=hits.length?{xlo:Math.min(...xs),xhi:Math.max(...xs),zlo:Math.min(...zs),zhi:Math.max(...zs)}:null;
  const out={floorHits:hits.length, medY, rect};
  // 2) 水平射线：从地面矩形中心，眼高 +1.5m
  if(rect){
    const cx=(rect.xlo+rect.xhi)/2, cz=(rect.zlo+rect.zhi)/2, y=medY+1.5;
    out.horiz=[];
    for(let k=0;k<24;k++){
      const a=k*Math.PI/12, dx=Math.cos(a), dz=Math.sin(a);
      let h=null; try{h=col.queryRay(cx,y,cz,dx,0,dz,200);}catch(e){}
      out.horiz.push(h&&h.x!==undefined? +Math.hypot(h.x-cx,h.z-cz).toFixed(2): null);
    }
    // 3) 室内网格障碍采样（避开边界 2m）：每点四方向 2m 内碰撞
    const inner=[];
    for(let ix=0;ix<=8;ix++)for(let iz=0;iz<=8;iz++){
      const x=rect.xlo+(rect.xhi-rect.xlo)*ix/8, z=rect.zlo+(rect.zhi-rect.zlo)*iz/8;
      if(x-rect.xlo<2||rect.xhi-x<2||z-rect.zlo<2||rect.zhi-z<2) continue;
      let near=0;
      for(const [dx,dz] of [[1,0],[-1,0],[0,1],[0,-1]]){
        let h2=null; try{h2=col.queryRay(x,y,z,dx,0,dz,2.0);}catch(e){}
        if(h2&&h2.x!==undefined) near++;
      }
      if(near>0) inner.push([+x.toFixed(1),+z.toFixed(1),near]);
    }
    out.innerHits=inner.length; out.innerSample=[];
    // 只保留前 15 个
    out.inner=inner.slice(0,15);
    // 4) 走廊/展墙：在中线两侧逐点检查前方 3m 是否有障碍（判断内部是否有实体墙）
    out.wallLine=[];
    for(let t=0;t<=10;t++){
      const x=rect.xlo+(rect.xhi-rect.xlo)*t/10;
      const z0=cz;
      let h=null; try{h=col.queryRay(x,y,z0,0,0,1,rect.zhi-z0+2);}catch(e){}
      out.wallLine.push(h&&h.x!==undefined?+Math.abs(h.z-z0).toFixed(2):null);
    }
  }
  return out;
});
console.log(JSON.stringify(info,null,1).slice(0,4000));
await b.close();
