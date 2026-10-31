// 知天下 .sog 真文件取证：Range 拉中央目录 + meta.json，对比 meta 声明文件名 vs zip 实际条目
const URL = process.argv[2];
const tail = await fetch(URL, { headers: { Range: 'bytes=-65536' } });
if (!tail.ok && tail.status !== 206) throw new Error('tail ' + tail.status);
const tb = new Uint8Array(await tail.arrayBuffer());
const tailStart = 0; // 206 时为文件末 64KB
const dv = new DataView(tb.buffer);
let eocd = -1;
for (let i = tb.length - 22; i >= 0; i--) {
  if (tb[i] === 0x50 && tb[i + 1] === 0x4b && tb[i + 2] === 0x05 && tb[i + 3] === 0x06) { eocd = i; break; }
}
if (eocd < 0) throw new Error('EOCD 未找到（尾部 64KB 不够？）');
const count = dv.getUint16(eocd + 10, true);
const cdSize = dv.getUint32(eocd + 12, true);
const cdOffAbs = dv.getUint32(eocd + 16, true);
console.log('entries=' + count + ' cdOff=' + cdOffAbs + ' cdSize=' + cdSize);
// 中央目录紧邻 EOCD 之前：cdStart = eocd - cdSize（EOCD 无总长字段，勿读 +32）
const cdStart = eocd - cdSize;
if (cdStart < 0) throw new Error('中央目录超出尾部范围');
const ents = [];
let p = cdStart;
for (let k = 0; k < count; k++) {
  const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
  const method = dv.getUint16(p + 10, true);
  const csize = dv.getUint32(p + 20, true);
  const lho = dv.getUint32(p + 42, true);
  let nm = ''; for (let j = 0; j < nl; j++) nm += String.fromCharCode(tb[p + 46 + j]);
  ents.push({ name: nm, method, csize, lho });
  p += 46 + nl + el + cl;
}
console.log('zip 条目:'); ents.forEach(e => console.log('  ', e.name, 'method=' + e.method, 'size=' + e.csize));
// LFH 名长 → meta.json 数据绝对偏移
const me = ents.find(e => e.name === 'meta.json');
if (!me) throw new Error('无 meta.json');
const lfh = await fetch(URL, { headers: { Range: 'bytes=' + me.lho + '-' + (me.lho + 29) } });
const lb = new Uint8Array(await lfh.arrayBuffer());
const lv = new DataView(lb.buffer);
const lnl = lv.getUint16(26, true), lel = lv.getUint16(28, true);
const dataStart = me.lho + 30 + lnl + lel;
const mj = await fetch(URL, { headers: { Range: 'bytes=' + dataStart + '-' + (dataStart + me.csize - 1) } });
const meta = JSON.parse(new TextDecoder().decode(await mj.arrayBuffer()));
console.log('\nmeta.version=', meta.version, ' count=', meta.count);
for (const k of ['means', 'scales', 'quats', 'sh0', 'shN']) {
  const v = meta[k];
  console.log('  meta.' + k + '.files =', v && JSON.stringify(v.files),
    v && v.codebook ? '[+codebook]' : '', v && (v.mins || v.min) ? '[+mins]' : '', v && (v.maxs || v.max) ? '[+maxs]' : '');
}
// 匹配性判定（与引擎 === 精确比对同口径）
const names = ents.map(e => e.name);
let mismatch = 0;
for (const k of ['means', 'scales', 'quats', 'sh0', 'shN']) {
  const v = meta[k];
  if (!v || !Array.isArray(v.files)) continue;
  for (const f of v.files) {
    const ok = names.includes(f);
    if (!ok) mismatch++;
    console.log((ok ? '  ✓ ' : '  ✗ ') + k + ' 声明 "' + f + '" ' + (ok ? '= zip 条目' : '≠ zip 条目（引擎 404！）'));
  }
}
console.log('\n=== ' + (mismatch ? '❌ 确认：' + mismatch + ' 个声明文件名与 zip 条目不匹配（黑屏根因实锤）' : '✅ 文件名全部匹配（需另查）') + ' ===');

// ── 附加取证：各 webp 分片解码后尺寸（对比手机 GPU MAX_TEXTURE_SIZE）──
function webpDims(b) {
  if (b.length < 30) return null;
  const four = String.fromCharCode(...b.slice(12, 16));
  if (four === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
  if (four === 'VP8 ') return { w: (b[26] | (b[27] << 8)) & 0x3fff, h: (b[28] | (b[29] << 8)) & 0x3fff };
  if (four === 'VP8L') {
    const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
    return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 };
  }
  return { unknown: four };
}
console.log('\nwebp 分片尺寸（解码后）：');
for (const e of ents) {
  if (!/\.webp$/.test(e.name)) continue;
  const lfh2 = await fetch(URL, { headers: { Range: 'bytes=' + e.lho + '-' + (e.lho + 29) } });
  const lb2 = new Uint8Array(await lfh2.arrayBuffer());
  const lv2 = new DataView(lb2.buffer);
  const ds2 = e.lho + 30 + lv2.getUint16(26, true) + lv2.getUint16(28, true);
  const hd = await fetch(URL, { headers: { Range: 'bytes=' + ds2 + '-' + (ds2 + 39) } });
  const hb = new Uint8Array(await hd.arrayBuffer());
  const d = webpDims(hb);
  const px = d && d.w && d.h ? d.w * d.h : 0;
  const rgbaMb = px ? (px * 4 / 1048576).toFixed(0) : '?';
  const flag = d && d.w > 4096 ? ' ⚠️>4096（多数手机 GPU 上限）' : d && d.w > 8192 ? ' ⛔>8192' : '';
  console.log('  ' + e.name.padEnd(20) + (d ? d.w + '×' + d.h : JSON.stringify(d)) +
    '  解码RGBA≈' + rgbaMb + 'MB' + flag);
}
