import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * ⚠ 本文件是**独立配置**，不会自动继承 vite.config.ts。
 * 因此 resolve.alias / dedupe 必须在此复写一份，否则任何使用 `@/xxx` 别名的模块
 * （如 src/pages/Editor/SparkEditor.tsx）在测试里都会解析失败，
 * 表现为 `Failed to load url @/shared/message` 或 import 超时。
 *
 * ★ 双副本同步铁律（与 backend/nginx compose 同一条规矩）：
 *   改 vite.config.ts 的 resolve.alias 时，**必须同步改这里**，否则测试与构建行为分叉。
 *
 * ★ 用 fileURLToPath(import.meta.url) 而非 __dirname：
 *   根 package.json 为 "type": "module"，ESM 下没有 __dirname。
 */
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    dedupe: ['three'],
    alias: {
      '@': r('./src'),
      '@/showcase': r('./src/showcase'),
      '@/admin': r('./src/admin'),
      '@/admin/core': r('./src/admin/core'),
      '@/admin/shared': r('./src/admin/shared'),
      '@/admin/modules': r('./src/admin/modules'),
      'three/addons': r('../../node_modules/three/examples/jsm'),
      three: r('../../node_modules/three'),
      threepipe: r('../../node_modules/threepipe/dist/index.mjs'),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/**/*.{test,spec}.{ts,tsx}'],
    /**
     * ★ App.test.tsx 是「整体可导入」守卫：它动态 import App.tsx，
     *   会连带加载 three / echarts / 全部页面，冷启动 transform 远超默认 5s。
     *   这条测试的价值在于**拦截导入期崩溃与循环依赖**（第 10 轮血案），
     *   给它足够超时，别让「慢」被误判成「坏」。
     *   ★ 2026-09-13 上调 120s：机器高负载时 collect 阶段可达 200s+，60s 会偶发超时
     *     （表现为 "Test timed out"，非断言失败）——超时值要压过最坏环境而非平均环境。
     */
    testTimeout: 120000,
  },
});
