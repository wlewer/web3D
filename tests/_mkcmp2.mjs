import sharp from 'sharp';
const dir = process.argv[2];
const names = process.argv.slice(3);
const w = +process.env.CMPW || 900;
const metas = [];
for (const n of names) {
  const m = await sharp(`${dir}/${n}.png`).metadata();
  const h = Math.round(m.height * (w / m.width));
  const b = await sharp(`${dir}/${n}.png`).resize({ width: w }).png().toBuffer();
  metas.push({ w, h, b, n });
}
const H = Math.max(...metas.map(x => x.h));
await sharp({ create: { width: w * names.length, height: H, channels: 3, background: '#111' } })
  .composite(metas.map((x, i) => ({ input: x.b, left: i * w, top: 0 })))
  .flatten({ background: '#111' })
  .png().toFile(`${dir}/big_${names.join('__')}.jpg`.replace(/\.jpg$/, '.png'));
console.log('ok', `${dir}/big_${names.join('__')}.png`, w * names.length, H);
