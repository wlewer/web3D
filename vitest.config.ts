import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * ★ 仓库根 vitest 配置（2026-09-17 首建；2026-09-24 发现被清理后重建——勿删！）。
 *
 * 为什么必须有它：从仓库根跑 `node node_modules/vitest/vitest.mjs run <path>` 时，
 * vitest 只加载 **cwd 下的配置文件**。没有本文件 → `src/web-frontend/vitest.config.ts`
 * 里的 `@/xxx` 别名全部不生效，任何 import `@/...` 的测试都会
 * `Failed to load url @/utils/cameraParams` —— 曾被长期误判为「预存失败」。
 *
 * ★ 双副本铁律：resolve.alias 改动必须与 `src/web-frontend/vitest.config.ts` 同步。
 */
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const fe = (p: string) => r(`./src/web-frontend/${p}`);

export default defineConfig({
  resolve: {
    dedupe: ['three'],
    alias: {
      '@': fe('src'),
      '@/showcase': fe('src/showcase'),
      '@/admin': fe('src/admin'),
      '@/admin/core': fe('src/admin/core'),
      '@/admin/shared': fe('src/admin/shared'),
      '@/admin/modules': fe('src/admin/modules'),
      // ★ Monorepo：依赖 hoist 到根 node_modules
      'three/addons': r('./node_modules/three/examples/jsm'),
      three: r('./node_modules/three'),
      threepipe: r('./node_modules/threepipe/dist/index.mjs'),
    },
  },
  test: {
    environment: 'node',
    globals: true,
    include: ['src/web-frontend/src/**/*.{test,spec}.{ts,tsx}'],
    /** 与 web-frontend 配置一致：App.test.tsx 冷启动 transform 可达 200s+，别把「慢」误判成「坏」 */
    testTimeout: 120000,
  },
});
