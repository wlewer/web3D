/**
 * 场景编排器 —— 数据访问层
 *
 * 1) 模型库：复用 `modelApi.getList`（axios 已转 camelCase）
 * 2) 场景读写：**E1 已落地**，直连后端 `scenes` API（2026-09-11）
 *      GET    /api/v1/scenes                 列表
 *      POST   /api/v1/scenes                 新建
 *      GET    /api/v1/scenes/{id}            取文档
 *      PUT    /api/v1/scenes/{id}            整集保存（乐观锁，409 冲突）
 *      DELETE /api/v1/scenes/{id}            软删
 *      POST   /api/v1/scenes/{id}/publish    发布（体检不过 400）
 *      GET    /api/v1/scenes/{id}/manifest   实时清单（编辑器预览）
 *
 * ★ 离线兜底（不可省）：网络层失败（无 response）时把整份文档写 localStorage 并
 *   回报 `offline: true`——编排成果是运营的劳动量，**绝不能因为后端掉线就丢**。
 *   注意区分：409/400 等业务错误**不降级**（否则用户会误以为存上了）。
 *
 * @date 2026-09-11
 */
import { axiosInstance } from '@/admin/core/providers';
import { modelApi } from '../model/api';
import { getEngineBase } from '@/utils/apiConfig';
import { isRenderableFormat, isSplatFormat, isSpaceBaseModel, isSpaceCategory } from './format';
import type { ModelRef, SceneDocument } from './types';

/** 本地暂存 key（与离线兜底共用） */
const LOCAL_KEY = 'web3d:scene-composer:v1';

/** 把模型库的相对资源路径解析为可加载的绝对地址 */
export function resolveModelUrl(url: string): string {
  if (!url) return '';
  if (/^(https?:)?\/\//.test(url) || url.startsWith('data:') || url.startsWith('blob:')) return url;
  const base = getEngineBase();
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

/**
 * 语音导览音频地址解析（与 `resolveModelUrl` **严格同构**）
 *
 * ★ 跨平台通用性的根因（设计 v1.1 §9.2）：manifest 里存**相对路径**（如
 *   `/audio-guide/{hash}.mp3`），经本函数拼 `getEngineBase()` origin。
 *   因为小程序 web-view 能加载展厅的前提就是该 origin 已是**已登记业务域名**
 *   （模型资源也走这），音频同源 ⇒ 自动继承白名单，无需为音频单独登记。
 *   禁止存绝对 URL —— 历史教训：URL 域写死导致换环境全挂。
 */
export function resolveAudioUrl(url: string): string {
  return resolveModelUrl(url);
}

/**
 * 语音导览音频**预热**（P1）：POST /scenes/{id}/audio-guide/warm
 *
 * ★ fire-and-forget 语义：只是「趁用户看确认弹窗这几秒，尽量提前把 MP3 合成好」，
 *   **失败 / 超时一律静默返回 0** —— 发布绝不依赖它（未命中 ⇒ 该条不出 audioUrl，
 *   前台自动降级为「不显示 🔊」，发布本身照常成功）。
 *   调用方**不应 await 它阻塞交互**。
 *
 * @returns 本次提交预热的文本条数（0 = 无需预热或提交失败，两者都不影响发布）
 */
export async function warmAudioGuide(sceneId: string): Promise<number> {
  if (!sceneId) return 0;
  try {
    const resp = await axiosInstance.post(`/scenes/${encodeURIComponent(sceneId)}/audio-guide/warm`);
    const payload = resp?.data as { warming?: number } | undefined;
    return Number(payload?.warming ?? 0);
  } catch {
    // 预热失败是**预期内**的降级路径，不打扰用户（发布时自然无该条语音）
    return 0;
  }
}

/** 模型库记录 → 编排器用的引用（含 URL 解析）
 *
 * ★ URL 选择遵循**项目既有约定**（StreamModelCard / StreamingTestPage / AnnotationLayer 同款）：
 *   有流式资产（stream_url 指向 meta.json/.sog）→ **优先流式 URL**，否则回退源文件 URL。
 *   为什么：空间级 PLY 动辄 0.5–2.2 GB，直接下载体验极差；meta.json + webp 是渐进加载，
 *   打开即可见。编排器底模与商品实例统一走这条路径。
 *
 * ★ 2026-09-14 修正：上一版曾用 `/\.json$/ 一律跳过` 来躲避一个坏模型（文件已丢失），
 *   结果**误杀了全部 json+webp 流式空间模型**。正确做法是按 URL 形态判定族（见 format.ts
 *   familyOf），而不是拉黑扩展名——坏模型交给加载失败提示兜底即可。
 */
function toModelRef(raw: any): ModelRef | null {
  const modelUrl = String(raw.modelUrl || raw.modelUrlFallback || '').trim();
  const streamUrl = String(raw.streamUrl || '').trim();

  // 流式入口优先（meta.json / .sog 是项目的流式交付格式）
  //
  // ★ 2026-09-14 悟空根因修正：
  //   此前无条件优先 stream_url（meta.json），导致「有 sog 包的模型」在编辑器里走
  //   流式加载路径 → Spark Worker 不认 .json 扩展名 → "Unknown file type" 加载失败。
  //   而 SOG 本身就是 ZIP 打包的标准格式（Spark 原生 PCSOGSZIP 支持），无需解包。
  //   规则改为：**sog 格式 + model_url 是 .sog 文件 → 优先用 sog 直连**；
  //   仅当没有可用 sog 包时才降级到流式 meta.json（纯流式模型无 output.sog）。
  const modelExt = modelUrl.split(/[?#]/)[0].split('/').pop()?.split('.').pop()?.toLowerCase() ?? '';
  const isPackedSog = String(raw.format || '').toLowerCase() === 'sog' && modelExt === 'sog';
  const streamUsable = !isPackedSog && !!streamUrl && /\.(json|sog)(?:\?.*)?$/i.test(streamUrl);
  const rawUrl = (streamUsable ? streamUrl : modelUrl) || streamUrl || modelUrl;
  if (!rawUrl) return null;

  const fileName = rawUrl.split(/[?#]/)[0].split('/').pop() ?? '';
  const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';

  // 可渲染性：**URL 扩展名优先，白名单复用 format.ts 单一真源**
  //   （旧实现另起一份 RENDERABLE_EXTS，漏了 rad/ksplat，与 format.ts 分叉——已删）
  //   · `json` 不在 format 白名单里，但它是流式 PCSOGS 的合法入口 → 放行
  //   · 无扩展名的 URL 无法自证 → 退回看库声明的 format 是否可渲染
  const extOk = !ext || ext === 'json' || isRenderableFormat(ext);
  const noExtOk = !!ext || isRenderableFormat(String(raw.format || ''));
  if (!extOk || !noExtOk) {
    console.warn(`[scene-composer] 模型「${raw.displayName || raw.name}」不可渲染(url=.${ext || '(无)'}, format=${raw.format})，跳过`);
    return null;
  }

  const rc = raw.metadataJson?.renderConfig ?? raw.metadata_json?.renderConfig;
  const sizeRaw = raw.fileSize ?? raw.file_size;
  // 模型自带镜头（原始 JSON 字符串）：选底模时采纳为场景默认机位，见 types.cameraPoseFromModel
  const camRaw = raw.cameraParams ?? raw.camera_params;
  // 流式判定：必须与实际选用的 URL / 库标记一致
  //   （不再用 `!!raw.streamUrl`——stream_url 存在但被 streamUsable 否决时，
  //     选了源文件却标 streaming 会造成下游误判；ModelLoader 虽有防御，但标记本身就该准）
  // ★ 2026-11-09：LOD 包（lod-meta.json）**不要回落**成 meta.json —— ModelLoader 已支持
  //   「按最细层瓦片自解码」；硬替换会中断分级加载（实测 AbortError + 长时间空白）。
  const streaming = ext === 'json' || raw.format === 'streaming';
  return {
    modelId: String(raw.id),
    name: raw.displayName || raw.name || '未命名模型',
    url: resolveModelUrl(rawUrl),
    format: String(raw.format || (streaming ? 'streaming' : 'unknown')),
    streaming,
    thumbnail: raw.thumbnailUrl ? resolveModelUrl(raw.thumbnailUrl) : undefined,
    modelTransform: rc?.modelTransform ?? undefined,
    category: raw.category ? String(raw.category) : undefined,
    fileSize: typeof sizeRaw === 'number' ? sizeRaw : Number(sizeRaw) || undefined,
    cameraParams: camRaw ? String(camRaw) : undefined,
  };
}

/* ==========================================================================
 * 「空间底模」候选判定 —— 口径唯一定义在 format.ts（isSpaceBaseModel）
 * 此处仅做导入再导出，兼容既有 `from '../api'` 引用。
 * ========================================================================== */
export { SPACE_CATEGORIES, SPACE_MIN_BYTES, isSpaceBaseModel, isSpaceCategory } from './format';

/**
 * 拉取可用于编排的模型清单。
 * @param options.onlySplat true=只要高斯族（作为乘场高斯实例）
 *   注：商品实例支持**全格式**（高斯族 + 网格族），所以「添加商品」不传此参数。
 * @param options.spaceOnly true=只要「空间底模」候选（见 format.isSpaceBaseModel）
 * @param options.category 按 ModelCategory 精确过滤（后端 /models/?category=）
 */
export async function fetchModels(options?: {
  pageSize?: number;
  onlySplat?: boolean;
  /** ★ 只要「空间底模」候选（见 format.isSpaceBaseModel） */
  spaceOnly?: boolean;
  category?: string;
}): Promise<ModelRef[]> {
  // spaceOnly 的判定跨「分类 OR 尺寸」两条件，后端单值 category 过滤覆盖不了，
  // 因此拉全量后在本地筛选（模型库规模百级，代价可忽略）。
  //
  // ★★ 参数名必须用 snake_case `page_size`（2026-09-14 血的教训）：
  //   axios 请求拦截器（admin/core/providers/axios.ts:148）**只加 token、不做 key 转换**，
  //   `transformKeys` 仅作用于响应（同文件 :184）。后端签名是 `page_size: int = Query(10, …)`，
  //   传 `pageSize` 会被**静默忽略 → 永远只返回 10 条**！这正是「空间底模只有 3 个」的真凶：
  //   全库 137 个模型，只拿到 sort_order 前 10 条，其中仅 3 个符合空间条件。
  //   项目既有写法均显式用 page_size（MobileManagementPage / OfficialTemplateManagement /
  //   Model3DPicker），此处对齐。
  const pageSize = options?.pageSize ?? 500; // 后端 Query 上限即 500
  // ★ lite=1：不拉「逐模型磁盘探测/任务徽标」——那是 74s 的元凶，编辑器只认 url/format/名称
  const params: Record<string, any> = { page: 1, page_size: pageSize, lite: 1 };
  if (options?.category && !options?.spaceOnly) params.category = options.category;
  const resp = await modelApi.getList(params);
  const list: any[] = (resp as any)?.data?.data ?? (resp as any)?.data?.items ?? [];
  const refs = list
    .filter((m) => m.status !== 'rejected')
    .filter((m) => (options?.onlySplat ? isSplatFormat(String(m.format)) : true))
    .map(toModelRef)
    .filter((m): m is ModelRef => m !== null);

  if (!options?.spaceOnly) return refs;

  // 空间底模候选排序：① 建筑/场景/自然分类优先（最贴切的场地）
  //                  ② 同组内按文件大小降序（大件 = 可走进去的大场景）
  return refs
    .filter(isSpaceBaseModel)
    .sort((a, b) => Number(isSpaceCategory(b)) - Number(isSpaceCategory(a)) || (b.fileSize ?? 0) - (a.fileSize ?? 0));
}

/* ==========================================================================
 * 编辑器外观（画布背景配色盘）—— 后台唯一真源
 * ========================================================================== */

export interface BgOption {
  id: string;
  label: string;
  color: string;
  /** ★ 2026-11-10：透明档（画布 alpha=0，由宿主渐变承接） */
  transparent?: boolean;
}

export interface EditorAppearance {
  defaultId: string;
  backgrounds: BgOption[];
}

/** 后台没配/接口失败时的兜底色板（黑白 + 3 色，保证编辑器永远有背景可选） */
export const FALLBACK_BG_PALETTE: EditorAppearance = {
  defaultId: 'ink',
  backgrounds: [
    { id: 'ink', label: '曜石黑', color: '#0b1120' },
    { id: 'paper', label: '宣纸白', color: '#f5f6f8' },
    { id: 'navy', label: '深海蓝', color: '#0d2137' },
    { id: 'slate', label: '雾灰', color: '#e8eaf0' },
  ],
};

/**
 * 读取后台配色盘。**失败绝不抛**：背景色只是观感，拿不到就用兜底色板，
 * 不能因为一个设置接口把整个编辑器卡在加载态。
 */
export async function fetchEditorAppearance(): Promise<EditorAppearance> {
  try {
    const resp = await axiosInstance.get<{ value?: EditorAppearance }>('/settings/editor-appearance');
    const v = resp?.data?.value;
    if (!v || !Array.isArray(v.backgrounds) || v.backgrounds.length === 0) return FALLBACK_BG_PALETTE;
    const colors = v.backgrounds.filter((b) => b && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(b.color));
    // 保留 transparent 标记（后端白名单已校验，仅布尔）
    if (!colors.length) return FALLBACK_BG_PALETTE;
    return { defaultId: v.defaultId || colors[0].id, backgrounds: colors };
  } catch {
    return FALLBACK_BG_PALETTE;
  }
}

/* ==========================================================================
 * 标注配图上传（走 /app/scene-notes 静态目录；绝不用 base64 直存）
 * ========================================================================== */

/**
 * ★ 上传子标注配图 → 返回可直接消费的图片 URL。
 * 为什么不用 base64：海报 base64 直存导致快照膨胀（7.3MB/3 张）与双存技术债，
 * 标注配图从第一天就走上传管线（文件落盘 + URL 引用）。
 *
 * ★ 2026-09-21 返回**站内相对路径**（/app/scene-notes/xx.jpg），不再 resolveModelUrl 拼绝对地址：
 *   ① 文档/快照里存 localhost:8000 绝对地址 → 换环境（部署域）全部死链；
 *   ② 画布贴图消费：dev 页(5173) 吃 8000 绝对地址 = 跨源，还需 CORS 头；相对路径经
 *      vite /app 代理或生产同域，天然免跨域。showroom 消费端 new URL(u, location.href) 自会解析。
 */
export async function uploadNoteImage(file: File): Promise<string> {
  const fd = new FormData();
  fd.append('file', file);
  const resp = await axiosInstance.post('/scenes/note-image', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
  });
  const body = (resp.data ?? {}) as Record<string, unknown>;
  const url = String(body.url ?? (body.data as Record<string, unknown> | undefined)?.url ?? '');
  if (!url) throw new Error('上传成功但未返回图片地址');
  return url.startsWith('/') ? url : `/${url}`;
}

/**
 * ★ 上传视频屏片源（2026-09-22 用户定稿「视频也可以上传」）→ /scenes/note-video。
 *   返回站内相对路径（与图片同口径：免跨域 + 防死链）。
 *   ★ timeout: 0 豁免全局 30s——大视频慢网上传必超 30s，不豁免必失败。
 */
export async function uploadNoteVideo(file: File): Promise<string> {
  const fd = new FormData();
  fd.append('file', file);
  const resp = await axiosInstance.post('/scenes/note-video', fd, {
    headers: { 'Content-Type': 'multipart/form-data' },
    timeout: 0,
  });
  const body = (resp.data ?? {}) as Record<string, unknown>;
  const url = String(body.url ?? (body.data as Record<string, unknown> | undefined)?.url ?? '');
  if (!url) throw new Error('上传成功但未返回视频地址');
  return url.startsWith('/') ? url : `/${url}`;
}

/* ==========================================================================
 * 场景读写（后端 scenes API）
 * ========================================================================== */

/** 列表摘要（与后端 SceneSummary 对齐） */
export interface SceneSummary {
  id: string;
  name: string;
  slug?: string | null;
  status: string;
  version: number;
  coverUrl?: string | null;
  roomModelId?: string | null;
  instanceCount: number;
  hotspotCount: number;
  updatedAt?: string | null;
  createdAt?: string | null;
}

export interface SaveResult {
  ok: boolean;
  /** 服务端递增后的 version，前端用它做下一次 CAS 基线 */
  version?: number;
  /** true = 乐观锁冲突（409），此时**不要**覆盖本地内容，提示用户重载 */
  conflict?: boolean;
  /** true = 网络不可达，已降级写入浏览器本地（内容未丢） */
  offline?: boolean;
  message?: string;
}

export interface PublishResult {
  ok: boolean;
  message: string;
  hotspotCount?: number;
  /**
   * 匿名取帧令牌（数据源处理设计 v1.0 §5.2）：**每次发布轮换**，
   * 随「展厅链接 ?pt=」分发；展厅匿名读面板数据需携带（未设置令牌的历史场景不校验）。
   */
  publishToken?: string | null;
  /** 阻断级问题清单（服务端体检返回） */
  problems?: string[];
}

/** 无 response = 网络层失败（后端没起 / 断网），与业务错误（4xx/5xx）区分开 */
function isNetworkError(err: any): boolean {
  return !err?.response;
}

/** 业务错误信息提取（FastAPI detail 可能是字符串或数组） */
function detailOf(err: any, fallback: string): string {
  const d = err?.response?.data?.detail;
  if (typeof d === 'string') return d;
  if (Array.isArray(d)) return d.map((x: any) => x?.msg || JSON.stringify(x)).join('；');
  return fallback;
}

/** 离线兜底读写 */
export function saveLocalDoc(doc: SceneDocument): void {
  try {
    localStorage.setItem(LOCAL_KEY, JSON.stringify(doc));
  } catch (e) {
    console.warn('[scene-composer] 本地暂存失败（可能超出配额）', e);
  }
}

export function loadLocalDoc(): SceneDocument | null {
  try {
    const raw = localStorage.getItem(LOCAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SceneDocument;
    return parsed && Array.isArray(parsed.instances) ? parsed : null;
  } catch (e) {
    // ★ 这里静默返回 null 的代价是**用户的离线草稿无声消失**：断网期间编辑的内容
    //   只剩这一份，解析失败（配额截断/手工改坏/版本不兼容）后界面看起来就是"没有草稿"，
    //   用户不会知道是自己没存过还是存了读不出。留痕，且把可恢复线索（长度/前缀）带出来。
    let size = 0;
    try {
      size = (localStorage.getItem(LOCAL_KEY) || '').length;
    } catch {
      size = -1;   // 连读都读不到（隐私模式/配额）
    }
    console.warn('[scene-composer] 离线草稿不可用（内容未丢失前请勿再次覆盖暂存）', {
      reason: (e as Error)?.message,
      bytes: size,
      key: LOCAL_KEY,
    });
    return null;
  }
}

export const sceneApi = {
  /** 场景列表（按最近更新排序） */
  async listScenes(): Promise<SceneSummary[]> {
    const resp = await axiosInstance.get('/scenes');
    return ((resp.data?.data ?? []) as SceneSummary[]).filter((s) => !!s?.id);
  },

  /** 新建场景（id 由服务端生成，前端不可自造） */
  async createScene(name = '未命名展厅'): Promise<SceneDocument | null> {
    const resp = await axiosInstance.post('/scenes', { name });
    return (resp.data?.data ?? null) as SceneDocument | null;
  },

  /** 取场景文档 */
  async fetchScene(id: string): Promise<SceneDocument | null> {
    const resp = await axiosInstance.get(`/scenes/${id}`);
    return (resp.data?.data ?? null) as SceneDocument | null;
  },

  /** 整集保存（乐观锁）。冲突不降级；网络失败降级到本地暂存。 */
  async saveScene(doc: SceneDocument, version?: number): Promise<SaveResult> {
    const body = {
      name: doc.name,
      status: doc.status,
      version, // 缺省 = 强制覆盖
      room: doc.room,
      instances: doc.instances,
      cruise: doc.cruise,
      // ★ 数据面板（2026-09-18）：场景级权威载荷随整集保存落库（scenes.panels JSON 列）
      panels: doc.panels ?? [],
      // ★ B2：场景封面随整集保存落库（scenes.cover_url）；null = 未设置/已移除
      coverUrl: doc.coverUrl ?? null,
      // ★ 看板距离剔除阈值（2026-11-07 修案）：这个键此前**从不在载荷里**，
      //   后端又去读一个不存在的列（scene.panelCullM），于是编辑器设的值永远进不了清单，
      //   前台恒回退 30m 且全链路零报错。证据与判据见 tests/verify_scene_settings_roundtrip.py。
      //   落库位置是 scenes.data.panel.cullM（零迁移），接口契约保持顶层同名。
      panelCullM: doc.panelCullM ?? null,
      // ★ 语音导览总开关（P1）：随整集保存落库（scenes.data JSON 列，零迁移）
      //   null = 未设置（后端按「开启」处理）；后端 SceneUpdate.data 已支持该字段
      data: doc.data ?? null,
    };
    try {
      const resp = await axiosInstance.put(`/scenes/${doc.id}`, body);
      const payload = resp.data ?? {};
      return {
        ok: true,
        version: payload.version ?? payload.data?.version,
      };
    } catch (err: any) {
      if (err?.response?.status === 409) {
        return {
          ok: false,
          conflict: true,
          message: detailOf(err, '场景已被他人更新，请重新载入后再编辑'),
        };
      }
      if (isNetworkError(err)) {
        saveLocalDoc(doc);
        return {
          ok: true,
          offline: true,
          message: '后端不可达，已暂存到浏览器本地（恢复连接后请再编辑一次以同步）',
        };
      }
      return { ok: false, message: detailOf(err, `保存失败（HTTP ${err?.response?.status}）`) };
    }
  },

  /** 软删场景 */
  async deleteScene(id: string): Promise<boolean> {
    await axiosInstance.delete(`/scenes/${id}`);
    return true;
  },

  /** 发布（服务端体检不过 → ok:false + problems） */
  async publishScene(id: string): Promise<PublishResult> {
    try {
      const resp = await axiosInstance.post(`/scenes/${id}/publish`);
      return {
        ok: true,
        message: resp.data?.message || '已发布',
        hotspotCount: resp.data?.hotspotCount,
        // ★ 令牌透传（S2.6）：丢掉它 = 受令牌保护的场景在展厅取数 403，面板永远只能演示帧
        publishToken: resp.data?.publishToken ?? null,
      };
    } catch (err: any) {
      // ★ 严格区分「体检不过(400)」与「网络/服务端故障」：后者不是体检问题，
      //   否则 500/断网会被误导性展示成"场景配置有问题"，让运营白改配置。
      const status = err?.response?.status;
      const detail = detailOf(err, '发布失败');
      if (status === 400) {
        const problems = detail.split('；').filter(Boolean);
        return { ok: false, message: problems[0] || '发布未通过体检', problems };
      }
      if (!err?.response) {
        return { ok: false, message: '网络不可达，发布失败：请检查后端连接后重试' };
      }
      return { ok: false, message: `发布失败（HTTP ${status}）：${detail}` };
    }
  },

  /** 实时清单（编辑器预览，含未发布草稿） */
  async fetchLiveManifest(id: string): Promise<Record<string, unknown> | null> {
    const resp = await axiosInstance.get(`/scenes/${id}/manifest`);
    return (resp.data ?? null) as Record<string, unknown> | null;
  },
};

export type SceneApi = typeof sceneApi;

/** 数据源下拉选项（面板绑定用；脱敏后的列表项） */
export interface DatasourceOption {
  id: string;
  name: string;
  type: string;
  isActive: boolean;
}

/**
 * 数据源列表（面板绑定配置的下拉数据源）。
 * 响应形状兼容：datasources 路由返回**裸数组**，但统一兜一层信封（历史事故：两处
 * fetchPublicModels 同名不同形状 → 永远空列表，见 MEMORY 易踩坑）。
 */
export async function fetchDatasourceOptions(): Promise<DatasourceOption[]> {
  const resp = await axiosInstance.get('/datasources');
  const rows: Array<Record<string, unknown>> = Array.isArray(resp.data)
    ? resp.data
    : (resp.data?.data ?? []);
  return rows
    .map((r) => ({
      id: String(r.id ?? ''),
      name: String(r.name ?? '未命名数据源'),
      type: String(r.type ?? 'rest'),
      isActive: (r.isActive ?? r.is_active) !== false,
    }))
    .filter((r) => !!r.id);
}

/** 面板绑定试取结果（走 /dashboard/frames，与匿名代理同一取数语义） */
export interface PanelBindingTestResult {
  data: Record<string, unknown> | null;
  fallback: boolean;
  error: string | null;
  updatedAt: string | null;
}

/**
 * 试取一帧（编辑器「测试取数」用）：复用统一数据帧出口，验证「数据源可用 + 字段路径正确」。
 * fields 映射成 {label: path}（与后端 map_fields / 匿名代理同一语义），返回帧 data 以 label 为键。
 */
export async function testPanelBinding(
  datasourceId: string,
  fields: Array<{ label: string; path: string }>,
): Promise<PanelBindingTestResult> {
  const fieldsParam = encodeURIComponent(
    JSON.stringify(Object.fromEntries(fields.filter((f) => f.path).map((f) => [f.label, f.path]))),
  );
  const resp = await axiosInstance.get(
    `/dashboard/frames?datasource_id=${encodeURIComponent(datasourceId)}&fields=${fieldsParam}`,
  );
  const frame = (resp.data ?? {}) as Record<string, unknown>;
  return {
    data: (frame.data ?? null) as Record<string, unknown> | null,
    fallback: !!frame.fallback,
    error: (frame.error ?? null) as string | null,
    updatedAt: (frame.updated_at ?? null) as string | null,
  };
}

