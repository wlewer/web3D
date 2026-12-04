import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { message } from 'antd'
import './index.css'
import App from './App.tsx'
import { applyServerEndpoint } from './utils/apiConfig'
import { installErrorReporter } from './core/errors/errorReporter'
import { startGlRecovery } from './core/glRecovery'

// ★ 2026-11-22 全局 message 下移：默认 top:8px 的提示条直接盖住顶栏操作区
//  （用户实测"请点在模型表面上…"把发布/预览按钮挡住）。64px = 顶栏高度之下。
message.config({ top: 64, maxCount: 3 })

// 全局运行时异常采集：白屏/组件报错/未捕获 Promise → 后端 /system/errors/report
// （失败静默，绝不影响页面；详见 core/errors/errorReporter.ts）
installErrorReporter()

// 显卡驱动重置（TDR）自愈：WebGL 上下文丢失 → 3s 内未恢复则整页重载一次（保留 GPU，不降级）
startGlRecovery()

// 启动前先从后端动态拉取 api_base_url（后台设置的访问地址），
// 拉取失败/探活不通过会自动回退同源代理，不影响渲染。
applyServerEndpoint().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
