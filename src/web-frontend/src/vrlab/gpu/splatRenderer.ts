/**
 * VRLab · WebGPU splat 渲染器（只管 GPU 资源与管线）
 * ---------------------------------------------------------------------------
 * 分工：
 *   - `wgsl.ts`    ：着色器文本与可调参数注入
 *   - `bundle.ts`  ：数据解析 / 选块选层（纯函数）
 *   - 本文件        ：device / pipeline / buffer / bindgroup / 每帧提交
 *   - `GpuLabPage.tsx`：UI 与 window 调试接口
 * 这样任何一层出问题都能单独定位，也让每个文件保持在可读长度。
 */

import * as THREE from 'three';
import { WGSL_COMPUTE, WGSL_COUNT, WGSL_OVERDRAW, buildPresentShader, WGSL_SHARPNESS, WGSL_TILEBIN, WGSL_TILELIST, buildProjectShader, buildRenderShader, type RenderShaderOptions } from './wgsl';
import type { SplatData } from './bundle';

const DEFAULT_BINS = 16384; // 与着色器默认一致（可用 opts.bins 覆盖）
const CLEAR = { r: 0.04, g: 0.06, b: 0.09, a: 1 };

/** 跳过哪些 pass（成本归因用）：'proj' | 'sort' | 'render' */
export type SkipSet = Set<'proj' | 'sort' | 'render'>;

export interface CameraFrame {
  /** 视图投影矩阵（列主序，16） */
  view: Float32Array;
  eye: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  /** 前向（相机指向场景） */
  fwd: [number, number, number];
  /** 焦距（像素） */
  focal: number;
}

export class SplatGpuRenderer {
  readonly device: GPUDevice;
  readonly canvas: HTMLCanvasElement;
  readonly opts: RenderShaderOptions;
  /** 是否用 sRGB 画布（与 Spark 输出管线一致） */
  readonly useSrgb: boolean;
  /** 是否启用 sRGB 输出 pass（默认开） */
  readonly usePresent: boolean;
  capacity: number;
  activeCount = 0;
  /** 成本归因：跳过指定 pass（默认全开） */
  skip: SkipSet = new Set();
  /** GPU 分段耗时（ms）：需要 timestamp-query 特性，未支持时为 null */
  prof: { tile: number; proj: number; prefix: number; scatter: number; sort: number; render: number; copy: number; total: number } | null = null;
  private querySet: GPUQuerySet | null = null;
  private queryBuf: GPUBuffer | null = null;
  private queryRead: GPUBuffer | null = null;
  stats = { fps: 0, sortMs: 0, frames: 0, splats: 0, err: '' };
  /** fps 用"时间窗口"测量（单帧 dt 抖动大，之前会给出 12fps 这种假值） */
  private fpsWindowStart = 0;
  private fpsWindowFrames = 0;

  private ctx: GPUCanvasContext;
  private format: GPUTextureFormat;
  private offTex: GPUTexture;
  private uniBuf: GPUBuffer;
  private camBuf: GPUBuffer;
  private posBuf: GPUBuffer;
  private colBuf: GPUBuffer;
  private sclBuf: GPUBuffer;
  private qtnBuf: GPUBuffer;
  private sh1Buf: GPUBuffer;
  private keyBuf: GPUBuffer;
  private histBuf: GPUBuffer;
  private orderBuf: GPUBuffer;
  private projBuf: GPUBuffer;
  private fadeBuf: GPUBuffer;
  private fadeArr: Float32Array;
  private cntBuf: GPUBuffer;
  private cntRead: GPUBuffer;
  private sharpAcc: GPUBuffer;
  private sharpRead: GPUBuffer;
  private prBuf: GPUBuffer;
  private pPrefix: GPUComputePipeline;
  private pScatter: GPUComputePipeline;
  private pRender: GPURenderPipeline;
  private pTileBin!: GPUComputePipeline;
  private pTileCount!: GPUComputePipeline;
  private pTilePrefix!: GPUComputePipeline;
  private pTileFill!: GPUComputePipeline;
  private pTileFillCompact!: GPUComputePipeline;
  private pTileLink2!: GPUComputePipeline;
  private tlHead!: GPUBuffer;
  private tlNext!: GPUBuffer;
  private tlIdxOf!: GPUBuffer;
  private bindTileLink!: GPUBindGroup;
  private bindTileList!: GPUBindGroup;
  private tlUniBuf!: GPUBuffer;
  private tlCursor!: GPUBuffer;
  private tlList!: GPUBuffer;
  private tlOverflow!: GPUBuffer;
  private tlListCap = 0;
  private bindTileBin!: GPUBindGroup;
  private tileCntBuf: GPUBuffer | null = null;
  private tileRead: GPUBuffer | null = null;
  private tileUniBuf: GPUBuffer | null = null;
  private pOverdraw: GPUComputePipeline;
  private bindOverdraw: GPUBindGroup;
  private odBuf: GPUBuffer;
  private odRead: GPUBuffer;
  private odNBuf: GPUBuffer;
  private pPresent!: GPURenderPipeline;
  private rbBuf: GPUBuffer | null = null;
  private bins = DEFAULT_BINS;
  /** 上次排序使用过的相机（16 个 float）与内容版本，用于"静止冻结"判定 */
  private lastSortCam: Float32Array | null = null;
  private lastSortN = -1;
  private lastSortVersion = -1;
  private contentVersion = 0;
  private staticSkip = true;
  /** 呈现目标（锐化/sRGB 之后），用于测量与后续后处理 */
  private postTex: GPUTexture | null = null;
  /** 离屏渲染目标尺寸（DRS 缩放后）；画布本身始终是全尺寸 */
  private renderW = 0;
  private renderH = 0;
  private renderScale = 1;
  private presentSharpen = 0;
  private presentSrgb = false;
  private presentTonemap = false;
  private presentExposure = 1;
  private presentVignette = 0;
  private presentBloom = 0;
  private bindPresent!: GPUBindGroup;
  private sampler!: GPUSampler;
  private pProject: GPUComputePipeline;
  private pKeyMaybe: GPUComputePipeline | null = null;
  private bglProject: GPUBindGroupLayout;
  private bindProject: GPUBindGroup;

  private pCount: GPUComputePipeline;
  private pSharp: GPUComputePipeline;
  private bglCompute: GPUBindGroupLayout;
  private bglRender: GPUBindGroupLayout;
  private bglStats: GPUBindGroupLayout;
  private bindCompute: GPUBindGroup;
  private bindRender: GPUBindGroup;
  private bindCount: GPUBindGroup;
  private bindSharp: GPUBindGroup;
  private zeroHist: Uint32Array; // 复用，避免每帧分配（GC 抖动会让帧率出现长停顿）
  private uniData = new Float32Array(20);
  private uniDataU32: Uint32Array;
  private camData = new Float32Array(20);

  constructor(
    device: GPUDevice,
    canvas: HTMLCanvasElement,
    opts: RenderShaderOptions,
    capacity: number,
    useSrgb = false,
    usePresent = true,
  ) {
    this.useSrgb = useSrgb;
    this.usePresent = usePresent;
    this.renderScale = Math.max(0.2, Math.min(2, opts.renderScale ?? 1));
    this.presentSharpen = opts.sharpen ?? 0;
    this.staticSkip = opts.staticSkip !== false;
    this.presentSrgb = opts.encodeSrgb ?? false;
    this.presentTonemap = opts.tonemap ?? false;
    this.presentExposure = opts.exposure ?? 1;
    this.presentVignette = opts.vignette ?? 0;
    this.presentBloom = opts.bloom ?? 0;
    this.renderW = Math.max(2, Math.round(canvas.width * this.renderScale));
    this.renderH = Math.max(2, Math.round(canvas.height * this.renderScale));
    this.device = device;
    this.canvas = canvas;
    this.opts = opts;
    this.capacity = capacity;
    this.uniDataU32 = new Uint32Array(this.uniData.buffer);

    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('canvas.getContext("webgpu") 失败');
    this.ctx = ctx;
    const preferred = navigator.gpu.getPreferredCanvasFormat();
    // 注意：canvas configure 不支持 '*-srgb'（Chrome 实测报 Unsupported canvas context format），
    // 因此颜色空间问题改用"着色器内 sRGB 编码"处理，而不是画布格式。
    this.format = preferred;
    ctx.configure({
      device, format: this.format, alphaMode: 'premultiplied',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
    });
    this.postTex = device.createTexture({
      size: [this.renderW, this.renderH, 1],
      format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.offTex = device.createTexture({
      size: [this.renderW, this.renderH], format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });

    const U = GPUBufferUsage;
    const cap = capacity;
    this.uniBuf = device.createBuffer({ size: 80, usage: U.UNIFORM | U.COPY_DST });
    this.camBuf = device.createBuffer({ size: 80, usage: U.UNIFORM | U.COPY_DST });
    this.posBuf = device.createBuffer({ size: cap * 16, usage: U.STORAGE | U.COPY_DST });
    this.colBuf = device.createBuffer({ size: cap * 16, usage: U.STORAGE | U.COPY_DST });
    this.sclBuf = device.createBuffer({ size: cap * 16, usage: U.STORAGE | U.COPY_DST });
    this.qtnBuf = device.createBuffer({ size: cap * 16, usage: U.STORAGE | U.COPY_DST });
    // 每颗最多 24 个 SH 系数（SH1 9 + SH2 15? 实际是 8 系数×3 通道）
    this.sh1Buf = device.createBuffer({ size: cap * 96, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
    this.keyBuf = device.createBuffer({ size: cap * 4, usage: U.STORAGE | U.COPY_SRC });
    this.bins = Math.max(1024, Math.min(262144, opts.bins ?? DEFAULT_BINS));
    this.zeroHist = new Uint32Array(this.bins);
    this.histBuf = device.createBuffer({ size: this.bins * 4, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
    this.orderBuf = device.createBuffer({ size: cap * 4, usage: U.STORAGE | U.COPY_SRC });
    // 每颗高斯 3 个 vec4（clip/ellipse/color）打包成一个缓冲（省绑定槽位）
    this.projBuf = device.createBuffer({ size: cap * 48, usage: U.STORAGE | U.COPY_SRC });
    this.fadeBuf = device.createBuffer({ size: cap * 4, usage: U.STORAGE | U.COPY_DST });
    this.fadeArr = new Float32Array(cap).fill(1);
    // ★ GPU 侧初值必须是 1（不做淡入时全部不透明）；否则 alpha=0 ⇒ 画面全黑
    device.queue.writeBuffer(this.fadeBuf, 0, this.fadeArr); // COPY_SRC：供 CPU 比对回读
    this.cntBuf = device.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    this.cntRead = device.createBuffer({ size: 16, usage: U.COPY_DST | U.MAP_READ });
    this.sharpAcc = device.createBuffer({ size: 8, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    this.sharpRead = device.createBuffer({ size: 8, usage: U.COPY_DST | U.MAP_READ });
    this.prBuf = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });

    // ── 管线 ──
    // ★ 深度探针：把所有着色器编译信息与校验错误集中暴露，便于一次跑完定位
    const diag: Record<string, unknown> = { compile: {}, validation: [] };
    (window as unknown as Record<string, unknown>).__gpuDiag = diag;
    const watchCompile = (name: string, mod: GPUShaderModule) => {
      mod.getCompilationInfo?.().then((info) => {
        const msgs = info.messages.map((m) => `${m.type}@${m.lineNum}:${m.linePos} ${m.message}`);
        (diag.compile as Record<string, string[]>)[name] = msgs;
        for (const m of msgs) if (m.startsWith('error')) console.error(`[WGSL-${name}] ${m}`);
      }).catch(() => {});
    };
    const scope = <T,>(label: string, fn: () => T): T => {
      device.pushErrorScope('validation');
      let out: T;
      try {
        out = fn();
      } catch (e) {
        device.popErrorScope().catch(() => {});
        throw e;
      }
      device.popErrorScope().then((err) => {
        if (err) {
          (diag.validation as string[]).push(`${label}: ${err.message.slice(0, 400)}`);
          console.error(`[GPU-VALIDATION] ${label}: ${err.message.slice(0, 400)}`);
        }
      }).catch(() => {});
      return out;
    };

    const compCode = WGSL_COMPUTE.replace('__SEQSCAT__', opts.seqScatter ? 'true' : 'false').replace('__BINS__', String(opts.bins ?? 16384));
    const compMod = device.createShaderModule({ code: compCode });
    const shStride = opts.shCoeffs ?? 9;
    const projMod = device.createShaderModule({ code: buildProjectShader({ ...opts, shCoeffs: shStride }) });
    watchCompile('project', projMod);
    const rendMod = device.createShaderModule({ code: buildRenderShader(opts) });
    watchCompile('render', rendMod);
    const countMod = device.createShaderModule({ code: WGSL_COUNT });
    watchCompile('count', countMod);
    const odMod = device.createShaderModule({ code: WGSL_OVERDRAW });
    watchCompile('overdraw', odMod);
    this.odBuf = device.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    this.odRead = device.createBuffer({ size: 16, usage: U.COPY_DST | U.MAP_READ });
    this.odNBuf = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });
    const bglOd = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    this.pOverdraw = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [bglOd] }),
      compute: { module: odMod, entryPoint: 'overdraw' },
    });
    this.bindOverdraw = device.createBindGroup({
      layout: bglOd,
      entries: [
        { binding: 0, resource: { buffer: this.projBuf } },
        { binding: 1, resource: { buffer: this.odBuf } },
        { binding: 2, resource: { buffer: this.odNBuf } },
      ],
    });
    // Tile binning 管线（tile-based 原型：统计每 tile 的高斯数）
    {
      const tbMod = device.createShaderModule({ code: WGSL_TILEBIN });
      const bglTb = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      this.pTileBin = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bglTb] }),
        compute: { module: tbMod, entryPoint: 'tilebin' },
      });
      this.tileUniBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      const maxTiles = Math.ceil(4096 / 16) * Math.ceil(4096 / 16);
      this.tileCntBuf = device.createBuffer({ size: maxTiles * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC | GPUBufferUsage.COPY_DST });
      this.tileRead = device.createBuffer({ size: maxTiles * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
      this.bindTileBin = device.createBindGroup({
        layout: bglTb,
        entries: [
          { binding: 0, resource: { buffer: this.tileUniBuf } },
          { binding: 1, resource: { buffer: this.uniBuf } },
          { binding: 2, resource: { buffer: this.projBuf } },
          { binding: 3, resource: { buffer: this.tileCntBuf } },
        ],
      });
    }

    // Tile 列表构建管线（count / prefix / fill）
    {
      const tlMod = device.createShaderModule({ code: WGSL_TILELIST });
      const bglTl = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      const mk = (entryPoint: string) => device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bglTl] }),
        compute: { module: tlMod, entryPoint },
      });
      this.pTileCount = mk('tile_count');
      this.pTilePrefix = mk('tile_prefix');
      this.pTileFill = mk('tile_fill');
      this.pTileFillCompact = mk('tile_fill_compact');
      this.tlHead = device.createBuffer({ size: 4096 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.tlNext = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.tlIdxOf = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const bglLink = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
          { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
          { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 8, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
          { binding: 9, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        ],
      });
      this.pTileLink2 = device.createComputePipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bglLink] }),
        compute: { module: tlMod, entryPoint: 'tile_link' },
      });
      this.tlUniBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.tlCursor = device.createBuffer({ size: 4096 * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      this.tlOverflow = device.createBuffer({ size: 16, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      this.tlList = device.createBuffer({ size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.bindTileLink = device.createBindGroup({
        layout: bglLink,
        entries: [
          { binding: 0, resource: { buffer: this.tlUniBuf } },
          { binding: 1, resource: { buffer: this.uniBuf } },
          { binding: 2, resource: { buffer: this.projBuf } },
          { binding: 3, resource: { buffer: this.tileCntBuf! } },
          { binding: 4, resource: { buffer: this.tlCursor } },
          { binding: 5, resource: { buffer: this.tlList } },
          { binding: 6, resource: { buffer: this.tlOverflow } },
          { binding: 7, resource: { buffer: this.tlHead } },
          { binding: 8, resource: { buffer: this.tlNext } },
          { binding: 9, resource: { buffer: this.tlIdxOf } },
        ],
      });
      this.bindTileList = device.createBindGroup({
        layout: bglTl,
        entries: [
          { binding: 0, resource: { buffer: this.tlUniBuf } },
          { binding: 1, resource: { buffer: this.uniBuf } },
          { binding: 2, resource: { buffer: this.projBuf } },
          { binding: 3, resource: { buffer: this.tileCntBuf! } },
          { binding: 4, resource: { buffer: this.tlCursor } },
          { binding: 5, resource: { buffer: this.tlList } },
          { binding: 6, resource: { buffer: this.tlOverflow } },
        ],
      });
    }

    const sharpMod = device.createShaderModule({ code: WGSL_SHARPNESS });

    this.bglCompute = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
      ],
    });
    this.bglStats = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: 'float' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
      ],
    });
    const V = GPUShaderStage.VERTEX;
    this.bglRender = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: V, buffer: { type: 'uniform' } },
        { binding: 1, visibility: V, buffer: { type: 'uniform' } },
        { binding: 4, visibility: V, buffer: { type: 'read-only-storage' } },
        { binding: 8, visibility: V, buffer: { type: 'read-only-storage' } },
        { binding: 9, visibility: V, buffer: { type: 'read-only-storage' } },
      ],
    });

    // project compute：读 pos/col/scl/qtn/sh1 + cam，写 clip/ellipse/color
    this.bglProject = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 3, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 4, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 5, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 6, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'read-only-storage' } },
        { binding: 7, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 10, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
        { binding: 11, visibility: GPUShaderStage.COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const pKeyMaybe = opts.fuseKey === false ? scope('pipeline:keygen', () => device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglCompute] }),
      compute: { module: compMod, entryPoint: 'keygen' },
    })) : null;
    this.pKeyMaybe = pKeyMaybe;
    this.pProject = scope('pipeline:project', () => device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglProject] }),
      compute: { module: projMod, entryPoint: 'project' },
    }));
    this.bindProject = device.createBindGroup({
      layout: this.bglProject,
      entries: [
        { binding: 0, resource: { buffer: this.uniBuf } },
        { binding: 1, resource: { buffer: this.camBuf } },
        { binding: 2, resource: { buffer: this.posBuf } },
        { binding: 3, resource: { buffer: this.colBuf } },
        { binding: 4, resource: { buffer: this.sclBuf } },
        { binding: 5, resource: { buffer: this.qtnBuf } },
        { binding: 6, resource: { buffer: this.sh1Buf } },
        { binding: 7, resource: { buffer: this.projBuf } },
        { binding: 10, resource: { buffer: this.keyBuf } },
        { binding: 11, resource: { buffer: this.histBuf } },
      ],
    });

    const cLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglCompute] });
    this.pPrefix = device.createComputePipeline({ layout: cLayout, compute: { module: compMod, entryPoint: 'prefix' } });
    this.pScatter = device.createComputePipeline({ layout: cLayout, compute: { module: compMod, entryPoint: 'scatter' } });
    const sLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglStats] });
    this.pCount = device.createComputePipeline({ layout: sLayout, compute: { module: countMod, entryPoint: 'count' } });
    this.pSharp = device.createComputePipeline({ layout: sLayout, compute: { module: sharpMod, entryPoint: 'sharp' } });
    this.pRender = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglRender] }),
      vertex: { module: rendMod, entryPoint: 'vs' },
      fragment: {
        module: rendMod, entryPoint: 'fs',
        targets: [{
          format: this.format,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        }],
      },
      primitive: { topology: 'triangle-strip' }, // 三角带：每颗 4 顶点（原 6，省 33% 顶点开销）
    });

    // 输出色彩管线（sRGB 编码/锐化）——仅在使用时创建，避免 DRS 调尺寸时反复重编译
    if (usePresent) {
      const presMod = device.createShaderModule({ code: buildPresentShader({ sharpen: opts.sharpen ?? 0, encodeSrgb: opts.encodeSrgb ?? false, tonemap: opts.tonemap ?? false, exposure: opts.exposure ?? 1, vignette: opts.vignette ?? 0, bloom: opts.bloom ?? 0, texel: [1 / Math.max(2, this.renderW), 1 / Math.max(2, this.renderH)] }) });
      this.sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
      const bglPres = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        ],
      });
      this.pPresent = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [bglPres] }),
        vertex: { module: presMod, entryPoint: 'vs' },
        fragment: { module: presMod, entryPoint: 'fs', targets: [{ format: this.format }] },
        primitive: { topology: 'triangle-list' },
      });
      this.bindPresent = device.createBindGroup({
        layout: bglPres,
        entries: [
          { binding: 0, resource: this.offTex.createView() },
          { binding: 1, resource: this.sampler },
        ],
      });
    }

    this.bindCompute = device.createBindGroup({
      layout: this.bglCompute,
      entries: [
        { binding: 0, resource: { buffer: this.uniBuf } },
        { binding: 1, resource: { buffer: this.posBuf } },
        { binding: 2, resource: { buffer: this.keyBuf } },
        { binding: 3, resource: { buffer: this.histBuf } },
        { binding: 4, resource: { buffer: this.orderBuf } },
        { binding: 5, resource: { buffer: this.projBuf } },
      ],
    });
    this.bindRender = device.createBindGroup({
      layout: this.bglRender,
      entries: [
        { binding: 0, resource: { buffer: this.uniBuf } },
        { binding: 1, resource: { buffer: this.camBuf } },
        { binding: 4, resource: { buffer: this.orderBuf } },
        { binding: 8, resource: { buffer: this.projBuf } },
        { binding: 9, resource: { buffer: this.fadeBuf } },
      ],
    });
    const texView = this.offTex.createView();
    this.bindCount = device.createBindGroup({
      layout: this.bglStats,
      entries: [
        { binding: 0, resource: texView },
        { binding: 1, resource: { buffer: this.cntBuf } },
        { binding: 2, resource: { buffer: this.prBuf } },
      ],
    });
    this.bindSharp = device.createBindGroup({
      layout: this.bglStats,
      entries: [
        { binding: 0, resource: texView },
        { binding: 1, resource: { buffer: this.sharpAcc } },
        { binding: 2, resource: { buffer: this.prBuf } },
      ],
    });
  }

  /** 开启 GPU 分段计时（需要 timestamp-query 特性） */
  enableGpuProfiling(): boolean {
    if (!this.device.features.has('timestamp-query' as GPUFeatureName)) return false;
    this.querySet = this.device.createQuerySet({ type: 'timestamp', count: 8 });
    this.queryBuf = this.device.createBuffer({ size: 8 * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.queryRead = this.device.createBuffer({ size: 8 * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    this.prof = { tile: 0, proj: 0, prefix: 0, scatter: 0, sort: 0, render: 0, copy: 0, total: 0 };
    return true;
  }

  /** 重建离屏纹理（画布尺寸变化时） */
  /** 重建离屏渲染目标（尺寸 = 画布 × renderScale） */
  private recreateOffTex(): void {
    this.offTex.destroy();
    this.offTex = this.device.createTexture({
      size: [this.renderW, this.renderH, 1],
      format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  /** 重建呈现目标（尺寸 = 画布，全尺寸） */
  private recreatePostTex(): void {
    if (this.postTex && this.postTex.width === this.canvas.width && this.postTex.height === this.canvas.height) return;
    this.postTex?.destroy();
    this.postTex = this.device.createTexture({
      size: [this.canvas.width, this.canvas.height, 1],
      format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
  }

  /** 纹理相关绑定组重建 */
  private rebuildTexBindings(): void {
    const texView = this.offTex.createView();
    if (this.pPresent) {
      this.bindPresent = this.device.createBindGroup({
        layout: this.pPresent.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: texView },
          { binding: 1, resource: this.sampler },
        ],
      });
    }
    this.bindCount = this.device.createBindGroup({
      layout: this.bglStats,
      entries: [
        { binding: 0, resource: texView },
        { binding: 1, resource: { buffer: this.cntBuf } },
        { binding: 2, resource: { buffer: this.prBuf } },
      ],
    });
    this.bindSharp = this.device.createBindGroup({
      layout: this.bglStats,
      entries: [
        { binding: 0, resource: texView },
        { binding: 1, resource: { buffer: this.sharpAcc } },
        { binding: 2, resource: { buffer: this.prBuf } },
      ],
    });
  }

  /** 重建 present 管线（纹理像素步长依赖离屏尺寸） */
  private rebuildPresentShader(): void {
    if (!this.pPresent) return;
    const code = buildPresentShader({
      sharpen: this.presentSharpen,
      encodeSrgb: this.presentSrgb,
    tonemap: this.presentTonemap,
    exposure: this.presentExposure,
    vignette: this.presentVignette,
    bloom: this.presentBloom,
      texel: [1 / Math.max(2, this.renderW), 1 / Math.max(2, this.renderH)],
    });
    const mod = this.device.createShaderModule({ code });
    this.pPresent = this.device.createRenderPipeline({
      layout: this.device.createPipelineLayout({ bindGroupLayouts: [this.pPresent.getBindGroupLayout(0)] }),
      vertex: { module: mod, entryPoint: 'vs' },
      fragment: { module: mod, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
  }

  /** 改变离屏渲染缩放（DRS）：画布尺寸不变，只重建离屏目标与相关绑定 */
  setRenderScale(scale: number): void {
    const s2 = Math.max(0.2, Math.min(1, scale));
    const w = Math.max(2, Math.round(this.canvas.width * s2));
    const h = Math.max(2, Math.round(this.canvas.height * s2));
    if (w === this.renderW && h === this.renderH) return;
    this.renderScale = s2;
    this.renderW = w;
    this.renderH = h;
    this.recreateOffTex();
    this.rebuildTexBindings();
    this.rebuildPresentShader();
  }

  /** 画布尺寸变化：离屏目标按 renderScale 跟随，呈现目标跟随画布 */
  /** 诊断：回读 projOut 与 order 的指纹（FNV-1a），用于判定渲染不确定性来源 */
  async hashBuffers(): Promise<{ proj: string; order: string; n: number }> {
    const n = this.activeCount;
    const hashOf = async (buf: GPUBuffer, bytes: number): Promise<string> => {
      const rb = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = this.device.createCommandEncoder();
      enc.copyBufferToBuffer(buf, 0, rb, 0, bytes);
      this.device.queue.submit([enc.finish()]);
      await rb.mapAsync(GPUMapMode.READ);
      const u8 = new Uint8Array(rb.getMappedRange().slice(0));
      rb.unmap();
      rb.destroy();
      let h = 0x811c9dc5;
      for (let i = 0; i < u8.length; i += 1) { h ^= u8[i]; h = Math.imul(h, 0x01000193) >>> 0; }
      return h.toString(16).padStart(8, '0');
    };
    return {
      proj: await hashOf(this.projBuf, n * 48),
      order: await hashOf(this.orderBuf, n * 4),
      n,
    };
  }

  /** present（后期）是否启用：测量脚本据此决定读 postTex 还是 offTex */
  isPresentEnabled(): boolean {
    return !!this.pPresent && this.usePresent;
  }

  /** 等待 GPU 完成已提交的工作（用于同步式测量，避免回读与渲染竞争） */
  async waitIdle(): Promise<void> {
    await this.device.queue.onSubmittedWorkDone();
  }

  resize(): void {
    this.renderW = Math.max(2, Math.round(this.canvas.width * this.renderScale));
    this.renderH = Math.max(2, Math.round(this.canvas.height * this.renderScale));
    this.recreateOffTex();
    this.recreatePostTex();
    this.rebuildTexBindings();
    this.rebuildPresentShader();
  }

  /** 上传数据（最多 capacity 颗） */
  setSplats(data: SplatData): void {
    const n = Math.min(data.count, this.capacity);
    this.device.queue.writeBuffer(this.posBuf, 0, data.pos.subarray(0, n * 4));
    this.device.queue.writeBuffer(this.colBuf, 0, data.col.subarray(0, n * 4));
    this.device.queue.writeBuffer(this.sclBuf, 0, data.scl.subarray(0, n * 4));
    this.device.queue.writeBuffer(this.qtnBuf, 0, data.qtn.subarray(0, n * 4));
    if (data.sh1 && data.shStride > 0) {
      this.device.queue.writeBuffer(this.sh1Buf, 0, data.sh1.subarray(0, n * data.shStride));
    }
    this.activeCount = n;
    this.contentVersion += 1;
    this.stats.splats = n;
  }

  /** 上传每颗的淡入系数（跨档淡入用；长度 = activeCount） */
  setFades(fades: Float32Array, n: number): void {
    this.fadeArr.set(fades.subarray(0, n));
    this.device.queue.writeBuffer(this.fadeBuf, 0, this.fadeArr.subarray(0, n));
  }

  /** 一帧：清直方图 → 排序 → 绘制（全部在 GPU，无回读） */
  renderFrame(cam: CameraFrame): void {
    const n = this.activeCount;
    if (!n) return;
    this.uniData.set(cam.view, 0);
    this.uniDataU32[16] = n; // ★ n 是 u32，必须按整数写
    this.device.queue.writeBuffer(this.uniBuf, 0, this.uniData);
    this.camData.set([
      cam.right[0], cam.right[1], cam.right[2], 0,
      cam.up[0], cam.up[1], cam.up[2], 0,
      -cam.fwd[0], -cam.fwd[1], -cam.fwd[2], 0,
      this.renderW, this.renderH, cam.focal, 0,
      cam.eye[0], cam.eye[1], cam.eye[2], 0,
    ]);
    this.device.queue.writeBuffer(this.camBuf, 0, this.camData);

    // 静止冻结：相机矩阵、高斯数量、内容版本都没变 ⇒ 复用上次的 projOut / order，
    // 跳过 proj + 排序（约省 5–8ms，并让静止画面**逐帧完全一致**，消除 shimmer）。
    const camKey = this.camData;
    let reuse = false;
    if (this.staticSkip && this.lastSortCam) {
      let same = this.lastSortN === n && this.lastSortVersion === this.contentVersion;
      if (same) {
        for (let i = 0; i < camKey.length; i += 1) { if (camKey[i] !== this.lastSortCam[i]) { same = false; break; } }
      }
      reuse = same;
    }
    if (!reuse) {
      this.lastSortCam = new Float32Array(camKey);
      this.lastSortN = n;
      this.lastSortVersion = this.contentVersion;
    }

    const t0 = performance.now();
    const enc = this.device.createCommandEncoder();
    if (!reuse) this.device.queue.writeBuffer(this.histBuf, 0, this.zeroHist);

    const groups = Math.ceil(n / 256);
    const encTs = enc as unknown as { writeTimestamp: (q: GPUQuerySet, i: number) => void };
    const ts = (i: number) => { if (this.querySet) encTs.writeTimestamp(this.querySet, i); };
    ts(0);

    // 1) 投影（每颗只算一次 EWA）
    let cp = enc.beginComputePass();
    if (!reuse && !this.skip.has('proj')) {
      cp.setPipeline(this.pProject);
      cp.setBindGroup(0, this.bindProject);
      cp.dispatchWorkgroups(groups);
    }
    cp.end();

    ts(1);

    // 3) 排序（若关闭 fuse，则先补一趟独立 keygen）
    if (!reuse && !this.skip.has('sort')) {
      if (this.pKeyMaybe) {
        cp = enc.beginComputePass();
        cp.setPipeline(this.pKeyMaybe);
        cp.setBindGroup(0, this.bindCompute);
        cp.dispatchWorkgroups(groups);
        cp.end();
      }
      cp = enc.beginComputePass();
      cp.setPipeline(this.pPrefix);
      cp.setBindGroup(0, this.bindCompute);
      cp.dispatchWorkgroups(1);
      cp.end();
      ts(5);
      cp = enc.beginComputePass();
      cp.setPipeline(this.pScatter);
      cp.setBindGroup(0, this.bindCompute);
      cp.dispatchWorkgroups(groups);
      cp.end();
    }

    ts(2);

    // 4) 绘制（实例数 = 数据量；不可见的高斯在顶点阶段被丢弃）
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.offTex.createView(), clearValue: CLEAR, loadOp: 'clear', storeOp: 'store' }],
    });
    if (!this.skip.has('render')) {
      pass.setPipeline(this.pRender);
      pass.setBindGroup(0, this.bindRender);
      pass.draw(4, n); // 三角带：4 顶点/颗（原 6）
    }
    pass.end();
    ts(3);
    // 输出：把离屏（线性域）结果做 sRGB 编码后写到 canvas
    if (this.usePresent) {
      const presentPass = enc.beginRenderPass({
        colorAttachments: [{ view: this.postTex!.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp: 'clear', storeOp: 'store' }],
      });
      presentPass.setPipeline(this.pPresent);
      presentPass.setBindGroup(0, this.bindPresent);
      presentPass.draw(3);
      presentPass.end();
      enc.copyTextureToTexture({ texture: this.postTex! }, { texture: this.ctx.getCurrentTexture() }, [this.canvas.width, this.canvas.height]);
    } else {
      enc.copyTextureToTexture({ texture: this.offTex }, { texture: this.ctx.getCurrentTexture() }, [this.canvas.width, this.canvas.height]);
    }
    ts(4);
    if (this.querySet && this.queryBuf && this.queryRead) {
      enc.resolveQuerySet(this.querySet, 0, 8, this.queryBuf, 0);
      enc.copyBufferToBuffer(this.queryBuf, 0, this.queryRead, 0, 64);
    }
    this.device.queue.submit([enc.finish()]);
    // 每 30 帧读一次 GPU 分段耗时
    if (this.querySet && this.queryRead && this.prof && this.stats.frames % 30 === 29) {
      const rb = this.queryRead;
      rb.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigUint64Array(rb.getMappedRange().slice(0));
        const ms = (a: number, b: number) => Number(t[b] - t[a]) / 1e6;
        this.prof = { tile: +ms(6, 7).toFixed(2), proj: +ms(0, 1).toFixed(2), prefix: +ms(1, 5).toFixed(2), scatter: +ms(5, 2).toFixed(2), sort: +ms(1, 2).toFixed(2), render: +ms(2, 3).toFixed(2), copy: +ms(3, 4).toFixed(2), total: +ms(0, 4).toFixed(2) };
        rb.unmap();
      }).catch(() => { rb.unmap(); });
    }

    this.stats.sortMs = +(this.stats.sortMs * 0.9 + (performance.now() - t0) * 0.1).toFixed(3);
    this.stats.frames += 1;
    this.fpsWindowFrames += 1;
    const nowMs = performance.now();
    if (!this.fpsWindowStart) this.fpsWindowStart = nowMs;
    const span = nowMs - this.fpsWindowStart;
    if (span >= 500) {
      this.stats.fps = +((this.fpsWindowFrames * 1000) / span).toFixed(1);
      this.fpsWindowStart = nowMs;
      this.fpsWindowFrames = 0;
    }
  }

  /** 回读某颗高斯在 project 阶段算出的颜色（vec4），用于与 CPU 参考值比对 */
  async readProjColor(i: number): Promise<number[]> {
    // ★ copyBufferToBuffer 的偏移必须 256 字节对齐：先对齐再读，再切片
    const target = (i * 3 + 2) * 16;
    const align = Math.floor(target / 256) * 256;
    const size = 256 + 16;
    const rb = this.device.createBuffer({ size, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = this.device.createCommandEncoder();
    e.copyBufferToBuffer(this.projBuf, align, rb, 0, size);
    this.device.queue.submit([e.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const all = new Float32Array(rb.getMappedRange().slice(0));
    const start = (target - align) / 4;
    const out = Array.from(all.subarray(start, start + 4));
    rb.unmap();
    rb.destroy();
    return out.map((v) => +v.toFixed(5));
  }

  /** overdraw = 所有可见 splat 覆盖像素总和 / 屏幕像素数 */
  async overdraw(): Promise<{ overdraw: number; visible: number; maxRadiusPx: number; screenPx: number }> {
    this.device.queue.writeBuffer(this.odBuf, 0, new Uint32Array([0, 0, 0, 0]));
    this.device.queue.writeBuffer(this.odNBuf, 0, new Uint32Array([this.activeCount, 0, 0, 0]));
    const e = this.device.createCommandEncoder();
    const cp = e.beginComputePass();
    cp.setPipeline(this.pOverdraw);
    cp.setBindGroup(0, this.bindOverdraw);
    cp.dispatchWorkgroups(Math.ceil(this.activeCount / 256));
    cp.end();
    e.copyBufferToBuffer(this.odBuf, 0, this.odRead, 0, 16);
    this.device.queue.submit([e.finish()]);
    await this.odRead.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.odRead.getMappedRange().slice(0));
    this.odRead.unmap();
    const screenPx = this.renderW * this.renderH;
    const totalArea = a[0] / 100;
    return {
      overdraw: +(totalArea / Math.max(1, screenPx)).toFixed(2),
      visible: a[1],
      maxRadiusPx: +(a[2] / 100).toFixed(1),
      screenPx,
    };
  }

  /** 回读 sh1 前 n 个 float（用于和 CPU 数据比对） */
  async readSh1(n = 16): Promise<number[]> {
    const bytes = n * 4;
    const rb = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = this.device.createCommandEncoder();
    e.copyBufferToBuffer(this.sh1Buf, 0, rb, 0, bytes);
    this.device.queue.submit([e.finish()]);
    await rb.mapAsync(GPUMapMode.READ);
    const out = Array.from(new Float32Array(rb.getMappedRange().slice(0)));
    rb.unmap();
    rb.destroy();
    return out.map((v) => +v.toFixed(4));
  }

  /** 绘制率 + 平均亮度（GPU 侧统计，不可作弊） */
  /**
   * 整幅回读离屏纹理到 CPU（rgba8）。
   * 用途：客观图像诊断（网格亮度/梯度、空洞检测）——比 canvas.drawImage 可靠。
   */
  async readback(post = false): Promise<{ w: number; h: number; rgba: Uint8Array }> {
    const w = this.renderW, h = this.renderH;
    const rowBytes = w * 4;
    const padded = Math.ceil(rowBytes / 256) * 256;
    if (!this.rbBuf || this.rbBuf.size < padded * h) {
      this.rbBuf?.destroy();
      this.rbBuf = this.device.createBuffer({ size: padded * h, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    }
    const e = this.device.createCommandEncoder();
    e.copyTextureToBuffer({ texture: post && this.postTex ? this.postTex : this.offTex }, { buffer: this.rbBuf, bytesPerRow: padded, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 });
    this.device.queue.submit([e.finish()]);
    await this.rbBuf.mapAsync(GPUMapMode.READ);
    const src = new Uint8Array(this.rbBuf.getMappedRange());
    const rgba = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y += 1) rgba.set(src.subarray(y * padded, y * padded + rowBytes), y * rowBytes);
    this.rbBuf.unmap();
    return { w, h, rgba };
  }

  /** 诊断：统计可见高斯数（ell.x>0 且 alpha>0），用于评估"可见列表压缩"的收益 */
  async countVisible(n: number): Promise<{ total: number; visible: number; ratio: number }> {
    const bytes = n * 48;
    const buf = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = this.device.createCommandEncoder();
    e.copyBufferToBuffer(this.projBuf, 0, buf, 0, bytes);
    this.device.queue.submit([e.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const f = new Float32Array(buf.getMappedRange().slice(0));
    buf.unmap();
    buf.destroy();
    let vis = 0;
    for (let i = 0; i < n; i += 1) {
      const base = i * 12; // 3 vec4 = 12 floats
      const ellX = f[base + 4];       // projOut[e+1].x = ell.x
      const alpha = f[base + 11];     // projOut[e+2].w = alpha
      if (ellX > 0 && alpha > 0) vis += 1;
    }
    return { total: n, visible: vis, ratio: +(vis / Math.max(1, n)).toFixed(4) };
  }

  async countPixels(stride = 4): Promise<{ drawn: number; clear: number; ratio: number; meanLuma: number }> {
    this.device.queue.writeBuffer(this.cntBuf, 0, new Uint32Array([0, 0, 0, 0]));
    this.device.queue.writeBuffer(this.prBuf, 0, new Uint32Array([this.renderW, this.renderH, stride, 0]));
    const e = this.device.createCommandEncoder();
    const cp = e.beginComputePass();
    cp.setPipeline(this.pCount);
    cp.setBindGroup(0, this.bindCount);
    cp.dispatchWorkgroups(Math.ceil(this.renderW / (16 * stride)), Math.ceil(this.renderH / (16 * stride)));
    cp.end();
    e.copyBufferToBuffer(this.cntBuf, 0, this.cntRead, 0, 16);
    this.device.queue.submit([e.finish()]);
    await this.cntRead.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.cntRead.getMappedRange().slice(0));
    this.cntRead.unmap();
    return {
      drawn: a[0], clear: a[1],
      ratio: +(a[0] / Math.max(1, a[0] + a[1])).toFixed(4),
      meanLuma: a[3] ? +(a[2] / 10000 / a[3]).toFixed(5) : 0,
    };
  }

  /**
   * 构建 tile 列表（count → prefix → fill），返回容量利用率与溢出统计。
   * 目的：验证"每 tile 固定容量"方案在这批资产上是否够用。
   */
  async buildTileList(tile = 16, cap = 1024): Promise<{ tile: number; tiles: number; cap: number; writes: number; overflow: number; fillRatio: number; elapsedMs: number; bytes: number }> {
    const w = this.renderW, h = this.renderH;
    const tilesX = Math.ceil(w / tile), tilesY = Math.ceil(h / tile);
    const tiles = tilesX * tilesY;
    const bytes = tiles * cap * 4;
    // 容量变化时重建 list / cursor 缓冲
    if (this.tlListCap !== cap || !this.tlList || this.tlList.size < bytes) {
      this.tlList?.destroy();
      this.tlList = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.tlListCap = cap;
    }
    if (this.tlCursor.size < tiles * 4) {
      this.tlCursor.destroy();
      this.tlCursor = this.device.createBuffer({ size: tiles * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
    }
    // 重建 bind group（list/cursor 可能换过）
    this.bindTileList = this.device.createBindGroup({
      layout: this.pTileCount.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.tlUniBuf } },
        { binding: 1, resource: { buffer: this.uniBuf } },
        { binding: 2, resource: { buffer: this.projBuf } },
        { binding: 3, resource: { buffer: this.tileCntBuf! } },
        { binding: 4, resource: { buffer: this.tlCursor } },
        { binding: 5, resource: { buffer: this.tlList } },
        { binding: 6, resource: { buffer: this.tlOverflow } },
      ],
    });
    this.device.queue.writeBuffer(this.tlUniBuf, 0, new Uint32Array([w, h, tile, tilesX, tiles, cap, this.activeCount, 0]));
    this.device.queue.writeBuffer(this.tileCntBuf!, 0, new Uint32Array(tiles).fill(0));
    this.device.queue.writeBuffer(this.tlCursor, 0, new Uint32Array(tiles).fill(0));
    this.device.queue.writeBuffer(this.tlOverflow, 0, new Uint32Array(4).fill(0));

    const groups = Math.ceil(this.activeCount / 256);
    const t0 = performance.now();
    const enc = this.device.createCommandEncoder();
    let cp = enc.beginComputePass();
    cp.setPipeline(this.pTileCount); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(groups); cp.end();
    cp = enc.beginComputePass();
    cp.setPipeline(this.pTilePrefix); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(1); cp.end();
    cp = enc.beginComputePass();
    cp.setPipeline(this.pTileFill); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(groups); cp.end();
    enc.copyBufferToBuffer(this.tlOverflow, 0, this.tileRead!, 0, 16);
    enc.copyBufferToBuffer(this.tlCursor, 0, this.tileRead!, 16, Math.min(tiles, 1024) * 4);
    this.device.queue.submit([enc.finish()]);
    await this.tileRead!.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.tileRead!.getMappedRange().slice(0));
    this.tileRead!.unmap();
    const elapsedMs = +(performance.now() - t0).toFixed(2);
    const overflow = a[0];
    let writes = 0;
    for (let i = 4; i < a.length; i += 1) writes += a[i];
    return {
      tile, tiles, cap, writes, overflow,
      fillRatio: +(writes / (tiles * cap)).toFixed(5),
      elapsedMs, bytes,
    };
  }

  /**
   * 紧凑布局 tile 列表（推荐方案）：counts → 偏移 → 单一连续列表。
   * 只清 counts（tiles×4B，约 20KB），不清大缓冲 ⇒ 构建开销应与 pairs 成正比。
   */
  async buildTileListCompact(tile = 16, maxPairs = 4_000_000): Promise<{ tile: number; tiles: number; pairs: number; overflow: number; bytes: number; elapsedMs: number }> {
    const w = this.renderW, h = this.renderH;
    const tilesX = Math.ceil(w / tile), tilesY = Math.ceil(h / tile);
    const tiles = tilesX * tilesY;
    if (!this.tlList || this.tlList.size < maxPairs * 4) {
      this.tlList?.destroy();
      this.tlList = this.device.createBuffer({ size: maxPairs * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.tlListCap = maxPairs;
    }
    this.bindTileList = this.device.createBindGroup({
      layout: this.pTileCount.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.tlUniBuf } },
        { binding: 1, resource: { buffer: this.uniBuf } },
        { binding: 2, resource: { buffer: this.projBuf } },
        { binding: 3, resource: { buffer: this.tileCntBuf! } },
        { binding: 4, resource: { buffer: this.tlCursor } },
        { binding: 5, resource: { buffer: this.tlList } },
        { binding: 6, resource: { buffer: this.tlOverflow } },
      ],
    });
    this.device.queue.writeBuffer(this.tlUniBuf, 0, new Uint32Array([w, h, tile, tilesX, tiles, maxPairs, this.activeCount, maxPairs]));
    this.device.queue.writeBuffer(this.tileCntBuf!, 0, new Uint32Array(tiles).fill(0));
    this.device.queue.writeBuffer(this.tlOverflow, 0, new Uint32Array(4).fill(0));
    const groups = Math.ceil(this.activeCount / 256);
    const t0 = performance.now();
    const enc = this.device.createCommandEncoder();
    let cp = enc.beginComputePass();
    cp.setPipeline(this.pTileCount); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(groups); cp.end();
    cp = enc.beginComputePass();
    cp.setPipeline(this.pTilePrefix); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(1); cp.end();
    cp = enc.beginComputePass();
    cp.setPipeline(this.pTileFillCompact); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(groups);
    cp.end();
    enc.copyBufferToBuffer(this.tlOverflow, 0, this.tileRead!, 0, 16);
    this.device.queue.submit([enc.finish()]);
    await this.tileRead!.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.tileRead!.getMappedRange().slice(0));
    this.tileRead!.unmap();
    return {
      tile, tiles,
      pairs: a[1],
      overflow: a[0],
      bytes: maxPairs * 4,
      elapsedMs: +(performance.now() - t0).toFixed(2),
    };
  }

  /** 基准：单趟链表构建 n 次，返回平均耗时与溢出（MAXT 容量不足的 pair 数） */
  async benchTileLink(tile = 16, maxT = 4, n = 20): Promise<{ tile: number; maxT: number; avgMs: number; overflow: number; bytesNext: number; bytesHead: number }> {
    const w = this.renderW, h = this.renderH;
    const tilesX = Math.ceil(w / tile), tilesY = Math.ceil(h / tile);
    const tiles = tilesX * tilesY;
    const needNext = this.activeCount * maxT * 4;
    if (this.tlNext.size < needNext) {
      this.tlNext.destroy();
      this.tlNext = this.device.createBuffer({ size: needNext, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      this.tlIdxOf.destroy();
      this.tlIdxOf = this.device.createBuffer({ size: needNext, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      // 重建绑定（缓冲变了）
      const layout = this.pTileLink2.getBindGroupLayout(0);
      this.bindTileLink = this.device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.tlUniBuf } },
          { binding: 1, resource: { buffer: this.uniBuf } },
          { binding: 2, resource: { buffer: this.projBuf } },
          { binding: 3, resource: { buffer: this.tileCntBuf! } },
          { binding: 4, resource: { buffer: this.tlCursor } },
          { binding: 5, resource: { buffer: this.tlList } },
          { binding: 6, resource: { buffer: this.tlOverflow } },
          { binding: 7, resource: { buffer: this.tlHead } },
          { binding: 8, resource: { buffer: this.tlNext } },
          { binding: 9, resource: { buffer: this.tlIdxOf } },
        ],
      });
    }
    if (this.tlHead.size < tiles * 4) {
      this.tlHead.destroy();
      this.tlHead = this.device.createBuffer({ size: tiles * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
      const layout = this.pTileLink2.getBindGroupLayout(0);
      this.bindTileLink = this.device.createBindGroup({
        layout,
        entries: [
          { binding: 0, resource: { buffer: this.tlUniBuf } },
          { binding: 1, resource: { buffer: this.uniBuf } },
          { binding: 2, resource: { buffer: this.projBuf } },
          { binding: 3, resource: { buffer: this.tileCntBuf! } },
          { binding: 4, resource: { buffer: this.tlCursor } },
          { binding: 5, resource: { buffer: this.tlList } },
          { binding: 6, resource: { buffer: this.tlOverflow } },
          { binding: 7, resource: { buffer: this.tlHead } },
          { binding: 8, resource: { buffer: this.tlNext } },
          { binding: 9, resource: { buffer: this.tlIdxOf } },
        ],
      });
    }
    this.device.queue.writeBuffer(this.tlUniBuf, 0, new Uint32Array([w, h, tile, tilesX, tiles, maxT, this.activeCount, maxT]));
    const groups = Math.ceil(this.activeCount / 256);
    const zeros = new Uint32Array(tiles).fill(0xffffffff);
    // 每次独立提交（head 必须在每轮前清零；同批写会与使用冲突）
    this.device.queue.writeBuffer(this.tlOverflow, 0, new Uint32Array(4).fill(0));
    const t0 = performance.now();
    for (let k = 0; k < n; k += 1) {
      this.device.queue.writeBuffer(this.tlHead, 0, zeros);
      const enc = this.device.createCommandEncoder();
      const cp = enc.beginComputePass();
      cp.setPipeline(this.pTileLink2);
      cp.setBindGroup(0, this.bindTileLink);
      cp.dispatchWorkgroups(groups);
      cp.end();
      this.device.queue.submit([enc.finish()]);
    }
    await this.device.queue.onSubmittedWorkDone();
    const avgMs = +((performance.now() - t0) / n).toFixed(3);
    await this.tileRead!.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.tileRead!.getMappedRange().slice(0));
    this.tileRead!.unmap();
    return { tile, maxT, avgMs, overflow: a[0], bytesNext: this.tlNext.size, bytesHead: this.tlHead.size };
  }

  /** 基准：同一提交里连续构建 n 次 tile 列表，返回每次的平均 GPU 耗时（避开 mapAsync 抖动） */
  async benchTileBuild(tile = 16, n = 20, maxPairs = 4_000_000): Promise<{ tile: number; n: number; avgMs: number; pairs: number }> {
    const w = this.renderW, h = this.renderH;
    const tilesX = Math.ceil(w / tile), tilesY = Math.ceil(h / tile);
    const tiles = tilesX * tilesY;
    if (!this.tlList || this.tlList.size < maxPairs * 4) {
      this.tlList?.destroy();
      this.tlList = this.device.createBuffer({ size: maxPairs * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    }
    this.bindTileList = this.device.createBindGroup({
      layout: this.pTileCount.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: this.tlUniBuf } },
        { binding: 1, resource: { buffer: this.uniBuf } },
        { binding: 2, resource: { buffer: this.projBuf } },
        { binding: 3, resource: { buffer: this.tileCntBuf! } },
        { binding: 4, resource: { buffer: this.tlCursor } },
        { binding: 5, resource: { buffer: this.tlList } },
        { binding: 6, resource: { buffer: this.tlOverflow } },
      ],
    });
    this.device.queue.writeBuffer(this.tlUniBuf, 0, new Uint32Array([w, h, tile, tilesX, tiles, maxPairs, this.activeCount, maxPairs]));
    const groups = Math.ceil(this.activeCount / 256);
    const enc = this.device.createCommandEncoder();
    for (let k = 0; k < n; k += 1) {
      // 每轮都要清零 counts（20KB）
      enc.clearBuffer?.(this.tileCntBuf!);
      let cp = enc.beginComputePass();
      cp.setPipeline(this.pTileCount); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(groups); cp.end();
      cp = enc.beginComputePass();
      cp.setPipeline(this.pTilePrefix); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(1); cp.end();
      cp = enc.beginComputePass();
      cp.setPipeline(this.pTileFillCompact); cp.setBindGroup(0, this.bindTileList); cp.dispatchWorkgroups(groups); cp.end();
    }
    enc.copyBufferToBuffer(this.tlOverflow, 0, this.tileRead!, 0, 16);
    const t0 = performance.now();
    this.device.queue.submit([enc.finish()]);
    await this.device.queue.onSubmittedWorkDone();
    const avgMs = +((performance.now() - t0) / n).toFixed(3);
    await this.tileRead!.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.tileRead!.getMappedRange().slice(0));
    this.tileRead!.unmap();
    return { tile, n, avgMs, pairs: a[1] };
  }

  /**
   * Tile binning 统计：返回每 tile 的高斯数分布，用于判断"前到后早退"的收益。
   */
  async tileStats(tile = 16): Promise<{ tile: number; tilesX: number; tilesY: number; tiles: number; pairs: number; mean: number; p50: number; p99: number; max: number; pixels: number; overdrawPerPx: number }> {
    const w = this.renderW, h = this.renderH;
    const tilesX = Math.ceil(w / tile), tilesY = Math.ceil(h / tile);
    const tiles = tilesX * tilesY;
    this.device.queue.writeBuffer(this.tileUniBuf!, 0, new Uint32Array([w, h, tile, tilesX]));
    this.device.queue.writeBuffer(this.tileCntBuf!, 0, new Uint32Array(tiles).fill(0));
    const enc = this.device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(this.pTileBin);
    cp.setBindGroup(0, this.bindTileBin);
    cp.dispatchWorkgroups(Math.ceil(this.activeCount / 256));
    cp.end();
    enc.copyBufferToBuffer(this.tileCntBuf!, 0, this.tileRead!, 0, tiles * 4);
    this.device.queue.submit([enc.finish()]);
    await this.tileRead!.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.tileRead!.getMappedRange().slice(0));
    this.tileRead!.unmap();
    let total = 0, max = 0;
    for (let i = 0; i < tiles; i += 1) { const v = a[i]; total += v; if (v > max) max = v; }
    const sorted = Array.from(a.subarray(0, tiles)).sort((x, y) => x - y);
    return {
      tile, tilesX, tilesY, tiles,
      pairs: total,
      mean: +(total / Math.max(1, tiles)).toFixed(1),
      p50: sorted[Math.floor(tiles * 0.5)],
      p99: sorted[Math.floor(tiles * 0.99)],
      max,
      pixels: w * h,
      // 每像素平均"高斯-像素"覆盖次数（≈ 理论 overdraw 上限）
      overdrawPerPx: +((total * tile * tile) / (w * h)).toFixed(2),
    };
  }

  /** 锐利度（平均梯度能量） */
  async sharpness(stride = 4): Promise<{ grad: number; samples: number }> {
    this.device.queue.writeBuffer(this.sharpAcc, 0, new Uint32Array([0, 0]));
    this.device.queue.writeBuffer(this.prBuf, 0, new Uint32Array([this.renderW, this.renderH, stride, 0]));
    const e = this.device.createCommandEncoder();
    const cp = e.beginComputePass();
    cp.setPipeline(this.pSharp);
    cp.setBindGroup(0, this.bindSharp);
    cp.dispatchWorkgroups(Math.ceil(this.renderW / (16 * stride)), Math.ceil(this.renderH / (16 * stride)));
    cp.end();
    e.copyBufferToBuffer(this.sharpAcc, 0, this.sharpRead, 0, 8);
    this.device.queue.submit([e.finish()]);
    await this.sharpRead.mapAsync(GPUMapMode.READ);
    const a = new Uint32Array(this.sharpRead.getMappedRange().slice(0));
    this.sharpRead.unmap();
    return { grad: a[1] ? +(a[0] / 1000 / a[1]).toFixed(5) : 0, samples: a[1] };
  }
}

/** 请求适配器并创建渲染器（返回 null 表示环境不支持 WebGPU） */
export async function createSplatRenderer(
  canvas: HTMLCanvasElement,
  opts: RenderShaderOptions,
  capacity: number,
  useSrgb = false,
  usePresent = true,
): Promise<SplatGpuRenderer | null> {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  // timestamp-query 用于 GPU 分段计时（不支持就降级，不影响渲染）
  const wantTs = adapter.features.has('timestamp-query' as GPUFeatureName);
  const device = await adapter.requestDevice(wantTs ? { requiredFeatures: ['timestamp-query' as GPUFeatureName] } : {});
  return new SplatGpuRenderer(device, canvas, opts, capacity, useSrgb, usePresent);
}

/** 由模型库/场景保存的机位 → 相机帧（含视图矩阵与基向量） */
export function makeCameraFrame(
  eye: [number, number, number],
  target: [number, number, number],
  aspect: number,
  fovDeg: number,
  viewH: number,
): CameraFrame {
  const z = new THREE.Vector3(eye[0] - target[0], eye[1] - target[1], eye[2] - target[2]).normalize();
  const x = new THREE.Vector3(0, 1, 0).cross(z).normalize();
  const y = new THREE.Vector3().crossVectors(z, x);
  const cam = new THREE.PerspectiveCamera(fovDeg, aspect, 0.05, 100);
  cam.position.set(eye[0], eye[1], eye[2]);
  cam.up.copy(y);
  cam.lookAt(new THREE.Vector3(target[0], target[1], target[2]));
  cam.updateMatrixWorld(true);
  const viewProj = new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse);
  const fwd = new THREE.Vector3(-z.x, -z.y, -z.z);
  return {
    view: new Float32Array(viewProj.elements),
    eye,
    right: [x.x, x.y, x.z],
    up: [y.x, y.y, y.z],
    fwd: [fwd.x, fwd.y, fwd.z],
    focal: viewH / (2 * Math.tan((fovDeg * Math.PI) / 180 / 2)),
  };
}
