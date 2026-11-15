import js from '@eslint/js'
import globals from 'globals'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import tseslint from 'typescript-eslint'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  // tmp/ 是本地打包/抓取产物（如 ai-bundle-check.mjs），不是源码，扫它只会引入
  // 「规则定义未找到」之类的噪音（残留 disable 注释引用不存在的规则）
  globalIgnores(['dist', 'tmp']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
  },
  /**
   * ── 渐进式棘轮（方案无关的遗留债务）──────────────────────────────────
   * 实测（§15.1z-39/40）：全仓曾有 1900+ 条 error，主要是 no-explicit-any(1255) 等，
   * 且 `any → unknown` 无法机械替换（逐文件试验成功率仅 4/10，全仓需 12+ 小时且仍有语义风险）。
   * 因此把这几条**历史遗留规则**在全局降级为 warn（仍可见、仍计数、只减不增，见 warning 预算），
   * 而**方案自有代码**在下方覆盖回 error —— 由 scripts/verify-lint-clean.mjs 强制。
   */
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/immutability': 'warn',
      'react-refresh/only-export-components': 'warn',
      '@typescript-eslint/no-unused-vars': 'warn',
      // 以下均为"风格/建议类"，降级为 warn 并纳入 warning 预算（只减不增）
      'no-empty': 'warn',
      'react-hooks/static-components': 'warn',
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/purity': 'warn',
      'react-hooks/use-memo': 'warn',
      'react-hooks/globals': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn',
      'prefer-const': 'warn',
      'no-irregular-whitespace': 'warn',
      '@typescript-eslint/no-unused-expressions': 'warn',
      'no-case-declarations': 'warn',
      'no-misleading-character-class': 'warn',
    },
  },
  /**
   * ── 方案自有代码：严格（error）────────────────────────────────────────
   * 这些是 3DGS 按需可视范围渲染的核心实现与实验台，必须零错误。
   */
  {
    files: ['src/vrlab/**/*.{ts,tsx}', 'src/labs/**/*.{ts,tsx}', 'src/App.tsx'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'react-hooks/refs': 'error',
      'react-hooks/set-state-in-effect': 'error',
      'react-hooks/immutability': 'error',
      'react-refresh/only-export-components': 'error',
      '@typescript-eslint/no-unused-vars': 'error',
    },
  },
])
