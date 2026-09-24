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
import { loadGaussianProgressive, type PointCloudSkeleton } from '../utils/pointCloudSkeleton';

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
      onSkeleton?: (skeleton: PointCloudSkeleton | null) => void;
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
      console.log('🌊 [ModelLoader] isStreaming=true，走 PCSOGS 流式加载:', url);
      return await this.loadStream(url, onProgress);
    }
    if (options?.isStreaming) {
      console.warn('🌊 [ModelLoader] isStreaming=true 但 URL 不是流式清单(.json)，降级按格式加载:', url);
    }

    // ★ [URL 字符串匹配] 降级检测（兼容无 isStreaming 标记的老代码场景）
    if (url.includes('/meta.json') || url.match(/\.json(?:\?.*)?$/i)) {
      console.log('🌊 检测到流式格式 (meta.json)，使用原生 SplatMesh 流式加载');
      return await this.loadStream(url, onProgress);
    }

    const detectedFormat = format || this.detectFormat(url);

    console.log(`📦 开始加载模型: ${url} (格式: ${detectedFormat})`);

    try {
      switch (detectedFormat) {
        case 'splat':
          // ★ .splat 原始格式：非压缩、大文件白屏重灾区 → 大文件走渐进骨架（边下边上屏）；
          //   小文件/渐进失败回退原两级策略（URL 直连 → 字节加载），行为完全兼容
          return await this.loadSplatProgressive(url, onProgress, options?.onSkeleton);
        case 'spz':
          return await this.loadSplatBinary(url, onProgress, 'spz');
        case 'rad':
          return await this.loadSplatBinary(url, onProgress, 'rad');
        case 'ksplat':
          return await this.loadSplatBinary(url, onProgress, 'ksplat');
        case 'sog':
          // SOG 有两种形态，必须分开处理：
          // 1. **未解包的 .sog 单文件** —— SuperSplat SOG 包（ZIP：meta.json + webp 纹理）
          //    Spark 原生支持：PCSOGSZIP。此前"必须走 iframe"是误判，已移除。
          // 2. 已解包的 PCSOGS 流式目录（URL 指向 meta.json）→ 走流式加载
          if (this.isSogBundle(url)) {
            return await this.loadSog(url, onProgress);
          }
          console.log('🌊 检测到 SOG 流式目录 (meta.json)，使用原生 SplatMesh 流式加载');
          return await this.loadStream(url, onProgress);
        case 'glb':
        case 'gltf':
          // GLB加载失败时自动回退到ZIP/OBJ检测
          return await this.loadGLBWithFallback(url, onProgress);
        case 'ply':
          return await this.loadPLY(url, onProgress);
        case 'stl':
          return await this.loadSTL(url, onProgress);
        case 'obj':
          return await this.loadOBJ(url, onProgress);
        case 'fbx':
          throw new Error(getT().viewer.fbxUnsupported);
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
   * ★ .splat 渐进骨架加载（2026-09-24）：流式下载 + 点云骨架先行 + SplatMesh 接管交叉淡化。
   * 仅 .splat 走此路径（spz/sog/rad 已压缩或流式，无需骨架）；任何失败回退 loadSplatBinary。
   */
  private static async loadSplatProgressive(
    url: string,
    onProgress: ((progress: LoadProgress) => void) | undefined,
    onSkeleton?: (skeleton: PointCloudSkeleton | null) => void,
  ): Promise<LoadResult> {
    try {
      onProgress?.({ progress: 0, stage: 'initializing' });
      console.log('⚡ [ModelLoader] .splat 渐进骨架加载（边下边上屏）:', url);
      const result = await loadGaussianProgressive(url, {
        onProgress: (p) => onProgress?.({ progress: Math.min(90, Math.max(5, p)), stage: 'loading' }),
        onSkeleton,
        fileType: SplatFileType.SPLAT,
      });
      onProgress?.({ progress: 100, stage: 'rendering' });
      console.log('✅ .splat 渐进加载完成（骨架已交叉淡化退场）');
      return { model: result.model as unknown as SplatMesh, format: 'splat' };
    } catch (e) {
      console.warn('⚠️ .splat 渐进加载失败，回退两级策略:', e);
      return await this.loadSplatBinary(url, onProgress, 'splat');
    }
  }

  /**
   * 加载 `.sog` 单文件（SuperSplat SOG 包 = ZIP：meta.json + webp 纹理）
   *
   * 复用 loadSplatBinary 的两级策略；单独成方法是为了让调用点语义清晰
   * （.sog 是「空间底模」最常用的格式，出问题时要能一眼定位）。
   */
  private static loadSog(
    url: string,
    onProgress?: (progress: LoadProgress) => void,
  ): Promise<LoadResult> {
    console.log('📦 检测到 SOG 单文件（ZIP 包），使用 Spark PCSOGSZIP 原生解析:', url);
    return this.loadSplatBinary(url, onProgress, 'sog');
  }

  /**
   * 加载流式 GSplat 格式（meta.json + .webp PCSOGS 流式纹理）
   *
   * ★ 根因修正（2026-09-14 悟空实测，Playwright 页面内复现实锤）：
   *   Spark 的 Worker **路径检测只认扩展名**（ply/spz/splat/ksplat/sog/rad），
   *   **不认 `.json`** —— 旧实现只传 url 不传 fileType，Worker 端
   *   getSplatFileTypeFromPath('.../meta.json') 返回 undefined →
   *   必报 "Worker error: Unknown file type"，**所有** meta.json 流式实例
   *   在画布里 100% 加载失败。
   *   Spark 2.1.0 起 `SplatFileType.PCSOGS` 是合法 fileType（旧注释
   *   "Invalid file type: pcsogs" 是老版本限制，已过时）——显式声明即可，
   *   `url` 仍需传入供 Worker 解析 meta.json 内的相对 webp 纹理地址。
   */
  private static async loadStream(
    url: string,
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LoadResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });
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
          resolve({ model: splat, format: 'sog' });
        }).catch(reject);
      } catch (error) {
        reject(error);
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
          resolve({ model: splat, format });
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
          resolve({ model: splat, format });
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
          
          resolve({
            model,
            format: format as ModelFormat
          });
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
          
          resolve({
            model: points,
            format: 'ply'
          });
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
          
          resolve({
            model: mesh,
            format: 'stl'
          });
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
          resolve({ model: object, format: 'obj' });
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
      return { model: object, format: 'obj' };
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
    onProgress?: (progress: LoadProgress) => void
  ): Promise<LodSequenceResult> {
    onProgress?.({ progress: 0, stage: 'initializing' });

    const baseUrl = lodMetaUrl.substring(0, lodMetaUrl.lastIndexOf('/') + 1);
    const response = await fetch(lodMetaUrl);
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

      const result = await this.loadStream(entry.url);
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
