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
import { WGSL_COMPUTE, WGSL_COUNT, WGSL_OVERDRAW, buildPresentShader, WGSL_SHARPNESS, buildProjectShader, buildRenderShader, type RenderShaderOptions } from './wgsl';
import type { SplatData } from './bundle';

const BINS = 32768; // 深度桶数（越多越确定，同桶混合噪点越少）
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
  prof: { proj: number; prefix: number; scatter: number; sort: number; render: number; copy: number; total: number } | null = null;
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
  private pOverdraw: GPUComputePipeline;
  private bindOverdraw: GPUBindGroup;
  private odBuf: GPUBuffer;
  private odRead: GPUBuffer;
  private odNBuf: GPUBuffer;
  private pPresent!: GPURenderPipeline;
  private rbBuf: GPUBuffer | null = null;
  /** 呈现目标（锐化/sRGB 之后），用于测量与后续后处理 */
  private postTex: GPUTexture | null = null;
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
  private zeroHist = new Uint32Array(BINS); // 复用，避免每帧分配（GC 抖动会让帧率出现长停顿）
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
      size: [canvas.width, canvas.height, 1],
      format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.offTex = device.createTexture({
      size: [canvas.width, canvas.height], format: this.format,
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
    this.histBuf = device.createBuffer({ size: BINS * 4, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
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

    const compCode = WGSL_COMPUTE.replace('__SEQSCAT__', opts.seqScatter ? 'true' : 'false');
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

    // 输出色彩管线（sRGB 编码）
    {
      const presMod = device.createShaderModule({ code: buildPresentShader({ sharpen: opts.sharpen ?? 0, encodeSrgb: opts.encodeSrgb ?? false, texel: [1 / Math.max(2, canvas.width), 1 / Math.max(2, canvas.height)] }) });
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
    this.prof = { proj: 0, prefix: 0, scatter: 0, sort: 0, render: 0, copy: 0, total: 0 };
    return true;
  }

  /** 重建离屏纹理（画布尺寸变化时） */
  resize(): void {
    this.offTex.destroy();
    this.offTex = this.device.createTexture({
      size: [this.canvas.width, this.canvas.height], format: this.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
    });
    const texView = this.offTex.createView();
    if (this.pPresent) {
      // 离屏纹理重建后，present 绑定组也要重建
      const bgl = (this.pPresent as unknown as { _bgl?: GPUBindGroupLayout })._bgl;
      void bgl;
      if (!this.postTex || this.postTex.width !== this.canvas.width || this.postTex.height !== this.canvas.height) {
      this.postTex?.destroy();
      this.postTex = this.device.createTexture({
        size: [this.canvas.width, this.canvas.height, 1],
        format: this.format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC | GPUTextureUsage.TEXTURE_BINDING,
      });
    }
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
      this.canvas.width, this.canvas.height, cam.focal, 0,
      cam.eye[0], cam.eye[1], cam.eye[2], 0,
    ]);
    this.device.queue.writeBuffer(this.camBuf, 0, this.camData);

    const t0 = performance.now();
    const enc = this.device.createCommandEncoder();
    this.device.queue.writeBuffer(this.histBuf, 0, this.zeroHist);

    const groups = Math.ceil(n / 256);
    const encTs = enc as unknown as { writeTimestamp: (q: GPUQuerySet, i: number) => void };
    const ts = (i: number) => { if (this.querySet) encTs.writeTimestamp(this.querySet, i); };
    ts(0);

    // 1) 投影（每颗只算一次 EWA）
    let cp = enc.beginComputePass();
    if (!this.skip.has('proj')) {
      cp.setPipeline(this.pProject);
      cp.setBindGroup(0, this.bindProject);
      cp.dispatchWorkgroups(groups);
    }
    cp.end();

    ts(1);

    // 3) 排序（若关闭 fuse，则先补一趟独立 keygen）
    if (!this.skip.has('sort')) {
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
      enc.resolveQuerySet(this.querySet, 0, 6, this.queryBuf, 0);
      enc.copyBufferToBuffer(this.queryBuf, 0, this.queryRead, 0, 48);
    }
    this.device.queue.submit([enc.finish()]);
    // 每 30 帧读一次 GPU 分段耗时
    if (this.querySet && this.queryRead && this.prof && this.stats.frames % 30 === 29) {
      const rb = this.queryRead;
      rb.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigUint64Array(rb.getMappedRange().slice(0));
        const ms = (a: number, b: number) => Number(t[b] - t[a]) / 1e6;
        this.prof = { proj: +ms(0, 1).toFixed(2), prefix: +ms(1, 5).toFixed(2), scatter: +ms(5, 2).toFixed(2), sort: +ms(1, 2).toFixed(2), render: +ms(2, 3).toFixed(2), copy: +ms(3, 4).toFixed(2), total: +ms(0, 4).toFixed(2) };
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
    const screenPx = this.canvas.width * this.canvas.height;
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
    const w = this.canvas.width, h = this.canvas.height;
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
    let buf = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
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
    this.device.queue.writeBuffer(this.prBuf, 0, new Uint32Array([this.canvas.width, this.canvas.height, stride, 0]));
    const e = this.device.createCommandEncoder();
    const cp = e.beginComputePass();
    cp.setPipeline(this.pCount);
    cp.setBindGroup(0, this.bindCount);
    cp.dispatchWorkgroups(Math.ceil(this.canvas.width / (16 * stride)), Math.ceil(this.canvas.height / (16 * stride)));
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

  /** 锐利度（平均梯度能量） */
  async sharpness(stride = 4): Promise<{ grad: number; samples: number }> {
    this.device.queue.writeBuffer(this.sharpAcc, 0, new Uint32Array([0, 0]));
    this.device.queue.writeBuffer(this.prBuf, 0, new Uint32Array([this.canvas.width, this.canvas.height, stride, 0]));
    const e = this.device.createCommandEncoder();
    const cp = e.beginComputePass();
    cp.setPipeline(this.pSharp);
    cp.setBindGroup(0, this.bindSharp);
    cp.dispatchWorkgroups(Math.ceil(this.canvas.width / (16 * stride)), Math.ceil(this.canvas.height / (16 * stride)));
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
