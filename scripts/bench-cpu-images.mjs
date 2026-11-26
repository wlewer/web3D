/**
 * CPU 镜像 A/B：同一份录制导入包 + 同一已知位姿，各跑 400 步，比较耗时与产物。
 * 用法: node scripts/bench-cpu-images.mjs [importUid]
 * 前置：docker 已加载 opensplat:cpu / opensplat.opt:cpu-* 镜像。
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const importUid = process.argv[2] || 'orbit_0f0342db';
const POSE = `.workbuddy/poses-${importUid}.json`;
const API = 'http://localhost:8000/api/v1';

// 从导入包取 poses.json（后端接口即可，避免读本地路径耦合）
const resp = await fetch(`${API}/generation/opensplat/imports/${importUid}`);
if (!resp.ok) throw new Error(`imports API ${resp.status}`);
const pkg = await resp.json();
if (!pkg?.data?.hasPoses) throw new Error('导入包缺少已知位姿');

// 后端不直接暴露 poses，从磁盘读取（同机部署）
const posesSrc = `models/opensplat/_imports/${importUid}/poses.json`;
if (!fs.existsSync(posesSrc)) throw new Error(`poses.json 不存在: ${posesSrc}`);
fs.copyFileSync(posesSrc, POSE);

const images = `models/opensplat/_imports/${importUid}/images`;
const tags = ['opensplat:cpu', 'opensplat.opt:cpu-pgo-gen', 'opensplat.opt:cpu-pgo-csr-v1', 'opensplat.opt:cpu-nopgo-baseline'];
const rows = [];
for (const tag of tags) {
  const uid = `bench_${tag.replace(/[^a-z0-9]+/gi, '_')}_${Date.now().toString(36)}`;
  const env = { ...process.env, OPENSPLAT_IMAGE: tag, PYTHONIOENCODING: 'utf-8' };
  const t0 = Date.now();
  try {
    execFileSync('.venv312/Scripts/python.exe', [
      'vendors/openSplat/train_pipeline.py',
      '--images_dir', images,
      '--uid', uid,
      '--output_dir', 'models/opensplat',
      '--iters', '400',
      '--device', 'cpu',
      '--num_threads', '4',
      '--ai_enabled', '0',
      '--ai_early_stop', '0',
      '--ai_image_filter', '0',
      '--ai_param_advisor', '0',
      '--poses_json', POSE,
    ], { env, stdio: 'ignore' });
    const ply = `models/opensplat/${uid}.ply`;
    rows.push({ tag, uid, ok: true, seconds: Math.round((Date.now() - t0) / 1000), plyBytes: fs.existsSync(ply) ? fs.statSync(ply).size : null });
  } catch (e) {
    rows.push({ tag, uid, ok: false, error: String(e).slice(0, 200), seconds: Math.round((Date.now() - t0) / 1000) });
  }
  console.log(JSON.stringify(rows.at(-1)));
}
fs.writeFileSync('.workbuddy/cpu-image-bench.json', JSON.stringify(rows, null, 2));
console.log('BENCH', JSON.stringify(rows));
