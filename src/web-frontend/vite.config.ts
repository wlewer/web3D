import { defineConfig } from 'vite'
// @ts-ignore 本地 dev 插件为 .mjs（无类型声明），仅 dev 生效
import { devlogPlugin } from './scripts/vite-plugin-devlog.mjs'
// @ts-ignore 本地 dev 插件为 .mjs（无类型声明），仅 dev 生效
import { hmrGuardPlugin } from '../../scripts/vite-plugin-hmr-guard.mjs'
import react from '@vitejs/plugin-react'
import path from 'path'

// https://vite.dev/config/
// ★ 2026-11-12 稳定性开关：多人同时改代码时，HMR 会把"半成品模块"推给浏览器，
//   Fast Refresh 反复重试 + 内存上涨 → 渲染进程被回收（RESULT_CODE_KILLED）。
//   用 `VITE_NO_HMR=1 npm run dev` 启动 = 关闭 HMR，改文件整页刷新（慢一点，但不会崩）。
const NO_HMR = process.env.VITE_NO_HMR === '1'

export default defineConfig({
  // GitHub Pages 部署需要设置 base 路径
  base: process.env.NODE_ENV === 'production' ? '/web3D/' : '/',
  // 🔴 把 Vite 预构建缓存从默认的 node_modules/.vite 重定向到专属目录。
  //   原因：原路径 src/web-frontend/node_modules/.vite 会被误判为「子目录依赖」，
  //   实际只是 Vite 运行缓存（非 npm 依赖，根 node_modules 已 hoist 全部依赖）。
  //   重定向到 .vite-cache（不在 node_modules 下）后，目录名清晰表达「缓存」语义，
  //   且已在根 .gitignore 忽略，彻底避免再生时被误判为依赖目录。
  cacheDir: '.vite-cache',

  // ★ es2020 确保 WebGL2 / WASM / BigInt 兼容
  build: {
    target: 'es2020',
    rollupOptions: {
      output: {
        // ★ manualChunks 用函数形式（兼容 Vite 6 + rolldown）
        manualChunks(id: string): string {
          if (id.includes('/showcase/')) return 'showcase';
          if (id.includes('/sparkjsdev/spark')) return 'spark-engine';
          if (id.includes('/manycore/aholo-viewer')) return 'aholo-engine';
          // ★ 实验台独立分包（2026-10-30）：labs/registry + vrlab/* 都是 `lazy()` 入口，
          //   但默认 manualChunks 返回 '' 会把它们并进 index 主包（实测 13MB 主包里就含 VRLab 代码）。
          //   单独切出后：实验台代码**不下载、不进首屏**，且后续新增实验台自动共享该分包。
          if (id.includes('/src/labs/') || id.includes('/src/vrlab/')) return 'labs';
          return '';
        },
      },
    },
  },
  plugins: [
    devlogPlugin(),   // 真机访问日志 + 遥测（写 .devlog/*.jsonl）
    hmrGuardPlugin(), // ★ HMR 半成品模块自愈 + 渲染进程内存护栏（只在 dev）
    react(),
  ],
  // ★ dev 预构建：把巨依赖一次性编译成单 chunk，大幅缩短首屏模块解析时间。
  // 仅影响 dev 启动速度，不改动运行期渲染逻辑（模型/引擎走 getEngineBase 直连 :8000）。
  optimizeDeps: {
    include: [
      'three',
      'threepipe',
      '@react-three/fiber',
      '@react-three/drei',
      'playcanvas',
      '@playcanvas/splat-transform',
    ],
    // 排除本地源码分包（spark/aholo 是 manualChunks 路径分包，非 npm 包，预构建无效）
    exclude: ['@showcase/sparkjsdev/spark', '@manycore/aholo-viewer'],
  },
  resolve: {
    dedupe: ['three'],
    alias: {
      '@': path.resolve(__dirname, './src'),
      '@/showcase': path.resolve(__dirname, './src/showcase'),
      '@/admin': path.resolve(__dirname, './src/admin'),
      '@/admin/core': path.resolve(__dirname, './src/admin/core'),
      '@/admin/shared': path.resolve(__dirname, './src/admin/shared'),
      '@/admin/modules': path.resolve(__dirname, './src/admin/modules'),
      // ★ 优先匹配 three/addons/* 再匹配 three，避免别名覆盖 package.json exports 映射
      // ★ Monorepo: 依赖已 hoist 到根 node_modules，alias 指向根（../.. = web3D/）
      'three/addons': path.resolve(__dirname, '../../node_modules/three/examples/jsm'),
      // ★ 强制所有包解析到同一个 three 实例，防止 threepipe/@react-three/drei 各引入一份
      'three': path.resolve(__dirname, '../../node_modules/three'),
      // threepipe dist 版本自带 three.js 依赖，避免与项目 three@0.180 冲突
      'threepipe': path.resolve(__dirname, '../../node_modules/threepipe/dist/index.mjs'),
    },
  },
  server: {
    port: 5173,
    // ★ 2026-10-27（用户定稿）：5173 是固定端口，禁漂移。冲突时由 predev 钩子
    //   （scripts/clear-port-5173.mjs，见 package.json "predev"）自动清障——
    //   杀掉占用 5173 的第三方进程（如 WPS 云服务 wpscloudsvr.exe）后再启动。
    //   strictPort:true = 占用未清干净时宁可报错也不顺延端口（保证地址恒定）。
    //   手机端预览固定 8099（start-preview.bat + adb reverse），Capacitor 壳走设备自身
    //   localhost，与 PC 的 5173/8000 互不相干，无任何冲突。
    strictPort: true,
    // 见上：VITE_NO_HMR=1 时关闭 HMR（仅 dev；生产构建无关）
    hmr: NO_HMR ? false : undefined,
    // ★ host: true 允许同一局域网手机访问开发服务器（如 http://192.168.1.4:5173）
    host: true,
    // ★ 2026-11-12：大体积素材目录不进 watcher。
    //   实测 Vite 进程曾涨到 869MB（public/vrlab-* 近 800MB 被 watch），
    //   内存压力叠加浏览器多标签会把 DevTools/渲染进程顶崩（RESULT_CODE_KILLED）。
    //   这些是素材/产物，改它们只需手动刷新，不需要 HMR。
    watch: {
      ignored: [
        '**/public/vrlab-sog/**',
        '**/public/vrlab-tiles/**',
        '**/public/vrlab-assets/**',
        '**/public/models/**',
        '**/public/panoramas/**',
        '**/public/supersplat/**',
        '**/public/vendor/**',
        '**/tests/out/**',
        '**/scripts/.logs/**',
        '**/*.log',
      ],
    },
    proxy: {
      // 代理API请求到后端
      // ★ ws: true 必需——实时数据源/看板走 /api/v1/dashboard/ws（WebSocket），
      //   默认 http-proxy 不代理 Upgrade 请求，不加此项则开发环境 WS 永远连不上
      //   （表现为 wsPlugin 等 4s 超时后降级 mock，很容易被误判为「后端没实现」）。
      '/api': {
        target: 'http://localhost:8000',
        changeOrigin: true,
        ws: true,
      },
      // 代理静态文件到后端
      // ★ 例外：
      //   - /app/streamed-sog/ 由 React 内部路由渲染（SogLabView 网格布局），
      //   - /app/supersplat/ 由 React 内部路由渲染（SplatEditorPage 模型库编辑器），
      //   刷新时都不能被代理到后端独立全屏静态页。bypass 让 Vite SPA fallback 接管。
      //   ★ 注意：仅 bypass 顶层 /app/supersplat（编辑器容器路由），
      //     其余 /app/supersplat/ 下面的子资源仍走代理（后端静态引擎本体）。
      '/app': {
        target: 'http://localhost:8000',
        changeOrigin: true,
        bypass(req) {
          const url = req.url || '';
          // 顶层编辑器容器路由（不带后缀子路径）：交给 React SPA 渲染 SplatEditorPage
          // 例如 /app/supersplat、/app/supersplat/、?load=... 等查询参数
          if (url.startsWith('/app/streamed-sog')) {
            return '/';
          }
          if (url === '/app/supersplat' || url === '/app/supersplat/' ||
              url.startsWith('/app/supersplat?')) {
            return '/';
          }
          // 其余 /app/supersplat/... 子资源（index.html/index.js 等）继续代理到后端
          return undefined;
        },
      },
      // 代理生成模型文件到后端
      '/generation-models': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // 代理静态模型文件（根目录 models/）到后端
      '/static-models': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // 代理 SuperSplat 下载模型文件到后端
      '/supersplat-models': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
      // ★ 代理 /models/ 到后端的 /static-models/（兼容旧路径 + 兜底）
      '/models': {
        target: 'http://localhost:8000',
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/models/, '/static-models'),
      },
      // ★ 代理 /static/ 到后端（previews 缩略图等静态资源）
      '/static': {
        target: 'http://localhost:8000',
        changeOrigin: true,
      },
    },
  },
})
