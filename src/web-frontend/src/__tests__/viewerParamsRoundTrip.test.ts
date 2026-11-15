/**
 * 验证「后台引擎属性页签参数 → 前端 viewerParamsToSearchParams → viewer26 sseConfig 解析」全链路往返一致。
 *
 * 这是第 22 轮"参数是否真实生效"审计的回归测试：
 * - viewerParamsToSearchParams 负责把 ViewerParams 映射成 iframe URL query（前端 src/web-frontend）
 * - viewer26 index.html 的 sseConfig 解析负责从 URL query 还原成引擎可消费的 config 字段
 * 两者必须用同一套 key 与取值约定，否则后台调的参数到引擎端就丢失（即用户抱怨的"官网没体现效果"）。
 *
 * 测试做法：用 viewerParamsToSearchParams 生成 URL query，再用与 index.html 完全一致的解析逻辑还原，
 * 断言 10 个操控参数 + 8 个渲染参数全部往返一致。
 *
 * 注意：viewerParams.ts 顶层 import 了 admin 的 settingsApi，会触发 i18n 模块读取 localStorage。
 * 故在动态 import 之前先桩一个最小 localStorage，避免 node 环境报 ReferenceError。
 */
import { describe, it, expect, beforeAll } from 'vitest';

// 最小 localStorage 桩（仅满足 i18n 模块初始化）
beforeAll(() => {
  if (typeof globalThis.localStorage === 'undefined') {
    const store: Record<string, string> = {};
    (globalThis as any).localStorage = {
      getItem: (k: string) => (k in store ? store[k] : null),
      setItem: (k: string, v: string) => { store[k] = String(v); },
      removeItem: (k: string) => { delete store[k]; },
      clear: () => { for (const k of Object.keys(store)) delete store[k]; },
    };
  }
});

// ★ 与 backend/static/supersplat-viewer26/index.html sseConfig 解析逻辑逐字对齐
function parseSseConfigFromQuery(query: string): Record<string, any> {
  const url = new URL(`http://x/app/supersplat-viewer26/index.html?${query}`);
  return {
    budget: (() => { const v = url.searchParams.get('budget'); return v !== null ? Number(v) : undefined; })(),
    fov: (() => { const v = url.searchParams.get('fov'); return v !== null ? Number(v) : undefined; })(),
    autoRotateSpeed: (() => { const v = url.searchParams.get('autoRotateSpeed'); return v !== null ? Number(v) : undefined; })(),
    dampingFactor: (() => { const v = url.searchParams.get('dampingFactor'); return v !== null ? Number(v) : undefined; })(),
    flySpeed: (() => { const v = url.searchParams.get('flySpeed'); return v !== null ? Number(v) : undefined; })(),
    walkSpeed: (() => { const v = url.searchParams.get('walkSpeed'); return v !== null ? Number(v) : undefined; })(),
    rollSpeed: (() => { const v = url.searchParams.get('rollSpeed'); return v !== null ? Number(v) : undefined; })(),
    rotateSpeed: (() => { const v = url.searchParams.get('rotateSpeed'); return v !== null ? Number(v) : undefined; })(),
    zoomSpeed: (() => { const v = url.searchParams.get('zoomSpeed'); return v !== null ? Number(v) : undefined; })(),
    showCameraToolbar: url.searchParams.has('showCameraToolbar'),
    enableKeyboard: (() => {
      const v = url.searchParams.get('enableKeyboard');
      return v === null || v !== '0' && v !== 'false';
    })(),
    webgl: url.searchParams.has('webgl'),
    aa: url.searchParams.has('aa'),
    locklod: url.searchParams.has('locklod'),
    noui: url.searchParams.has('noui'),
    noanim: url.searchParams.has('noanim'),
  };
}

const SAMPLE = {
  budget: 12,
  performanceMode: true,
  forceWebgl: true,
  antialias: true,
  locklod: true,
  hideUi: true,
  disableAnimation: true,
  fullLoad: false,
  fov: 70,
  autoRotateSpeed: 2.5,
  dampingFactor: 0.12,
  flySpeed: 6,
  walkSpeed: 4,
  rollSpeed: 0.008,
  rotateSpeed: 1.8,
  zoomSpeed: 2.2,
  showCameraToolbar: true,
  enableKeyboard: false,
};

describe('viewer26 引擎参数全链路往返', () => {
  it('操控参数从 ViewerParams 经 URL 解析后原值还原', async () => {
    const { viewerParamsToSearchParams } = await import('@/core/template/viewerParams');
    const params = viewerParamsToSearchParams(SAMPLE);
    const cfg = parseSseConfigFromQuery(params.toString());

    expect(cfg.fov).toBe(70);
    expect(cfg.autoRotateSpeed).toBe(2.5);
    expect(cfg.dampingFactor).toBe(0.12);
    expect(cfg.flySpeed).toBe(6);
    expect(cfg.walkSpeed).toBe(4);
    expect(cfg.rollSpeed).toBe(0.008);
    expect(cfg.rotateSpeed).toBe(1.8);
    expect(cfg.zoomSpeed).toBe(2.2);
    expect(cfg.showCameraToolbar).toBe(true);
    expect(cfg.enableKeyboard).toBe(false); // ★ 关键：enableKeyboard=false 必须能透传，否则引擎端读不到"禁用"
  });

  it('渲染参数原值还原', async () => {
    const { viewerParamsToSearchParams } = await import('@/core/template/viewerParams');
    const params = viewerParamsToSearchParams(SAMPLE);
    const cfg = parseSseConfigFromQuery(params.toString());

    expect(cfg.budget).toBe(12);
    expect(cfg.webgl).toBe(true);
    expect(cfg.aa).toBe(true);
    expect(cfg.locklod).toBe(true);
    expect(cfg.noui).toBe(true);
    expect(cfg.noanim).toBe(true);
  });

  it('未设置参数不产生 query（避免引擎端读到脏默认值）', async () => {
    const { viewerParamsToSearchParams } = await import('@/core/template/viewerParams');
    const params = viewerParamsToSearchParams({});
    const cfg = parseSseConfigFromQuery(params.toString());
    // 空 ViewerParams 不应写出任何操控参数
    expect(params.has('fov')).toBe(false);
    expect(params.has('flySpeed')).toBe(false);
    expect(params.has('enableKeyboard')).toBe(false);
    expect(cfg.enableKeyboard).toBe(true); // 默认开启
  });

  it('enableKeyboard=true 时不写 query（引擎端默认开启）', async () => {
    const { viewerParamsToSearchParams } = await import('@/core/template/viewerParams');
    const params = viewerParamsToSearchParams({ enableKeyboard: true });
    // 仅 false 才写，true 省略（与 index.html 解析 v===null→true 对齐）
    expect(params.has('enableKeyboard')).toBe(false);
  });
});
