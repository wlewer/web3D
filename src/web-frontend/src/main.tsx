import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { applyServerEndpoint } from './utils/apiConfig'
import { installErrorReporter } from './core/errors/errorReporter'

// 全局运行时异常采集：白屏/组件报错/未捕获 Promise → 后端 /system/errors/report
// （失败静默，绝不影响页面；详见 core/errors/errorReporter.ts）
installErrorReporter()

// 启动前先从后端动态拉取 api_base_url（后台设置的访问地址），
// 拉取失败/探活不通过会自动回退同源代理，不影响渲染。
applyServerEndpoint().finally(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
})
