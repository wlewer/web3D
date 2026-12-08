/**
 * 统一模型加载器 - ModelLoader
 *
 * 功能：支持多种3D模型格式的统一加载
 *
 * 【格式支持矩阵】（与 Spark 2.1.0 的 SplatFileType 对齐，勿再凭印象增删）
 * | 格式 | 加载方式 | 说明 |
 * |:--|:--|:--|
 * | spz | SplatMesh(fileType=SPZ) | 压缩高斯，16 字节/点 |
 * | splat | SplatMesh(fileType=SPLAT) | 原始高斯，32 字节/点 |
 * | sog | SplatMesh(fileType=PCSOGSZIP) | SuperSplat SOG **包**（ZIP：meta.json + webp 纹理） |
 * | meta.json | SplatMesh(url, lod=quality) | 已解包的 PCSOGS 流式目录 |
 * | rad | SplatMesh(fileType=RAD) | 分块流式高斯 |
 * | ksplat | SplatMesh(fileType=KSPLAT) | 旧版压缩格式 |
 * | ply | SplatMesh 优先，失败降级 THREE.Points | 高斯 PLY / 普通点云 |
 * | glb / gltf | GLTFLoader | 网格模型；失败回退 ZIP/OBJ |
 * | stl / obj | STLLoader / OBJLoader | 网格模型 |
 * | fbx | 不支持 | 无可用加载器 |
 *
 * ★ 历史纠正（2026-09-11）：`.sog` 单文件曾被本文件显式抛错，声称"必须走 SuperSplat
 *   viewer（iframe）"。这是**误判**——Spark 的 `getSplatFileTypeFromPath()` 明确把
 *   `sog` 映射到 `SplatFileType.PCSOGSZIP`，`getSplatFileType()` 也能从 ZIP 魔数
 *   （PK\x03\x04）识别为 `pcsogszip`。已实测：`models/ztx/大佛寺.sog` 等真实文件
 *   经 Spark 官方检测函数均返回 `pcsogszip`。该假限制已移除。
 *
 * 特点：
 * - 统一的进度回调
 * - 自动格式检测
 * - GLB加载失败时自动回退到ZIP/OBJ检测
 * - 错误处理
 * - 可复用
 */

import * as THREE from 'three';
import { SplatMesh, SplatFileType } from '@sparkjsdev/spark';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { getT } from '../../../i18n';
import { loadGaussianProgressive, loadSogsFullSplat, type SkeletonLike, type SplatMeshLike } from '../utils/pointCloudSkeleton';

export type ModelFormat =
  | 'spz' | 'splat' | 'sog' | 'rad' | 'ksplat'   // 高斯族（SplatMesh）
  | 'glb' | 'gltf' | 'ply' | 'stl' | 'obj' | 'fbx' // 网格/点云族
  | 'lod-meta';

/** 高斯族格式：SplatMesh 可直接加载（决定实例挂载到 SparkRenderer 还是 THREE.Scene） */
export const SPLAT_FAMILY: readonly ModelFormat[] = ['spz', 'splat', 'sog', 'rad', 'ksplat', 'ply'];

/**
 * 判断格式是否属于「高斯族」（SplatMesh 可加载，须挂在 SparkRenderer 下）
 * 注：`ply` 既可能是高斯 PLY 也可能是普通点云——由调用方按「优先 SplatMesh、
 * 失败降级 THREE.Points」处理，此处归类为高斯族以走成功概率更高的路径。
 */
export function isSplatFormat(format?: string): boolean {
  if (!format) return false;
  const f = format.toLowerCase().replace(/^\./, '').trim();
  if (f === 'streaming' || f === '3dgs') return true; // 流式标记（PCSOGS）
  return (SPLAT_FAMILY as readonly string[]).includes(f);
}

/**
 * ★ 单一「是否高斯泼溅」判据（2026-10-17，S1-2 / R1）：
 * 旧代码在 16 处（SmartCenteringEngine 4 + Base3DViewer 12）用 `object instanceof SplatMesh` 判断「是否为高斯」，
 * 但自解码管线历史上曾返回 THREE.Points（非 Spark SplatMesh）→ 判据恒 false →
 * 高斯被当网格走错分支（取景距离 / 裁剪 / 俯视误判，见 SmartCenteringEngine / Base3DViewer）。
 * 现以 ModelLoader 出口打的 `userData.kind` 为权威标记，instanceof 仅作兜底。
 * 注：当前各高斯加载器均已改为返回真实 SplatMesh，instanceof 多数情况下已等同；
 * 此处统一判据是为消除「依赖 instanceof」这一潜在陷阱并明确单一真源。
 *
 * ★ 用 `obj is SplatMesh` 类型守卫：保留原 `instanceof` 的**类型收窄**语义
 * （调用方在 if 分支内可直接当 SplatMesh 使用，无需再 as 断言），同时兼容
 * `userData.kind` 判定路径。不变量：所有被标 `kind:'gaussian'` 的对象均为 SplatMesh
 * （ModelLoader 全部 gaussian 出口 = SplatMesh），故该守卫对任意合法出口均成立。
 */
export function isGaussianObject(obj: THREE.Object3D | SplatMesh | null | undefined): obj is SplatMesh {
  const o = obj as (THREE.Object3D | SplatMesh) | null | undefined;
  if (!o) return false;
  const ud = (o as THREE.Object3D).userData;
  if (ud && ud.kind === 'gaussian') return true;
  if (ud && ud.kind === 'mesh') return false;
  return o instanceof SplatMesh;
}

/** 在 LoadResult 出口统一打 `userData.kind`（单一真源，供 isGaussianObject 判定） */
function markKind(result: LoadResult, kind: 'gaussian' | 'mesh'): LoadResult {
  try {
    const model = result.model as THREE.Object3D;
    const ud = model.userData ?? (model.userData = {});
    ud.kind = kind;
  } catch { /* 极少数无 userData 的对象，忽略标记 */ }
  return result;
}

export interface LoadProgress {
  progress: number;      // 进度百分比（0-100）
  stage: 'initializing' | 'loading' | 'processing' | 'rendering';  // 加载阶段
}

export interface LoadResult {
  model: THREE.Object3D | SplatMesh;  // 加载的模型
  format: ModelFormat;                 // 模型格式
  pointCount?: number;                 // 点云数量（仅SplatMesh）
}

/** LOD 序列加载：单个层级信息 */
export interface LodLevelInfo {
  level: number;        // LOD 级别 0/1/2
  description: string;  // 中文描述
  count: number;        // splat 数量
  url: string;          // 该级别 meta.json URL
}

/** LOD 序列加载：完整结果 */
export interface LodSequenceResult {
  finalMesh: SplatMesh;      // 最高级别（完整）模型
  levels: SplatMesh[];       // 按 0→1→2 顺序的各级模型
  meta: any;                 // lod-meta.json 原始数据
  levelInfos: LodLevelInfo[];
}

/** ZIP条目 */
interface ZipEntry {
  name: string;
  data: ArrayBuffer;
}

/**
 * 统一模型加载器
 */
export class ModelLoader {
  /**
   * 加载模型
   * 
   * @param url 模型URL
   * @param onProgress 进度回调（可选）
   * @returns Promise<LoadResult>
   */
  static async load(
    url: string,
    onProgress?: (progress: LoadProgress) => void,
    format?: ModelFormat,  // ★ 可选：数据库格式，优先于URL检测
    options?: {
      isStreaming?: boolean  // ★ 数据驱动流式标识
      /** ★ 渐进骨架回调（仅 .splat 大文件渐进路径会触发；null = 骨架已淡化退场） */
      onSkeleton?: (skeleton: SkeletonLike | null) => void;
      /** ★ SOGS 自解码阶段回调（接入调用方页面日志） */
      onStage?: (msg: string) => void;
      /**
       * ★ 渐进模式（2026-09-24 用户定稿两档，默认 true=「先轮廓骨架」）：
       * PLY/.splat/.spz = hold 顺序流、Range 剪影独占后写实；
       * SOG/meta.json = 抽样剪影先行再全量加密。false = 纯顺序渐进。
       */
      outlineFirst?: boolean;
      /** ★ 中止信号：切换模型时立即停下载/停解码并释放中间产物（「切换即消掉」） */
      signal?: AbortSignal;
      /**
       * ★★ 渐现水位广播（2026-09-26）：SOG/meta.json 渐现期每档 numSplats 变化时回调。
       * HUD 计数必须用它——packed.getNumSplats() 会被 Spark 排序器回写污染
       * （实测 89.7万→139.1万→倒退 89.7万 乱跳），用户观感=「卡在 80 多万」。
       */
      onWatermark?: (n: number) => void;
      /**
       * ★★ 视口提供者（2026-09-27 统一轮廓标准）：SOG 覆盖率门控需要相机 + 画布尺寸。
       *   不传 = 该格式不做真实覆盖率实测（门控退化，日志会如实标注）。
       *   ★ 2026-09-29 P0-2：camera 类型收口为 THREE.Camera（与 loadGaussianProgressive
       *   一致）——此前 unknown 使 PLY/.splat/.spz 的透传在类型层就被卡死。
       */
      getViewport?: () => { camera: THREE.Camera; width: number; height: number } | null;
      /**
       * ★★ ZIP 包内 meta 起点取景回调（2026-09-27「假立体小盒子」修复）：
       * .sog 整包的 meta 在包内，调用方无法提前取景 → 下载期间相机停默认机位，
       * 剪影上屏即「边视带/小线框」。解包拿到 means.mins/maxs 立即回调，
       * 调用方 fitCamera 后薄膜第一帧即正确机位。仅 .sog ZIP 路径回调。
       */
      onMeansBBox?: (mins: number[], maxs: number[]) => void;
      /**
       * ★★ iframe 四层预览模式（2026-09-29）：内核只跑「剪影→薄膜→填充→纹理」前三层、
       *   保留粒子骨架不建最终模型；自解码失败不再回退原生路径（预览无意义）。
       */
      previewOnly?: boolean;
    }
  ): Promise<LoadResult> {
    // ★ [数据驱动] isStreaming=true → 直接走 PCSOGS 流式加载
    //   只要有流式标识（stream_url 存在），明确使用流式格式，不依赖 URL 猜测
    //   ★ 防御（2026-09-13）：流式清单必须是 .json 入口。历史脏数据可能存在
    //     「streaming=true 但 url 指向原始大文件（如 434MB ply）」的组合——此时
    //     loadStream 会拿二进制当 meta 解析必然失败。降级按 format 正常加载
    //     （慢但能显示），总比黑屏强。
    const streamEntry = url.split(/[?#]/, 1)[0];
    if (options?.isStreaming && /\.json$/i.test(streamEntry)) {
      // ★ LOD 八叉树包分流（2026-10-16 狮子/老虎修复）：lod-meta.json 是八叉树清单、
      //   没有单级 SOG meta 的 means 段，loadStream 直接解析必报「meta.json 缺 means」，
      //   后备 Spark PCSOGS 又被 2.2.0 wasm 拒绝 ⇒ LOD 商品 100% 加载失败。
      //   → 走逐最细层瓦片自解码合并（loadLodTiles）。
      if (/lod-meta\.json$/i.test(streamEntry)) {
        console.log('🧩 [ModelLoader] isStreaming=true 且为 LOD 八叉树包，按最细层瓦片自解码:', url);
        return await this.loadLodTiles(url, onProgress, options.onSkeleton, options.onStage, options.outlineFirst, options.signal, options.onWatermark, options.getViewport, options.onMeansBBox, options.previewOnly);
      }
      console.log('🌊 [ModelLoader] isStreaming=true，走 PCSOGS 流式加载:', url);
      // ★★ 透传 getViewport / onMeansBBox（2026-09-27 修「假立体小盒子 / 稀疏框架」）：
      //   本处与下方 `/meta.json` 的 URL 兜底分支才是**真正**的流式入口（早于 switch 的
      //   case 'sog'），此前只透传 7 个参数 ⇒ 流式路径永远拿不到视口与 meta 包围盒，
      //   骨架第一帧即错机位、且密度上限永不定标。见 loadStream 的参数注释。
      return await this.loadStream(url, onProgress, options.onSkeleton, options.onStage, options.outlineFirst, options.signal, options.onWatermark, options.getViewport, options.onMeansBBox, options.previewOnly);
    }
    if (options?.isStreaming) {
      console.warn('🌊 [ModelLoader] isStreaming=true 但 URL 不是流式清单(.json)，降级按格式加载:', url);
    }

    // ★ [URL 字符串匹配] 降级检测（兼容无 isStreaming 标记的老代码场景）
    if (url.includes('/meta.json') || url.match(/\.json(?:\?.*)?$/i)) {
      // ★ LOD 八叉树包分流（同上，兼容无 isStreaming 标记的调用方）
      if (/lod-meta\.json$/i.test(url.split(/[?#]/, 1)[0])) {
        console.log('🧩 [ModelLoader] 检测到 LOD 八叉树包，按最细层瓦片自解码:', url);
        return await this.loadLodTiles(url, onProgress, options?.onSkeleton, options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.onMeansBBox, options?.previewOnly);
      }
      console.log('🌊 检测到流式格式 (meta.json)，使用原生 SplatMesh 流式加载');
      // ★★ 同上：这才是 meta.json 模型（如「其域-沙发 streaming」）的实际入口，
      //   `switch(detectedFormat)` 里的 `case 'sog'` 根本不会到达。
      return await this.loadStream(url, onProgress, options?.onSkeleton, options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.onMeansBBox, options?.previewOnly);
    }

    const detectedFormat = format || this.detectFormat(url);

    console.log(`📦 开始加载模型: ${url} (格式: ${detectedFormat})`);

    try {
      switch (detectedFormat) {
        case 'splat':
          // ★ .splat 原始格式：非压缩、大文件白屏重灾区 → 大文件走渐进骨架（边下边上屏）；
          //   小文件/渐进失败回退原两级策略（URL 直连 → 字节加载），行为完全兼容
          return await this.loadSplatProgressive(url, onProgress, options?.onSkeleton, 'splat', options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.previewOnly);
        case 'spz':
          // ★ .spz 也走渐进骨架（2026-09-24）：SPZ=整文件 gzip，浏览器可边下边解压，
          //   positions 块在最前 → 毫秒级轮廓先上屏；失败回退原两级策略
          return await this.loadSplatProgressive(url, onProgress, options?.onSkeleton, 'spz', options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.previewOnly);
        case 'rad':
          return await this.loadSplatBinary(url, onProgress, 'rad');
        case 'ksplat':
          return await this.loadSplatBinary(url, onProgress, 'ksplat');
        case 'sog':
          // SOG 有三种形态，必须分开处理：
          // 1. **未解包的 .sog 单文件** —— SuperSplat SOG 包（ZIP：meta.json + webp 纹理）
          // 2. 已解包的 PCSOGS 流式目录（URL 指向 meta.json）→ 走流式加载
          // 3. ★ LOD 八叉树包（URL 指向 lod-meta.json）→ 逐最细层瓦片自解码合并（2026-10-16）
          //    旧路径把 lod-meta 当单级 SOG meta 解析 → 必报「meta.json 缺 means」，
          //    后备 Spark PCSOGS 又被 2.2.0 wasm 白名单拒绝 ⇒ 场景编辑器里 LOD 商品必然加载失败
          //    （实测：狮子 c31f2335 / 老虎 38aaca57 两实例全挂，同为 supersplat/ LOD 包）。
          // ★ 两种形态统一先走自解码管线（loadSogsFullSplat，含骨架先行），
          //   失败回退 Spark 原生路径（PCSOGSZIP 魔数识别 / PCSOGS 显式 fileType）
          if (/lod-meta\.json(\?|$)/i.test(url)) {
            return await this.loadLodTiles(url, onProgress, options?.onSkeleton, options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.onMeansBBox, options?.previewOnly);
          }
          if (this.isSogBundle(url)) {
            return await this.loadSog(url, onProgress, options?.onSkeleton, options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.onMeansBBox, options?.previewOnly);
          }
          console.log('🌊 检测到 SOG 流式目录 (meta.json)，使用 SogsSplat 自解码加载');
          // ★★ 与 .sog ZIP 路径**对齐**（2026-09-27 修「假立体小盒子」在流式路径复现）：
          //   此前流式分支只透传 7 个参数，把 getViewport / onMeansBBox 丢在半路 ⇒
          //     ① 无起点取景（ZIP 路径靠 onMeansBBox 在解包后立刻把相机放到 meta 包围盒）
          //     ② 无闭环定标（getViewport 缺失 → 密度上限永不定标）
          //   两者叠加 = 骨架第一帧就在**错误机位/错误密度**上，用户看到的就是
          //   「稀疏的立体框架/小盒子，且固定不动」。ZIP 路径早就修过，流式路径漏了。
          return await this.loadStream(url, onProgress, options?.onSkeleton, options?.onStage, options?.outlineFirst, options?.signal, options?.onWatermark, options?.getViewport, options?.onMeansBBox, options?.previewOnly);
        case 'glb':
        case 'gltf':
          // GLB加载失败时自动回退到ZIP/OBJ检测
          return await this.loadGLBWithFallback(url, onProgress);
        case 'ply': {
          // ★ PLY 两态：高斯 PLY（3DGS 捕获）优先走渐进骨架（SplatMesh 解码），
          //   失败降级普通点云 THREE.Points（loadPLY）——与 SPLAT_FAMILY 注释
          //   「优先 SplatMesh、失败降级 THREE.Points」一致。
          //   （此前直接 loadPLY 导致用户 9 轮打磨的「稀疏→写实」对 PLY 在主 viewer 失效；
          //    demo 早已把 PLY 当高斯走 loadGaussianProgressive，主链路与 demo 不一致）
          try {
            const r = await loadGaussianProgressive(url, {
              onProgress: (p) => onProgress?.({ progress: Math.min(90, Math.max(5, p)), stage: 'loading' }),
              onSkeleton: options?.onSkeleton,
              onStage: options?.onStage,
              outlineFirst: options?.outlineFirst,
              signal: options?.signal,
              // ★ 第四层色彩高斯填充水位（2026-09-26 四层管线对齐）
              onWatermark: options?.onWatermark,
              // ★ P0-2（2026-09-29 审计）：此前漏传 getViewport ⇒ 生产 PLY 的 skelCov
              //   门控、drawCap 密度上限、fillCov 闭环全部退化成「无视口→不做覆盖率
              //   实测」（日志自证）；SOG 分支早已透传，PLY 漏了。补齐。
              getViewport: options?.getViewport,
              previewOnly: options?.previewOnly,
            });
            onProgress?.({ progress: 100, stage: 'rendering' });
            console.log('✅ PLY 高斯渐进加载完成（骨架已无缝衔接退场）');
            return markKind({ model: r.model as unknown as SplatMesh, format: 'ply' }, 'gaussian');
          } catch (e) {
            // ★ abort 不回退（「切换即消掉」）：切换模型的中止直接向上抛
            if (options?.signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
            console.warn('⚠️ PLY 高斯解码失败，降级普通点云 THREE.Points:', e);
            // ★ 降级用的 PLYLoader 拿不到 AbortSignal、无法中断下载；
            //   至少在拿到结果那一刻若已中止就立刻丢弃——否则整份点云白占显存，
            //   且会被上层「迟到结果兜底」多轮 dispose。抛出的错误给调用方按 abort 静默处理。
            const r = await this.loadPLY(url, onProgress);
            if (options?.signal?.aborted) {
              (r.model as unknown as { dispose?: () => void })?.dispose?.();
              throw new Error('加载已中止（切换模型）');
            }
            return markKind(r, 'mesh');
          }
        }
        case 'stl':
          return await this.loadSTL(url, onProgress);
        case 'obj':
          return await this.loadOBJ(url, onProgress);
        case 'fbx':
          return await this.loadFBX(url, onProgress);
        default:
          throw new Error(getT().viewer.formatUnsupported.replace('{{format}}', detectedFormat));
      }
    } catch (error) {
      console.error(`❌ 模型加载失败: ${url}`, error);
      throw error;
    }
  }

  /**
   * 从 URL 提取小写扩展名
   *
   * ★ 必须剥离 query/hash：`/a.sog?t=1712`、`/a.glb#x` 这类带签名的地址
   *   用 `url.split('.').pop()` 会得到 `sog?t=1712`，导致格式判定漂移。
   *   （Spark 内部 getFileExtension 也是同样手法，保持一致。）
   */
  static extOf(url: string): string {
    const clean = url.split(/[?#]/, 1)[0];
    const file = clean.slice(Math.max(clean.lastIndexOf('/'), clean.lastIndexOf('\\')) + 1);
    const dot = file.lastIndexOf('.');
    return dot > 0 ? file.slice(dot + 1).toLowerCase() : '';
  }

  /** 是否为「未解包的 .sog 单文件」（区别于指向 meta.json 的已解包目录） */
  private static isSogBundle(url: string): boolean {
    return this.extOf(url) === 'sog';
  }

  /**
   * 检测模型格式
   * 
   * @param url 模型URL
   * @returns 模型格式
   */
  private static detectFormat(url: string): ModelFormat {
    const ext = this.extOf(url);

    switch (ext) {
      case 'spz':
      case 'splat':
      case 'sog':
      case 'rad':
      case 'ksplat':
      case 'glb':
      case 'gltf':
      case 'ply':
      case 'stl':
      case 'obj':
      case 'fbx':
        return ext;
      case 'json':
        // meta.json = 已解包的流式 PCSOGS 目录入口
        return 'sog';
      default:
        console.warn(`⚠️ 无法检测格式，默认使用spz: ${url}`);
        return 'spz';
    }
  }

  /**
   * 格式 → Spark fileType 映射（**唯一真源**）
   * 新增高斯格式时只改这里，禁止在其他地方再散落 if-else 判断。
   */
  private static readonly SPLAT_FILE_TYPES: Partial<Record<ModelFormat, SplatFileType>> = {
    spz: SplatFileType.SPZ,
    splat: SplatFileType.SPLAT,
    sog: SplatFileType.PCSOGSZIP,
    rad: SplatFileType.RAD,
    ksplat: SplatFileType.KSPLAT,
  };

  /**
   * 加载高斯二进制单文件（spz / splat / sog / rad / ksplat）
   *
   * 两级策略：
   *   ① URL 直连 —— 由 Spark 内部流式 fetch + 解析（内存占用最低，首选）
   *   ② fileBytes —— 下载完整字节再交给 Spark（绕过 worker 的 URL 类型检测限制）
   *
   * @param format 必须显式传入：Spark 无法从 Worker 侧可靠推断二进制格式
   */
  private static async loadSplatBinary(
    url: string,
    onProgress: ((progress: LoadProgress) => void) | undefined,
    format: ModelFormat,
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });

    const fileType = this.SPLAT_FILE_TYPES[format] ?? SplatFileType.SPZ;

    // ① URL 直连
    try {
      onProgress?.({ progress: 10, stage: 'loading' });
      return await this.makeSplatMesh(url, onProgress, fileType, format);
    } catch (urlError) {
      console.warn(`⚠️ ${format} URL 加载失败，回退字节加载:`, urlError);
    }

    // ② 下载字节后加载
    onProgress?.({ progress: 10, stage: 'loading' });
    return this.loadSplatByBytes(url, onProgress, fileType, format);
  }

  /**
   * ★ 渐进骨架加载（2026-09-24）：流式下载 + 点云骨架先行 + SplatMesh 接管交叉淡化。
   * .splat（交错布局）/ .spz（gzip 流式解压块状布局）均走此路径；
   * 任何失败回退 loadSplatBinary（两级策略），行为完全兼容。
   */
  private static async loadSplatProgressive(
    url: string,
    onProgress: ((progress: LoadProgress) => void) | undefined,
    onSkeleton?: (skeleton: SkeletonLike | null) => void,
    format: 'splat' | 'spz' = 'splat',
    onStage?: (msg: string) => void,
    outlineFirst?: boolean,
    signal?: AbortSignal,
    onWatermark?: (n: number) => void,
    getViewport?: () => { camera: THREE.Camera; width: number; height: number } | null,
    /** ★ iframe 四层预览：透传内核 previewOnly（不建最终 SplatMesh） */
    previewOnly?: boolean,
  ): Promise<LoadResult> {
    try {
      onProgress?.({ progress: 0, stage: 'initializing' });
      console.log(`⚡ [ModelLoader] .${format} 渐进骨架加载（边下边上屏）:`, url);
      const result = await loadGaussianProgressive(url, {
        onProgress: (p) => onProgress?.({ progress: Math.min(90, Math.max(5, p)), stage: 'loading' }),
        onSkeleton,
        // ★ 渐进两档 + 阶段日志 + 中止信号全透传（2026-09-25 修复：主链路 splat/spz
        //   此前没按「轮廓骨架/逐渐写实」两档渐进，abort 时还会错误地回退两级策略）
        onStage,
        outlineFirst,
        fileType: format === 'splat' ? SplatFileType.SPLAT : SplatFileType.SPZ,
        signal,
        // ★ 第四层色彩高斯填充水位（2026-09-26 四层管线对齐）：HUD 计数真源
        onWatermark,
        // ★ P0-2（2026-09-29 审计）：补 getViewport 透传——此前生产 .splat/.spz 的
        //   覆盖率门控 / drawCap 密度上限全部退化（SOG 分支早已透传，此处漏了）。
        getViewport,
        previewOnly,
      });
      onProgress?.({ progress: 100, stage: 'rendering' });
      console.log(`✅ .${format} 渐进加载完成（骨架已无缝衔接退场）`);
      return markKind({ model: result.model as unknown as SplatMesh, format }, 'gaussian');
    } catch (e) {
      // ★ abort 不回退（「切换即消掉」）：切换模型的中止直接向上抛，后备路径只会白费带宽/显存
      if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
        throw e;
      }
      // ★ previewOnly（iframe 四层预览）：内核失败直接抛——预览只需骨架管线，
      //   回退两级策略会整包下载构建 SplatMesh（预览无意义，纯浪费）
      if (previewOnly) throw e;
      console.warn(`⚠️ .${format} 渐进加载失败，回退两级策略:`, e);
      return await this.loadSplatBinary(url, onProgress, format);
    }
  }

  /**
   * 加载 `.sog` 单文件（SuperSplat SOG 包 = ZIP：meta.json + webp 纹理）
   *
   * ★ 2026-09-24：首选自解码管线（loadSogsFullSplat 内部 fflate 解包 + 全属性解码，
   *   带真实颜色骨架先行）；失败回退 Spark 原生 PCSOGSZIP（魔数自动识别，2.2.0 可用）。
   */
  private static async loadSog(
    url: string,
    onProgress?: (progress: LoadProgress) => void,
    onSkeleton?: (skeleton: SkeletonLike | null) => void,
    onStage?: (msg: string) => void,
    outlineFirst?: boolean,
    signal?: AbortSignal,
    onWatermark?: (n: number) => void,
    /** ★★ 视口提供者（2026-09-27）：透传给 SOG 加载器做真实覆盖率门控（统一标准） */
    getViewport?: () => { camera: unknown; width: number; height: number } | null,
    /** ★★ ZIP 包内 meta 起点取景回调（2026-09-27）：透传，薄膜第一帧即正确机位 */
    onMeansBBox?: (mins: number[], maxs: number[]) => void,
    /** ★ iframe 四层预览：透传内核 previewOnly（不建最终 SplatMesh、失败不回退） */
    previewOnly?: boolean,
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
    let localSkeleton: SkeletonLike | null = null;
    let firstError = '';
    try {
      console.log('📦 检测到 SOG 单文件（ZIP 包），使用 SogsSplat 自解码加载:', url);
      const model = await loadSogsFullSplat(url, {
        onProgress: (p) => onProgress?.({ progress: Math.min(90, Math.max(5, p)), stage: 'loading' }),
        onSkeleton: (sk) => {
          localSkeleton = sk;
          onSkeleton?.(sk);
        },
        onStage,
        outlineFirst,
        signal,
        onWatermark,
        // ★ 统一轮廓标准：视口透传（真实投影覆盖率门控；不传则该格式不做实测）
        ...(getViewport ? { getViewport: getViewport as unknown as () => { camera: THREE.Camera; width: number; height: number } | null } : {}),
        // ★★ ZIP 起点取景回调透传（2026-09-27「假立体小盒子」修复）
        ...(onMeansBBox ? { onMeansBBox } : {}),
        previewOnly,
      });
      onProgress?.({ progress: 100, stage: 'rendering' });
      return markKind({ model: model as unknown as SplatMesh, format: 'sog' }, 'gaussian');
    } catch (e) {
      // ★ abort 不回退（2026-09-24「切换即消掉」）：切换模型的中止直接向上抛，
      //   后备路径只会白费带宽/显存——清骨架后 rethrow
      if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
        (localSkeleton as SkeletonLike | null)?.disposeNow();
        localSkeleton = null;
        onSkeleton?.(null);
        throw e;
      }
      // ★ previewOnly（iframe 四层预览）：自解码失败直接抛——预览只需骨架管线，
      //   回退原生路径会构建最终 SplatMesh（纯浪费）
      if (previewOnly) throw e;
      console.warn('⚠️ SOG 自解码失败，回退 Spark PCSOGSZIP 原生路径:', e);
      firstError = e instanceof Error ? e.message : String(e);
      // ★ 显式断言打破 narrow：localSkeleton 在 onSkeleton 闭包内赋值，TS 控制流
      //   无法跟踪闭包执行，catch 里会把类型 narrow 成 null/never（TS2339）
      (localSkeleton as SkeletonLike | null)?.disposeNow();   // 骨架若已挂出，不能残留叠屏
      localSkeleton = null;
      onSkeleton?.(null);
    }
    try {
      const r = await this.loadSplatBinary(url, onProgress, 'sog');
      // 原生路径成功但骨架已挂出过？自解码失败时骨架已清理，这里无需处理
      return r;
    } catch (err) {
      throw new Error(`SOG自解码失败(${firstError || '未知'})；后备PCSOGSZIP：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /**
   * ★ 加载 LOD 八叉树包（lod-meta.json）—— 场景编辑器商品实例的 LOD 支持（2026-10-16）
   *
   * 背景：底模走 viewer26 引擎（GSplatOctreeParser，vendor-engine 内）LOD 一直正常；
   * 但**商品实例**走本 ModelLoader，旧路径把 lod-meta.json 当单级 SOG meta 交给
   * loadSogsFullSplat 解析 → LOD 树清单没有 means 段 → 必报「meta.json 缺 means」，
   * 后备 Spark PCSOGS 又被 2.2.0 wasm 白名单拒绝（"Invalid file type: pcsogs"）
   * ⇒ LOD 商品在编辑器里 100% 加载失败（狮子/老虎实测）。
   *
   * 方案（零侵入既有管线）：lod-meta 的**每个瓦片 meta.json 结构与单级 SOG meta 完全一致**
   * （asset/count/means/quats/scales/sh0/shN）——按「节点_lod」命名取**每个节点的最细层**
   * （lod0）瓦片，逐瓦片复用 loadSogsFullSplat 解码，结果合并进一个 THREE.Group 返回。
   * 已实证（狮子/老虎/悟空三包）：每节点 lod0 的 count 合计 === meta.counts[0]（最细层全量），
   * 即终态点数与 viewer26 引擎最细层完全一致（终态全量原画质红线 ✓）。
   *
   * 取舍：
   * · 放弃跨瓦片渐进（各瓦片内部仍有轮廓先行）；骨架只随最后一个瓦片走一次，避免多次重建闪烁。
   * · 单瓦片失败不整体失败（尽力而为 + console.warn），全部失败才抛——与引擎按 filenames
   *   逐瓦片拉取的容错语义一致。
   * · Group 上补 dispose()（遍历子 SplatMesh）：useSceneInstances 对 splat 族只调
   *   obj.dispose?.()，不补会泄漏瓦片显存。
   *
   * @param url lod-meta.json 的 URL
   */
  private static async loadLodTiles(
    url: string,
    onProgress?: (progress: LoadProgress) => void,
    onSkeleton?: (skeleton: SkeletonLike | null) => void,
    onStage?: (msg: string) => void,
    outlineFirst?: boolean,
    signal?: AbortSignal,
    onWatermark?: (n: number) => void,
    getViewport?: () => { camera: unknown; width: number; height: number } | null,
    onMeansBBox?: (mins: number[], maxs: number[]) => void,
    previewOnly?: boolean,
  ): Promise<LoadResult> {
    // ★ 并发语义下骨架（onSkeleton/outlineFirst 的剪影先行通道）无法归属单一瓦片，
    //   全部不透传（各瓦片内部渐现动画保留）；参数保留以维持与 loadStream 相同的调用约定。
    void onSkeleton; void outlineFirst;
    onProgress?.({ progress: 0, stage: 'initializing' });
    onStage?.(`检测到 LOD 八叉树包 (lod-meta.json)，按最细层瓦片自解码: ${url}`);
    const baseUrl = url.substring(0, url.lastIndexOf('/') + 1);
    const resp = await fetch(url, signal ? { signal } : undefined);
    if (!resp.ok) throw new Error(`lod-meta.json 下载失败: HTTP ${resp.status}`);
    const meta = await resp.json();
    const all: string[] = Array.isArray(meta?.filenames) ? meta.filenames : [];
    const tiles = all.filter((f) => /meta\.json$/i.test(f));
    if (!tiles.length) throw new Error('lod-meta.json 缺少瓦片清单 (filenames)');

    // ★ 按第一段(lod)分组 → 取最细层（lod0）。已实证各节点 lod0 count 合计 === counts[0]。
    const byLod = new Map<number, string[]>();
    for (const t of tiles) {
      const lod = parseInt(t.split('/')[0].split('_')[0], 10) || 0;
      (byLod.get(lod) ?? byLod.set(lod, []).get(lod)!).push(t);
    }
    const finestLod = Math.min(...byLod.keys());
    const finest = (byLod.get(finestLod) ?? []).sort();
    console.log(`🧩 [ModelLoader] LOD 最细层 lod=${finestLod}，${finest.length} 瓦片:`, finest);

    const group = new THREE.Group();
    group.name = 'LodTilesGroup';
    // ★★★ 2026-10-16「老虎切一半」修复（用户实测）：v1 的「单瓦片失败尽力而为跳过」
    //   是**设计错误**——瓦片是空间划分，缺一块 = 模型缺一块（用户看到锐利切面的半只老虎，
    //   还以为模型本来如此）。改为：失败瓦片重试 1 次 → 仍失败则**整体失败**（清理已建
    //   mesh + 抛错给 UI 错误横幅），宁可报错也不静默出残缺模型。
    // ★ 同时瓦片解码并发 2（每瓦片独立渐进管线互不依赖；串行 245 万点×4 太慢，
    //   拉长「用户等不完以为加载完」的窗口）。
    // ★ 骨架（onSkeleton 剪影先行通道）在并发语义下无法归属单一瓦片 → 全部不透传；
    //   各瓦片内部的「渐现」（稀→密）动画保留，观感不受影响。
    const built: THREE.Object3D[] = [];
    let done = 0;
    const loadTile = async (tile: string): Promise<void> => {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const tileUrl = `${baseUrl}${tile}`;
      let mesh: SplatMeshLike | null = null;
      let lastErr: unknown;
      for (let attempt = 0; attempt < 2; attempt++) {  // 首次 + 失败重试 1 次
        try {
          mesh = await loadSogsFullSplat(tileUrl, {
            onProgress: (p) => {
              const settled = done; // 已完成瓦片数（并发下近似进度）
              onProgress?.({ progress: Math.min(95, ((settled + p / 100) / finest.length) * 90 + 5), stage: 'loading' });
            },
            onStage,
            outlineFirst: false,
            signal,
            onWatermark,
            ...(getViewport ? { getViewport: getViewport as unknown as () => { camera: THREE.Camera; width: number; height: number } | null } : {}),
            // ★ 起点取景只随首个成功瓦片回调一次（各瓦片 means 域为局部，多次回调会反复飞行）
            ...(tile === finest[0] && onMeansBBox ? { onMeansBBox } : {}),
            previewOnly,
          });
          lastErr = undefined;
          break;
        } catch (e) {
          lastErr = e;
          if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) throw e;
          if (previewOnly) throw e;
          if (attempt === 0) console.warn(`⚠️ [ModelLoader] LOD 瓦片 ${tile} 自解码失败，重试 1 次:`, e);
        }
      }
      if (lastErr || !mesh) {
        // ★ 失败语义收紧：清掉已建 mesh 后整体抛错——禁止静默缺块（残缺模型比报错更糟）
        for (const m of built) {
          try { (m as unknown as { dispose?: () => void }).dispose?.(); } catch { /* ignore */ }
        }
        built.length = 0;
        throw new Error(`LOD 瓦片 ${tile} 自解码失败（重试后仍失败）: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
      }
      const obj = mesh as unknown as THREE.Object3D;
      // ★ 防错误视锥剔除：高斯 SplatMesh 的 boundingSphere 可能退化（memory 红线：高斯族
      //   包围盒退化），three 默认 frustumCulled=true 会在某些角度把整块瓦片错误剔除
      //   （表现=切面整齐的半只模型）。Spark 自身按 splat 真实位置排序渲染，关掉 three
      //   层剔除无副作用。
      obj.frustumCulled = false;
      group.add(obj);
      built.push(obj);
      done++;
    };
    // 受控并发 2
    let cursor = 0;
    const worker = async (): Promise<void> => {
      while (cursor < finest.length) {
        const idx = cursor++;
        await loadTile(finest[idx]);
      }
    };
    await Promise.all(Array.from({ length: Math.min(2, finest.length) }, worker));
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (!group.children.length) {
      throw new Error(`LOD 全部 ${finest.length} 个瓦片自解码失败（${url}）`);
    }
    // ★ 释放通道：useSceneInstances 对 splat 族只调 obj.dispose?.() —— Group 补一个
    //   遍历子 SplatMesh 的 dispose，换实例/删除实例时瓦片显存才有人回收。
    (group as unknown as { dispose: () => void }).dispose = () => {
      for (const c of group.children) {
        try { (c as unknown as { dispose?: () => void }).dispose?.(); } catch { /* ignore */ }
      }
    };
    onProgress?.({ progress: 100, stage: 'rendering' });
    return markKind({ model: group as unknown as SplatMesh, format: 'sog' }, 'gaussian');
  }

  /**
   * 加载流式 GSplat 格式（meta.json + .webp PCSOGS 流式纹理）
   *
   * ★ 2026-09-24 重写为 **SOGS 全量自解码**（loadSogsFullSplat）：
   *   spark 2.1.0 时代靠显式 `fileType: PCSOGS` 通过（当时 wasm 白名单接受）；
   *   升级 2.2.0 后 wasm 白名单**拒绝 "pcsogs"**（"Invalid file type: pcsogs"），
   *   且 worker 侧没有任何 unpacked SOGS 多文件拉取逻辑——meta.json 目录在 2.2.0
   *   上已无法经 Spark 加载。自解码公式与 GPU 着色器逐一对照并在真实 179.5 万点
   *   文件上验证，不经过 spark wasm 解码器 → 版本免疫；天然带真实颜色骨架先行。
   *   旧 PCSOGS 显式路径保留为后备（万一回落 2.1.0 环境）。
   */
  private static async loadStream(
    url: string,
    onProgress?: (progress: LoadProgress) => void,
    onSkeleton?: (skeleton: SkeletonLike | null) => void,
    onStage?: (msg: string) => void,
    outlineFirst?: boolean,
    signal?: AbortSignal,
    onWatermark?: (n: number) => void,
    /** ★★ 视口提供者（2026-09-27 与 loadSog 对齐）：真实覆盖率门控 / 密度上限定标 */
    getViewport?: () => { camera: unknown; width: number; height: number } | null,
    /** ★★ meta 起点取景回调（2026-09-27 与 loadSog 对齐）：薄膜第一帧即正确机位 */
    onMeansBBox?: (mins: number[], maxs: number[]) => void,
    /** ★ iframe 四层预览：透传内核 previewOnly（不建最终 SplatMesh、失败不回退） */
    previewOnly?: boolean,
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
    /** 本方法内已挂出的骨架（两条路径共用的退场/清理责任方） */
    let localSkeleton: SkeletonLike | null = null;
    /** ★ 首错保留：页面日志必须看到自解码的真实失败原因（后备路径的错会掩盖它） */
    let firstError = '';
    const handleSkeleton = (sk: SkeletonLike | null) => {
      localSkeleton = sk;
      onSkeleton?.(sk);
    };
    try {
      const model = await loadSogsFullSplat(url, {
        // ★ 2026-10-01 修「老卡在 90% 不动」：此处此前硬钳 `Math.min(90, …)`——而
        //   loadSogsFullSplat 的自解码映射是 下载0→88 / 填充92→98 / 本体构建100，
        //   钳制后整个填充期（最大模型 173 万点 ≈ 30-60s+，主流耗时最长的阶段）
        //   永远显示 90% ⇒ 用户无法区分"在干活"与"死循环"，观感=卡死。
        //   内核映射本就单调且终值 100 恰在 SplatMesh 构建完成时上报，直接透传。
        onProgress: (p) => onProgress?.({ progress: Math.min(100, Math.max(5, p)), stage: 'loading' }),
        onSkeleton: handleSkeleton,
        onStage,
        outlineFirst,
        signal,
        onWatermark,
        // ★ 与 .sog ZIP 分支同款透传（2026-09-27）：缺这两项 ⇒ 无起点取景 + 无闭环定标
        ...(getViewport ? { getViewport: getViewport as unknown as () => { camera: THREE.Camera; width: number; height: number } | null } : {}),
        ...(onMeansBBox ? { onMeansBBox } : {}),
        previewOnly,
      });
      onProgress?.({ progress: 100, stage: 'rendering' });
      console.log('🌊 SOGS 目录自解码加载成功（含骨架先行）');
      return markKind({ model: model as unknown as SplatMesh, format: 'sog' }, 'gaussian');
    } catch (e) {
      // ★ abort 不回退（2026-09-24「切换即消掉」）：切换模型的中止直接向上抛
      if (signal?.aborted || (e instanceof Error && e.name === 'AbortError')) {
        (localSkeleton as SkeletonLike | null)?.disposeNow();
        localSkeleton = null;
        onSkeleton?.(null);
        throw e;
      }
      // ★ previewOnly（iframe 四层预览）：自解码失败直接抛——预览只需骨架管线，
      //   回退显式路径会构建最终 SplatMesh（纯浪费）
      if (previewOnly) throw e;
      console.warn('⚠️ SOGS 自解码失败，回退 Spark PCSOGS 显式路径:', e);
      firstError = e instanceof Error ? e.message : String(e);
    }
    return new Promise((resolve, reject) => {
      try {
        const splat = new SplatMesh({
          url,
          // ★ 显式声明 PCSOGS 绕过扩展名检测盲区；url 保留供相对纹理解析
          fileType: SplatFileType.PCSOGS,
          lod: "quality",
          onProgress: (event) => {
            if (event.lengthComputable) {
              const progress = 10 + Math.round((event.loaded / event.total) * 80);
              onProgress?.({ progress, stage: 'loading' });
            }
          }
        });
        splat.initialized.then(() => {
          onProgress?.({ progress: 100, stage: 'rendering' });
          console.log('🌊 流式GSplat模型加载成功');
          // ★ 本体就绪 → 骨架无缝衔接退场（与渐进管线同一观感）
          if (localSkeleton && !localSkeleton.isDisposed) {
            localSkeleton.fadeOutAndDispose(splat);
            localSkeleton = null;
            onSkeleton?.(null);
          }
          resolve(markKind({ model: splat, format: 'sog' }, 'gaussian'));
        }).catch((err) => {
          // 后备路径也失败：清掉已挂出的骨架，避免点云永远叠屏
          localSkeleton?.disposeNow();
          localSkeleton = null;
          onSkeleton?.(null);
          reject(new Error(`SOG自解码失败(${firstError || '未知'})；后备PCSOGS：${err instanceof Error ? err.message : String(err)}`));
        });
      } catch (error) {
        localSkeleton?.disposeNow();
        localSkeleton = null;
        onSkeleton?.(null);
        reject(new Error(`SOG自解码失败(${firstError || '未知'})；后备PCSOGS：${error instanceof Error ? error.message : String(error)}`));
      }
    });
  }

  /**
   * 方案①：通过 URL 直接加载 SplatMesh（含显式 fileType）
   */
  private static makeSplatMesh(
    url: string,
    onProgress: ((progress: LoadProgress) => void) | undefined,
    fileType: SplatFileType,
    format: ModelFormat,
  ): Promise<LoadResult> {
    return new Promise((resolve, reject) => {
      try {
        const splat = new SplatMesh({
          url,
          fileType,
          onProgress: (event) => {
            if (event.lengthComputable) {
              const progress = 10 + Math.round((event.loaded / event.total) * 80);
              onProgress?.({ progress, stage: 'loading' });
            }
          }
        });

        splat.initialized.then(() => {
          onProgress?.({ progress: 100, stage: 'rendering' });
          console.log(`✅ ${format} 模型加载成功（URL 直连 / fileType=${fileType}）`);
          resolve(markKind({ model: splat, format }, 'gaussian'));
        }).catch(reject);
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * 方案②：下载原始字节后通过 fileBytes 加载
   * 先下载完整文件，再以 ArrayBuffer 形式传给 SplatMesh，
   * 避免 worker 内部 fetch + 类型检测失败的问题
   */
  private static async loadSplatByBytes(
    url: string,
    onProgress: ((progress: LoadProgress) => void) | undefined,
    fileType: SplatFileType,
    format: ModelFormat,
  ): Promise<LoadResult> {
    onProgress?.({ progress: 20, stage: 'loading' });

    console.log(`📥 下载 ${format} 文件原始字节...`);
    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(getT().viewer.downloadFailedHttp.replace('{{status}}', String(response.status)).replace('{{statusText}}', response.statusText));
    }

    const contentLength = response.headers.get('content-length');
    const total = contentLength ? parseInt(contentLength) : 0;

    // 流式下载，支持进度
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let received = 0;

    if (reader) {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        received += value.length;
        if (total > 0) {
          onProgress?.({ progress: 20 + Math.round((received / total) * 60), stage: 'loading' });
        }
      }
    } else {
      // 降级：直接获取全部
      const arrayBuffer = await response.arrayBuffer();
      chunks.push(new Uint8Array(arrayBuffer));
      received = arrayBuffer.byteLength;
    }

    // 合并所有 chunk
    const allBytes = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      allBytes.set(chunk, offset);
      offset += chunk.length;
    }

    onProgress?.({ progress: 85, stage: 'processing' });
    console.log(`✅ ${format} 文件下载完成，大小:`, received, 'bytes');

    // ★ 使用 fileBytes + 显式 fileType 创建 SplatMesh（Worker 无法从原始字节可靠推断格式）
    return new Promise((resolve, reject) => {
      try {
        const splat = new SplatMesh({ fileBytes: allBytes.buffer, fileType });

        splat.initialized.then(() => {
          onProgress?.({ progress: 100, stage: 'rendering' });
          console.log(`✅ ${format} 模型加载成功（字节 / fileType=${fileType}）`);
          resolve(markKind({ model: splat, format }, 'gaussian'));
        }).catch((err) => {
          console.error(`❌ ${format} 字节加载失败:`, err);
          reject(err);
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  /**
   * 加载GLB/GLTF格式
   * 
   * @param url GLB/GLTF文件URL
   * @param onProgress 进度回调
   * @returns Promise<LoadResult>
   */
  private static async loadGLB(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
    
    return new Promise((resolve, reject) => {
      const loader = new GLTFLoader();
      
      loader.load(
        url,
        (gltf) => {
          onProgress?.({ progress: 100, stage: 'rendering' });
          
          const model = gltf.scene;
          const format = url.toLowerCase().endsWith('gltf') ? 'gltf' : 'glb';
          
          console.log(`✅ ${format.toUpperCase()}模型加载成功`);
          
          resolve(markKind({
            model,
            format: format as ModelFormat
          }, 'mesh'));
        },
        (xhr) => {
          // 加载进度
          if (xhr.total > 0) {
            const progress = (xhr.loaded / xhr.total) * 100;
            onProgress?.({ progress, stage: 'loading' });
          }
        },
        (error) => {
          console.error('❌ GLB/GLTF加载失败:', error);
          reject(error);
        }
      );
    });
  }

  /**
   * 加载PLY格式
   * 
   * @param url PLY文件URL
   * @param onProgress 进度回调
   * @returns Promise<LoadResult>
   */
  private static async loadPLY(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
    
    return new Promise((resolve, reject) => {
      const loader = new PLYLoader();
      
      loader.load(
        url,
        (geometry) => {
          onProgress?.({ progress: 80, stage: 'processing' });
          
          // 创建材质
          const material = new THREE.PointsMaterial({
            size: 0.01,
            vertexColors: true
          });
          
          // 创建点云对象
          const points = new THREE.Points(geometry, material);
          
          onProgress?.({ progress: 100, stage: 'rendering' });
          
          console.log(`✅ PLY模型加载成功`);
          
          resolve(markKind({
            model: points,
            format: 'ply'
          }, 'mesh'));
        },
        (xhr) => {
          // 加载进度
          if (xhr.total > 0) {
            const progress = (xhr.loaded / xhr.total) * 100;
            onProgress?.({ progress, stage: 'loading' });
          }
        },
        (error) => {
          console.error('❌ PLY加载失败:', error);
          reject(error);
        }
      );
    });
  }

  /**
   * 加载STL格式
   * 
   * @param url STL文件URL
   * @param onProgress 进度回调
   * @returns Promise<LoadResult>
   */
  private static async loadSTL(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
    
    return new Promise((resolve, reject) => {
      const loader = new STLLoader();
      
      loader.load(
        url,
        (geometry) => {
          onProgress?.({ progress: 80, stage: 'processing' });
          
          // 计算边界盒用于居中
          geometry.computeBoundingBox();
          
          // 创建材质 - STL通常不含颜色信息，使用默认材质
          const material = new THREE.MeshStandardMaterial({
            color: 0x8a9df0,
            roughness: 0.6,
            metalness: 0.2,
            side: THREE.DoubleSide,
          });
          
          // 创建网格对象
          const mesh = new THREE.Mesh(geometry, material);
          
          // 自动居中
          if (geometry.boundingBox) {
            const center = new THREE.Vector3();
            geometry.boundingBox.getCenter(center);
            mesh.position.sub(center);
          }
          
          onProgress?.({ progress: 100, stage: 'rendering' });
          
          console.log(`✅ STL模型加载成功`);
          
          resolve(markKind({
            model: mesh,
            format: 'stl'
          }, 'mesh'));
        },
        (xhr) => {
          if (xhr.total > 0) {
            const progress = (xhr.loaded / xhr.total) * 100;
            onProgress?.({ progress, stage: 'loading' });
          }
        },
        (error) => {
          console.error('❌ STL加载失败:', error);
          reject(error);
        }
      );
    });
  }

  /**
   * 加载OBJ格式
   *
   * @param url OBJ文件URL
   * @param onProgress 进度回调
   * @returns Promise<LoadResult>
   */
  private static async loadOBJ(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });

    return new Promise((resolve, reject) => {
      const loader = new OBJLoader();
      const baseUrl = url.substring(0, url.lastIndexOf('/') + 1);
      if (baseUrl) loader.setResourcePath(baseUrl);

      onProgress?.({ progress: 20, stage: 'loading' });

      loader.load(
        url,
        (object) => {
          onProgress?.({ progress: 100, stage: 'rendering' });
          console.log('✅ OBJ模型加载成功');
          resolve(markKind({ model: object, format: 'obj' }, 'mesh'));
        },
        (xhr) => {
          if (xhr.total > 0) {
            const pct = (xhr.loaded / xhr.total) * 100;
            onProgress?.({ progress: pct, stage: 'loading' });
          }
        },
        (error) => {
          console.error('❌ OBJ加载失败:', error);
          reject(error);
        }
      );
    });
  }

  /**
   * 加载 FBX（2026-12-01 起支持；此前直接抛 fbxUnsupported）
   * 动态 import：仅在真正打开 FBX 时加载 loader，不影响主包体积。
   */
  private static async loadFBX(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
    const { FBXLoader } = await import('three/examples/jsm/loaders/FBXLoader.js');

    return new Promise((resolve, reject) => {
      const loader = new FBXLoader();
      const baseUrl = url.substring(0, url.lastIndexOf('/') + 1);
      if (baseUrl) loader.setResourcePath(baseUrl);
      onProgress?.({ progress: 20, stage: 'loading' });
      loader.load(
        url,
        (object) => {
          onProgress?.({ progress: 100, stage: 'rendering' });
          console.log('✅ FBX模型加载成功');
          resolve(markKind({ model: object, format: 'fbx' }, 'mesh'));
        },
        (xhr) => {
          if (xhr.total > 0) {
            onProgress?.({ progress: (xhr.loaded / xhr.total) * 100, stage: 'loading' });
          }
        },
        (error) => {
          console.error('❌ FBX加载失败:', error);
          reject(error);
        }
      );
    });
  }

  /**
   * 加载GLB并自动回退到ZIP/OBJ检测
   *
   * 流程：
   * 1. 先尝试标准GLTFLoader加载
   * 2. 失败后检测是否为ZIP文件（PK\x03\x04magic）
   * 3. 如果是ZIP，解析并提取OBJ文件
   * 4. 支持MTL材质和纹理贴图
   *
   * @param url GLB/GLTF文件URL
   * @param onProgress 进度回调
   * @returns Promise<LoadResult>
   */
  private static async loadGLBWithFallback(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });

    // ① 先尝试标准GLB加载
    try {
      return await this.loadGLB(url, onProgress);
    } catch (glbError) {
      console.warn('⚠️ GLB加载失败，尝试ZIP/OBJ回退:', glbError);
    }

    // ② GLB失败，下载文件检测是否为ZIP
    onProgress?.({ progress: 5, stage: 'loading' });
    const response = await fetch(url);
    const buffer = await response.arrayBuffer();

    // 检查ZIP魔数: PK\x03\x04 (LE uint32 = 0x04034b50)
    const magic = new DataView(buffer.slice(0, 4)).getUint32(0, true);
    if (magic !== 0x04034b50) {
      throw new Error(getT().viewer.glbLoadFailed.replace('{{magic}}', magic.toString(16)));
    }

    onProgress?.({ progress: 10, stage: 'processing' });

    // ③ 解析ZIP并加载OBJ
    return await this.loadOBJFromZip(buffer, onProgress);
  }

  /**
   * 从ZIP数据中加载OBJ模型（支持MTL材质 + 纹理贴图）
   *
   * @param buffer ZIP文件的ArrayBuffer
   * @param onProgress 进度回调
   * @returns Promise<LoadResult>
   */
  private static async loadOBJFromZip(
    buffer: ArrayBuffer,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    const entries = await this.extractZip(buffer);

    // 查找OBJ文件
    const objEntry = entries.find(e => /\.obj$/i.test(e.name));
    if (!objEntry) {
      throw new Error(getT().viewer.objNotFound);
    }

    // 查找MTL文件
    const mtlEntry = entries.find(e => /\.mtl$/i.test(e.name));

    onProgress?.({ progress: 30, stage: 'processing' });

    // 为所有文件创建blob URL
    const fileBlobUrls = new Map<string, string>();
    let mtlBlobUrl: string | null = null; // ★ 在try外部声明，finally中可访问
    try {
      for (const entry of entries) {
        const blob = new Blob([entry.data]);
        fileBlobUrls.set(entry.name, URL.createObjectURL(blob));
      }

      // 处理MTL中的纹理路径 → 替换为blob URL
      if (mtlEntry) {
        const mtlText = new TextDecoder().decode(new Uint8Array(mtlEntry.data));
        const baseDir = mtlEntry.name.includes('/')
          ? mtlEntry.name.substring(0, mtlEntry.name.lastIndexOf('/') + 1)
          : '';

        const modifiedLines = mtlText.split('\n').map(line => {
          const match = line.match(/^(map_\w+)\s+(.+)$/i);
          if (match) {
            const [, directive, texturePath] = match;
            const resolvedPath = texturePath.startsWith('/') || texturePath.includes('://')
              ? texturePath
              : baseDir + texturePath;
            const cleanPath = resolvedPath.replace(/^\.\//, '');
            const blobUrl = fileBlobUrls.get(cleanPath);
            if (blobUrl) return `${directive} ${blobUrl}`;
          }
          return line;
        });

        const modifiedBlob = new Blob([modifiedLines.join('\n')], { type: 'text/plain' });
        mtlBlobUrl = URL.createObjectURL(modifiedBlob);
      }

      onProgress?.({ progress: 50, stage: 'processing' });

      // 加载OBJ（带材质支持）
      const objBlobUrl = fileBlobUrls.get(objEntry.name)!;
      const object = await new Promise<THREE.Group>((resolve, reject) => {
        const loader = new OBJLoader();

        if (mtlBlobUrl) {
          const mtlLoader = new MTLLoader();
          mtlLoader.load(
            mtlBlobUrl,
            (materials) => {
              loader.setMaterials(materials);
              loader.load(objBlobUrl, resolve, undefined, reject);
            },
            undefined,
            () => {
              console.warn('⚠️ MTL加载失败，尝试无材质加载OBJ');
              loader.load(objBlobUrl, resolve, undefined, reject);
            }
          );
        } else {
          loader.load(objBlobUrl, resolve, undefined, reject);
        }
      });

      onProgress?.({ progress: 100, stage: 'rendering' });
      console.log(`✅ ZIP/OBJ模型加载成功 (${entries.length} 个文件)`);
      return markKind({ model: object, format: 'obj' }, 'mesh');
    } finally {
      // 清理blob URL
      for (const url of fileBlobUrls.values()) {
        URL.revokeObjectURL(url);
      }
      if (mtlBlobUrl) URL.revokeObjectURL(mtlBlobUrl);
    }
  }

  /**
   * 解析ZIP文件，提取所有文件条目
   * 支持存储（method 0）和Deflate（method 8）压缩
   *
   * @param buffer ZIP文件的ArrayBuffer
   * @returns 文件条目列表
   */
  private static async extractZip(buffer: ArrayBuffer): Promise<ZipEntry[]> {
    const entries: ZipEntry[] = [];
    const view = new DataView(buffer);
    let offset = 0;

    while (offset < buffer.byteLength - 30) {
      const signature = view.getUint32(offset, true);
      if (signature !== 0x04034b50) break; // 不是本地文件头

      const compressionMethod = view.getUint16(offset + 8, true);
      const compressedSize = view.getUint32(offset + 18, true);
      const fileNameLength = view.getUint16(offset + 26, true);
      const extraFieldLength = view.getUint16(offset + 28, true);

      const fileName = new TextDecoder().decode(
        new Uint8Array(buffer, offset + 30, fileNameLength)
      );
      const dataOffset = offset + 30 + fileNameLength + extraFieldLength;

      let data: ArrayBuffer;
      if (compressionMethod === 0) {
        data = buffer.slice(dataOffset, dataOffset + compressedSize);
      } else if (compressionMethod === 8) {
        const raw = new Uint8Array(buffer, dataOffset, compressedSize);
        data = await this.decompressDeflate(raw);
      } else {
        console.warn(`⚠️ 跳过不支持的压缩方法: ${fileName} (method=${compressionMethod})`);
        offset = dataOffset + compressedSize;
        continue;
      }

      // 跳过目录条目
      if (fileName.endsWith('/')) {
        offset = dataOffset + compressedSize;
        continue;
      }

      entries.push({ name: fileName, data });
      offset = dataOffset + compressedSize;
    }

    console.log(`📦 ZIP解析完成: ${entries.length} 个条目`);
    return entries;
  }

  /**
   * 解压Deflate数据
   * 使用浏览器内置的 DecompressionStream API
   *
   * @param compressedData 压缩数据
   * @returns 解压后的ArrayBuffer
   */
  private static async decompressDeflate(
    compressedData: Uint8Array
  ): Promise<ArrayBuffer> {
    // DecompressionStream 需要 DOM lib 支持
    const DecompressionStreamCtor = (typeof DecompressionStream !== 'undefined')
      ? DecompressionStream
      : null;
    if (DecompressionStreamCtor === null) {
      throw new Error(getT().viewer.noDeflate);
    }

    const ds = new DecompressionStreamCtor('deflate-raw');
    const writer = ds.writable.getWriter();
    await writer.write(compressedData as any);
    await writer.close();

    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let totalLength = 0;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      totalLength += value.length;
    }

    const result = new Uint8Array(totalLength);
    let pos = 0;
    for (const chunk of chunks) {
      result.set(chunk, pos);
      pos += chunk.length;
    }
    return result.buffer;
  }

  /**
   * 加载「建造过程」LOD 序列（lod-meta.json）
   *
   * 支持两种格式：
   * 1. Spark LOD (format='spark-lod')：filenames 指向 lod0.sog / lod1.sog / lod2.sog
   * 2. PlayCanvas LOD：filenames 指向 0_0/meta.json / 1_0/meta.json / 2_0/meta.json
   *
   * 流程：
   * 1. fetch lod-meta.json 解析出 3 个级别
   * 2. 按 轮廓(25%) → 中等(60%) → 完整(100%) 顺序逐个加载
   * 3. 每加载完一个级别调用 onLevelLoaded，便于上层做渐变替换
   * 4. 返回最高级别模型作为最终模型
   *
   * @param lodMetaUrl lod-meta.json 的 URL
   * @param onLevelLoaded 每级加载完成回调
   * @param onProgress 整体进度回调
   * @returns Promise<LodSequenceResult>
   */
  static async loadLodSequence(
    lodMetaUrl: string,
    onLevelLoaded?: (info: LodLevelInfo, mesh: SplatMesh) => void,
    onProgress?: (progress: LoadProgress) => void,
    /** ★ 2026-09-25 补：中断信号贯穿到每一级 LOD 的 fetch 与 loadStream，
     *  切换模型时能即时取消在途加载，避免已建 SplatMesh 泄漏。
     *  ⚠ 本方法当前**无任何调用方**（死代码路径），补此参数是为「将来启用时不会忘记」，
     *  而非修复线上问题——主路径 loadStream 早已在 137/146/177 三处传好 signal。 */
    signal?: AbortSignal,
  ): Promise<LodSequenceResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });

    const baseUrl = lodMetaUrl.substring(0, lodMetaUrl.lastIndexOf('/') + 1);
    const response = await fetch(lodMetaUrl, signal ? { signal } : undefined);
    if (!response.ok) {
      throw new Error(getT().viewer.lodMetaFailed.replace('{{status}}', String(response.status)));
    }

    const meta = await response.json();
    const isSparkLod = meta.format === 'spark-lod';

    if (!meta.filenames || !Array.isArray(meta.tree?.lods)) {
      throw new Error(getT().viewer.lodMetaInvalid);
    }

    // 按 level 0→1→2 排序
    const levelEntries = meta.tree.lods
      .map((lod: any, idx: number) => {
        const filename: string = meta.filenames[lod.file];
        const isSog = filename.endsWith('.sog');
        return {
          level: isSparkLod ? (2 - idx) : idx,
          description: isSparkLod
            ? (2 - idx === 0 ? getT().viewer.lodOutline : 2 - idx === 1 ? getT().viewer.lodMedium : getT().viewer.lodFull)
            : (idx === 0 ? getT().viewer.lodOutline : idx === 1 ? getT().viewer.lodMedium : getT().viewer.lodFull),
          count: meta.counts?.[idx] ?? lod.count,
          filename,
          url: isSog ? `${baseUrl}${filename}` : `${baseUrl}${filename.split('/')[0]}/meta.json`,
        };
      })
      .sort((a: any, b: any) => a.level - b.level);

    const levelCount = levelEntries.length;
    const loadedLevels: SplatMesh[] = [];
    const levelInfos: LodLevelInfo[] = [];

    for (let i = 0; i < levelCount; i++) {
      const entry = levelEntries[i];
      const pct = Math.round((i / levelCount) * 50); // 前半段 0-50%
      onProgress?.({ progress: pct, stage: 'loading' });

      console.log(`🏗️ 加载 LOD${entry.level} (${entry.description}): ${entry.url}`);

      const result = await this.loadStream(entry.url, undefined, undefined, undefined, undefined, signal);
      const mesh = result.model as SplatMesh;

      loadedLevels.push(mesh);
      levelInfos.push({
        level: entry.level,
        description: entry.description,
        count: entry.count,
        url: entry.url,
      });

      onLevelLoaded?.({
        level: entry.level,
        description: entry.description,
        count: entry.count,
        url: entry.url,
      }, mesh);

      // 级别之间短暂停顿，让上层有时间做淡入淡出/更新 UI
      if (i < levelCount - 1) {
        await new Promise((r) => setTimeout(r, 120));
      }
    }

    onProgress?.({ progress: 100, stage: 'rendering' });

    return {
      finalMesh: loadedLevels[levelCount - 1],
      levels: loadedLevels,
      meta,
      levelInfos,
    };
  }

  /**
   * 预加载模型（缓存）
   * 
   * @param url 模型URL
   * @returns Promise<void>
   */
  static async preload(url: string): Promise<void> {
    try {
      await this.load(url);
      console.log(`✅ 模型预加载成功: ${url}`);
    } catch (error) {
      console.warn(`⚠️ 模型预加载失败: ${url}`, error);
    }
  }

  /**
   * 批量预加载模型
   * 
   * @param urls 模型URL数组
   * @returns Promise<void>
   */
  static async preloadBatch(urls: string[]): Promise<void> {
    const promises = urls.map(url => this.preload(url));
    await Promise.allSettled(promises);
    console.log(`✅ 批量预加载完成: ${urls.length} 个模型`);
  }
}
