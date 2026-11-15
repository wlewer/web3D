// @vitest-environment jsdom
/**
 * 「App 整体可导入」守卫测试。
 *
 * ★ 价值：动态 import App.tsx 会连带加载全部页面与 three / echarts 等巨依赖，
 *   能拦截两类致命问题 ——
 *     ① 导入期崩溃（模块顶层访问浏览器 API、语法/解析错误）；
 *     ② **运行时循环依赖**（第 10 轮血案：editorStore→schema→renderer→store 闭环）。
 *   这是改动标注/渲染链路后最重要的一道回归防线，务必保持通过。
 *
 * ★ 为什么必须 jsdom：src/admin/core/providers/i18nProvider.ts 在**模块顶层**
 *   直接读 localStorage，node 环境会 ReferenceError。此处改用 jsdom 适配，
 *   不去改产品代码（避免影响真实运行行为）。
 *
 * ★ 为什么需要长超时：见 vitest.config.ts 的 testTimeout（冷启动 transform 远超 5s）。
 */
import { describe, it, expect } from 'vitest';

describe('App Component', () => {
  it('should be importable without errors', async () => {
    const module = await import('../App');
    expect(module.default).toBeDefined();
    expect(typeof module.default).toBe('function');
  });
});
