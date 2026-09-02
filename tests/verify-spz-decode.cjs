// 验证 SPZ → .splat 解码逻辑（纯 Node，复用 m12-entry.js 的 decodeSpzToSplat 纯逻辑）
// 用法: node tests/verify-spz-decode.cjs
const fs = require('fs');
const zlib = require('zlib');

const file = 'models/食物/branzino-amarin.spz';
const compressed = fs.readFileSync(file);
const buf = new Uint8Array(zlib.gunzipSync(compressed));
console.log('decompressed bytes:', buf.length);

const HARMONICS_COMPONENT_COUNT = [0, 9, 24, 45, 72];
const getFixed24 = (view, element, member) => {
  const o = element * 9 + member * 3;
  let v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getUint8(o + 2) << 16);
  if (v & 0x800000) v |= 0xff000000;
  return v;
};

const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
if (dv.getUint32(0, true) !== 0x5053474e) throw new Error('not NGSP');
const version = dv.getUint32(4, true);
const numSplats = dv.getUint32(8, true);
const shDegree = dv.getUint8(12);
const fractionalBits = dv.getUint8(13);
const HEADER = 16;
const positionScale = 1.0 / (1 << fractionalBits);
console.log('version:', version, 'numSplats:', numSplats, 'shDegree:', shDegree, 'fractionalBits:', fractionalBits, 'positionScale:', positionScale);

const positionsByteSize = numSplats * 9;
const alphasByteSize = numSplats;
const colorsByteSize = numSplats * 3;
const scalesByteSize = numSplats * 3;
const rotationsByteSize = numSplats * (version === 2 ? 3 : 4);
const harmonics = HARMONICS_COMPONENT_COUNT[shDegree] || 0;
const shByteSize = numSplats * harmonics;
console.log('expected total:', HEADER + positionsByteSize + alphasByteSize + colorsByteSize + scalesByteSize + rotationsByteSize + shByteSize);
console.log('actual total:', buf.length);
if (HEADER + positionsByteSize + alphasByteSize + colorsByteSize + scalesByteSize + rotationsByteSize + shByteSize !== buf.length) {
  console.error('❌ 字节数不匹配！格式假设错误');
  process.exit(1);
}
console.log('✅ 字节数完全匹配');

let off = HEADER;
const positions = new DataView(buf.buffer, buf.byteOffset + off, positionsByteSize); off += positionsByteSize;
const alphas = new DataView(buf.buffer, buf.byteOffset + off, alphasByteSize); off += alphasByteSize;
const colors = new DataView(buf.buffer, buf.byteOffset + off, colorsByteSize); off += colorsByteSize;
const scales = new DataView(buf.buffer, buf.byteOffset + off, scalesByteSize); off += scalesByteSize;
const rotations = new DataView(buf.buffer, buf.byteOffset + off, rotationsByteSize); off += rotationsByteSize;

// 解码并统计范围
let minX=Infinity,maxX=-Infinity,minY=Infinity,maxY=-Infinity,minZ=Infinity,maxZ=-Infinity;
let minS=Infinity,maxS=-Infinity, minRotLen=Infinity,maxRotLen=-Infinity;
const q=[0,0,0,0];
let badColor=0;
for (let i=0;i<numSplats;i++){
  const x=getFixed24(positions,i,0)*positionScale;
  const y=getFixed24(positions,i,1)*positionScale;
  const z=getFixed24(positions,i,2)*positionScale;
  if(x<minX)minX=x; if(x>maxX)maxX=x;
  if(y<minY)minY=y; if(y>maxY)maxY=y;
  if(z<minZ)minZ=z; if(z>maxZ)maxZ=z;
  // rotation v2
  const rx=rotations.getUint8(i*3+0)/127.5-1.0;
  const ry=rotations.getUint8(i*3+1)/127.5-1.0;
  const rz=rotations.getUint8(i*3+2)/127.5-1.0;
  q[3]=Math.sqrt(Math.max(0,1-(rx*rx+ry*ry+rz*rz)));
  q[0]=rx;q[1]=ry;q[2]=rz;
  const rotLen=Math.sqrt(q[0]*q[0]+q[1]*q[1]+q[2]*q[2]+q[3]*q[3]);
  if(rotLen<minRotLen)minRotLen=rotLen; if(rotLen>maxRotLen)maxRotLen=rotLen;
  // scale
  const s0=scales.getUint8(i*3+0)/16.0-10.0;
  const s1=scales.getUint8(i*3+1)/16.0-10.0;
  const s2=scales.getUint8(i*3+2)/16.0-10.0;
  const rawS=Math.exp(s0);
  if(rawS<minS)minS=rawS; if(rawS>maxS)maxS=rawS;
  // color DC
  const fdc0=(colors.getUint8(i*3+0)/255-0.5)/0.15;
  if(!isFinite(fdc0)||Math.abs(fdc0)>10) badColor++;
}
console.log('\n--- 解码范围验证 ---');
console.log('position X:', minX.toFixed(3), '~', maxX.toFixed(3));
console.log('position Y:', minY.toFixed(3), '~', maxY.toFixed(3));
console.log('position Z:', minZ.toFixed(3), '~', maxZ.toFixed(3));
console.log('raw scale:', minS.toExponential(2), '~', maxS.toExponential(2));
console.log('rotation len:', minRotLen.toFixed(4), '~', maxRotLen.toFixed(4), '(应≈1.0)');
console.log('badColor(f_dc超出±10):', badColor);

const valid = isFinite(minX) && isFinite(maxX) && Math.abs(maxX-minX) < 1e6 && Math.abs(minRotLen-1)<0.1;
console.log(valid ? '\n✅ 解码逻辑合理，可渲染' : '\n❌ 解码异常');
