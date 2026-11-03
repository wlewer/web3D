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
import { WGSL_COMPUTE, WGSL_COUNT, WGSL_OVERDRAW, WGSL_SHARPNESS, buildProjectShader, buildRenderShader, type RenderShaderOptions } from './wgsl';
import type { SplatData } from './bundle';

const BINS = 2048;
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
  capacity: number;
  activeCount = 0;
  /** 成本归因：跳过指定 pass（默认全开） */
  skip: SkipSet = new Set();
  /** GPU 分段耗时（ms）：需要 timestamp-query 特性，未支持时为 null */
  prof: { proj: number; sort: number; render: number; copy: number; total: number } | null = null;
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
  private cntBuf: GPUBuffer;
  private cntRead: GPUBuffer;
  private sharpAcc: GPUBuffer;
  private sharpRead: GPUBuffer;
  private prBuf: GPUBuffer;
  private pKey: GPUComputePipeline;
  private pPrefix: GPUComputePipeline;
  private pScatter: GPUComputePipeline;
  private pRender: GPURenderPipeline;
  private pOverdraw: GPUComputePipeline;
  private bindOverdraw: GPUBindGroup;
  private odBuf: GPUBuffer;
  private odRead: GPUBuffer;
  private odNBuf: GPUBuffer;
  private pProject: GPUComputePipeline;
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
  private uniData = new Float32Array(20);
  private uniDataU32: Uint32Array;
  private camData = new Float32Array(20);

  constructor(
    device: GPUDevice,
    canvas: HTMLCanvasElement,
    opts: RenderShaderOptions,
    capacity: number,
  ) {
    this.device = device;
    this.canvas = canvas;
    this.opts = opts;
    this.capacity = capacity;
    this.uniDataU32 = new Uint32Array(this.uniData.buffer);

    const ctx = canvas.getContext('webgpu');
    if (!ctx) throw new Error('canvas.getContext("webgpu") 失败');
    this.ctx = ctx;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    ctx.configure({
      device, format: this.format, alphaMode: 'premultiplied',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST,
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
    this.sh1Buf = device.createBuffer({ size: cap * 36, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
    this.keyBuf = device.createBuffer({ size: cap * 4, usage: U.STORAGE | U.COPY_SRC });
    this.histBuf = device.createBuffer({ size: BINS * 4, usage: U.STORAGE | U.COPY_DST | U.COPY_SRC });
    this.orderBuf = device.createBuffer({ size: cap * 4, usage: U.STORAGE | U.COPY_SRC });
    // 每颗高斯 3 个 vec4（clip/ellipse/color）打包成一个缓冲（省绑定槽位）
    this.projBuf = device.createBuffer({ size: cap * 48, usage: U.STORAGE });
    this.cntBuf = device.createBuffer({ size: 16, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    this.cntRead = device.createBuffer({ size: 16, usage: U.COPY_DST | U.MAP_READ });
    this.sharpAcc = device.createBuffer({ size: 8, usage: U.STORAGE | U.COPY_SRC | U.COPY_DST });
    this.sharpRead = device.createBuffer({ size: 8, usage: U.COPY_DST | U.MAP_READ });
    this.prBuf = device.createBuffer({ size: 16, usage: U.UNIFORM | U.COPY_DST });

    // ── 管线 ──
    const compMod = device.createShaderModule({ code: WGSL_COMPUTE });
    const projMod = device.createShaderModule({ code: buildProjectShader(opts) });
    const rendMod = device.createShaderModule({ code: buildRenderShader(opts) });
    const countMod = device.createShaderModule({ code: WGSL_COUNT });
    const odMod = device.createShaderModule({ code: WGSL_OVERDRAW });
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
      ],
    });
    this.pProject = device.createComputePipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [this.bglProject] }),
      compute: { module: projMod, entryPoint: 'project' },
    });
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
      ],
    });

    const cLayout = device.createPipelineLayout({ bindGroupLayouts: [this.bglCompute] });
    this.pKey = device.createComputePipeline({ layout: cLayout, compute: { module: compMod, entryPoint: 'keygen' } });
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
      primitive: { topology: 'triangle-list' },
    });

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
    this.prof = { proj: 0, sort: 0, render: 0, copy: 0, total: 0 };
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
    if (data.sh1) this.device.queue.writeBuffer(this.sh1Buf, 0, data.sh1.subarray(0, n * 9));
    this.activeCount = n;
    this.stats.splats = n;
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
    this.device.queue.writeBuffer(this.histBuf, 0, new Uint32Array(BINS));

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

    // 3) 排序
    cp = enc.beginComputePass();
    if (!this.skip.has('sort')) {
    cp.setPipeline(this.pKey);
    cp.setBindGroup(0, this.bindCompute);
    cp.dispatchWorkgroups(groups);
    cp.end();
    if (!this.skip.has('sort')) {
    cp = enc.beginComputePass();
    cp.setPipeline(this.pPrefix);
    cp.setBindGroup(0, this.bindCompute);
    cp.dispatchWorkgroups(1);
    cp.end();
    }
    cp = enc.beginComputePass();
    cp.setPipeline(this.pScatter);
    cp.setBindGroup(0, this.bindCompute);
    cp.dispatchWorkgroups(groups);
    }
    cp.end();

    ts(2);

    // 4) 绘制（实例数 = 数据量；不可见的高斯在顶点阶段被丢弃）
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: this.offTex.createView(), clearValue: CLEAR, loadOp: 'clear', storeOp: 'store' }],
    });
    if (!this.skip.has('render')) {
      pass.setPipeline(this.pRender);
      pass.setBindGroup(0, this.bindRender);
      pass.draw(6, n);
    }
    pass.end();
    ts(3);
    enc.copyTextureToTexture({ texture: this.offTex }, { texture: this.ctx.getCurrentTexture() }, [this.canvas.width, this.canvas.height]);
    ts(4);
    if (this.querySet && this.queryBuf && this.queryRead) {
      enc.resolveQuerySet(this.querySet, 0, 5, this.queryBuf, 0);
      enc.copyBufferToBuffer(this.queryBuf, 0, this.queryRead, 0, 40);
    }
    this.device.queue.submit([enc.finish()]);
    // 每 30 帧读一次 GPU 分段耗时
    if (this.querySet && this.queryRead && this.prof && this.stats.frames % 30 === 29) {
      const rb = this.queryRead;
      rb.mapAsync(GPUMapMode.READ).then(() => {
        const t = new BigUint64Array(rb.getMappedRange().slice(0));
        const ms = (a: number, b: number) => Number(t[b] - t[a]) / 1e6;
        this.prof = { proj: +ms(0, 1).toFixed(2), sort: +ms(1, 2).toFixed(2), render: +ms(2, 3).toFixed(2), copy: +ms(3, 4).toFixed(2), total: +ms(0, 4).toFixed(2) };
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
): Promise<SplatGpuRenderer | null> {
  if (!navigator.gpu) return null;
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) return null;
  // timestamp-query 用于 GPU 分段计时（不支持就降级，不影响渲染）
  const wantTs = adapter.features.has('timestamp-query' as GPUFeatureName);
  const device = await adapter.requestDevice(wantTs ? { requiredFeatures: ['timestamp-query' as GPUFeatureName] } : {});
  return new SplatGpuRenderer(device, canvas, opts, capacity);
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
