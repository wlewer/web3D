// 验证 platform-grab.js 内置 ZIP 打包器（STORE）产出可被标准解压器接受的 .sog 容器。
// 做法：从源码原样提取 crc32 + zipBuilder（测试的就是线上真代码），Node 生成 zip，
//       再用 Python zipfile 严格校验（testzip CRC + 条目名 + 字节内容一致）。
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const SRC = path.join(__dirname, '..', 'mobile-apps', 'capacitor-app', 'www', 'platform-grab.js');
const src = fs.readFileSync(SRC, 'utf8');

function extract(re, label) {
  const m = src.match(re);
  if (!m) { console.error('FAIL: 未能从源码提取 ' + label); process.exit(1); }
  return m[0];
}

const crcSrc = extract(/var CRC_TABLE[\s\S]*?function crc32\(u8\) \{[\s\S]*?\n  \}/, 'crc32');
const zipSrc = extract(/\/\*\* 增量 ZIP 构建[\s\S]*?function zipBuilder\(\) \{[\s\S]*?\n  \}/, 'zipBuilder');

// 在受控作用域里求值真代码
const factory = new Function(
  'TextEncoder',
  crcSrc + '\n' + zipSrc + '\nreturn zipBuilder;'
);
const zipBuilder = factory(require('util').TextEncoder || TextEncoder);

(async () => {
  const enc = new TextEncoder();
  const b = zipBuilder();
  const metaContent = JSON.stringify({ means_l: 'means_l.webp', test: true });
  const shard = enc.encode('FAKEWEBPDATA-' + 'x'.repeat(1000));
  b.add('meta.json', enc.encode(metaContent));
  b.add('means_l.webp', shard);
  b.add('quats.webp', enc.encode('quats-payload'));
  const blob = b.finish();
  const buf = Buffer.from(await blob.arrayBuffer());
  const out = path.join(__dirname, '_tmp_sog_probe.zip');
  fs.writeFileSync(out, buf);
  console.log('zip 生成:', buf.length, 'bytes');

  const py = `
import sys, zipfile, hashlib
z = zipfile.ZipFile(r'''${out.replace(/\\/g, '/')}''')
bad = z.testzip()
assert bad is None, 'CRC 校验失败: ' + str(bad)
names = z.namelist()
assert names == ['meta.json', 'means_l.webp', 'quats.webp'], '条目名异常: ' + repr(names)
meta = json.loads(z.read('meta.json').decode('utf-8')) if False else None
import json
meta = json.loads(z.read('meta.json').decode('utf-8'))
assert meta['means_l'] == 'means_l.webp' and meta['test'] is True, 'meta.json 内容不符'
data = z.read('means_l.webp')
assert data.startswith(b'FAKEWEBPDATA-') and len(data) == 1013, '分片内容不符: ' + str(len(data))
assert z.read('quats.webp') == b'quats-payload'
print('PYTHON-ZIPFILE-OK')
`;
  fs.writeFileSync(path.join(__dirname, '_tmp_verify.py'), py);
  try {
    const outp = execSync('python "' + path.join(__dirname, '_tmp_verify.py') + '"', { encoding: 'utf8' });
    console.log(outp.trim());
    console.log('判定: PASS —— .sog 容器（ZIP/STORE）结构+CRC+内容全部通过标准解压器校验');
  } finally {
    fs.unlinkSync(out);
    fs.unlinkSync(path.join(__dirname, '_tmp_verify.py'));
  }
})().catch(e => { console.error('FAIL:', e.message); process.exit(1); });
