import sharp from 'sharp';
const names = process.argv.slice(3);
const dir = process.argv[2];
const W = 760;
const w = Math.round(W / names.length);
const metas = [];
const bufPromises = [];
for (const n of names) {
  const m = await sharp(`${dir}/${n}.png`).metadata();
  const h = Math.round(m.height * (w / m.width));
  const b = await sharp(`${dir}/${n}.png`).resize({ width: w, height: h, fit:'inside' }).png().toBuffer();
  metas.push({ w, h, b, n });
}
const H = Math.max(...metas.map(x => x.h));
const composite = metas.map((x, i) => ({ input: x.b, left: i * w, top: 0 }));
await sharp({ create: { width: w * names.length, height: H, channels: 3, background: '#111' } })
  .composite(composite).png().toFile(`${dir}/cmp_${names.join('_')}.png`);
console.log('ok', `${dir}/cmp_${names.join('_')}.png`, w * names.length, H);
