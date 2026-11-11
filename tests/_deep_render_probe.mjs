/**
 * 深探针（真实抽帧）——回答"三五秒能不能拿到真实信息"
 * ============================================================================
 * 为什么要这个：3DGS 流式加载有 下载 / 解码 / 骨架 / 全量 四段，3~5 秒只能拍到"加载中"。
 * 本探针**每 5 秒真实抽一帧**（整页截图 = 浏览器真实像素，不是 canvas.toDataURL 的测试通道），
 * 连续采样 120 秒，并同步记录：加载进度 / 场景内真实 splat 数量 / 海报是否还在 / 相机是否落位。
 * 结果交给 tests/_render_metrics.py 做像素度量（亮度/非黑/边缘），用数据判"黑屏/稀疏/正常"。
 *
 * 对照组 = 空间demo（房屋后院，单级 meta.json，平台里能正常渲染）
 * 实验组 = 《千年处州入画来》（lod-meta.json，后台标为 LOD 包）
 * ★ 对照组的用途是**反证度量本身**：如果对照组也测出"全黑"，说明是探针/指标错，不是模型错。
 *
 * 全程只读用户场景（对照组不写库）；实验组用临时场景，结束删除。
 */
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';

const API = 'http://127.0.0.1:8000/api/v1';
const CONTROL_SCENE = process.env.CONTROL || '8e41e270-9552-4304-899f-11aeb2f752ec';
const LOD_MODEL = process.env.MODEL || 'c1d94f15';
const SAMPLE_MS = 5000;
const TOTAL_MS = 120000;
const OUT = 'tests/out/spatial/deep';
mkdirSync(OUT, { recursive: true });

let token = '';
const api = async (path, opts = {}) => {
  const r = await fetch(`${API}${path}`, { ...opts, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });
  const t = await r.text();
  try { return { status: r.status, body: t ? JSON.parse(t) : null }; } catch { return { status: r.status, body: t }; }
};

const browser = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle', '--use-angle=d3d11', '--window-size=1560,940'] });
const ctx = await browser.newContext({ viewport: { width: 1500, height: 880 } });
const page = await ctx.newPage();
const results = { control: [], subject: [], meta: {} };
let tempScene = null;

/** 读一帧真实状态（不截图） */
const readState = () => page.evaluate(() => {
  const v = window.__spViewer?.current;
  const s = v?.getStats?.();
  const scene = v?.getScene?.();
  // 真实进场景的 splat 数：遍历所有带数值 count 的对象（SplatMesh / SogsSplat / 骨架）
  let splats = 0; let objs = 0; const types = {};
  try {
    scene?.traverse?.((o) => {
      if (o && typeof o.count === 'number' && o.count > 0) { splats += o.count; objs += 1; types[o.type || o.constructor?.name || '?'] = (types[o.type || o.constructor?.name || '?'] || 0) + 1; }
    });
  } catch { /* 遍历失败不影响读数 */ }
  const imgs = [...document.querySelectorAll('.sp-viewport img')];
  const poster = imgs.find((im) => /covers|thumb|poster/i.test(im.getAttribute('src') || ''));
  const posterOpacity = poster ? Number(getComputedStyle(poster.closest('div[style*="absolute"]') || poster).opacity) : null;
  let gl = 'n/a';
  try {
    const canvas = document.querySelector('.sp-viewport canvas');
    const g = canvas?.getContext('webgl2') || canvas?.getContext('webgl');
    const ext = g?.getExtension('WEBGL_debug_renderer_info');
    gl = ext ? String(g.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : 'unknown';
  } catch { /* ignore */ }
  return {
    stats: s ? { loaded: !!s.loaded, loading: !!s.loading, progress: s.progress ?? 0, fps: s.fps ?? 0, frame: s.frame ?? 0 } : null,
    splats, splatObjects: objs, types,
    posterPresent: !!poster, posterOpacity,
    cam: v?.saveCameraConfig?.() ?? null,
    docCam: window.__spDebug?.camPose ?? null,
    gl,
  };
});

const sample = async (tag) => {
  const t0 = Date.now();
  const rows = [];
  for (let i = 0; ; i++) {
    const t = Math.round((Date.now() - t0) / 1000);
    const st = await readState().catch((e) => ({ error: String(e) }));
    const shot = `${OUT}/${tag}-${String(t).padStart(3, '0')}s.png`;
    await page.screenshot({ path: shot }).catch(() => {});
    rows.push({ t, shot, ...st });
    console.log(`[${tag}] +${t}s progress=${st?.stats?.progress} loaded=${st?.stats?.loaded} splats=${st.splats} poster=${st.posterPresent ? st.posterOpacity : 'none'} fps=${st?.stats?.fps}`);
    if (Date.now() - t0 >= TOTAL_MS) break;
    await page.waitForTimeout(SAMPLE_MS);
  }
  return rows;
};

try {
  await page.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(1100);
  const q = page.locator('text=快速登录').first();
  if (await q.count()) { await q.click(); await page.waitForTimeout(1800); }
  token = await page.evaluate(() => localStorage.getItem('access_token') || '');

  // ── 对照组：用户真实场景（只读） ──
  console.log('\n=== CONTROL: 空间demo（房屋后院 / meta.json） ===');
  await page.goto(`http://localhost:5173/spatial-editor?scene=${CONTROL_SCENE}`, { waitUntil: 'domcontentloaded' });
  results.control = await sample('ctl');
  results.meta.controlGl = results.control[0]?.gl ?? null;

  // ── 实验组：《千年处州入画来》LOD 包（临时场景，字段取模型库真值） ──
  console.log('\n=== SUBJECT: 千年处州入画来（lod-meta.json） ===');
  const ml = (await api('/models?page=1&page_size=500')).body;
  const list = ml?.data?.items || ml?.data || ml?.items || [];
  const m = list.find((x) => String(x.id).startsWith(LOD_MODEL));
  if (!m) throw new Error('LOD 模型未在模型库列表中找到');
  const detail = (await api(`/models/${m.id}`)).body?.data ?? (await api(`/models/${m.id}`)).body;
  const created = (await api('/scenes', { method: 'POST', body: JSON.stringify({ name: '深探针-LOD渲染' }) })).body;
  tempScene = (created.data || created).id;
  const abs = (u) => (String(u || '').startsWith('http') ? String(u) : `http://localhost:8000${u}`);
  await api(`/scenes/${tempScene}`, {
    method: 'PUT',
    body: JSON.stringify({
      name: '深探针-LOD渲染', status: 'draft', panels: [], instances: [], cruise: null, coverUrl: null, panelCullM: null, data: {},
      room: {
        model: {
          modelId: detail.id,
          name: detail.display_name || detail.name,
          url: abs(detail.stream_url || detail.model_url),
          format: String(detail.format || 'ply'),
          streaming: true,
          thumbnail: detail.thumbnail_url ? abs(detail.thumbnail_url) : undefined,
          category: detail.category,
          fileSize: detail.file_size,
          // 直接给模型库真值，排除"同步没到"的干扰，只看渲染
          modelTransform: detail.metadata_json?.renderConfig?.modelTransform,
          cameraParams: detail.camera_params,
        },
        transform: { position: [0, 0, 0], rotation: [0, 0, 0], scale: 1 },
        description: '',
      },
    }),
  });
  await page.goto(`http://localhost:5173/spatial-editor?scene=${tempScene}`, { waitUntil: 'domcontentloaded' });
  results.subject = await sample('sub');
  results.meta.subjectGl = results.subject[0]?.gl ?? null;
} finally {
  try { if (tempScene) await api(`/scenes/${tempScene}`, { method: 'DELETE' }); } catch { /* ignore */ }
  writeFileSync(`${OUT}/summary.json`, JSON.stringify(results, null, 1), 'utf-8');
  console.log(`\nsaved ${OUT}/summary.json`);
  await browser.close();
}
