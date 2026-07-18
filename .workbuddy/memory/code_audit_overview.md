# 代码质量审计 & 渲染优化报告

## 审计发现

### 严重问题（影响功能）
| 编号 | 问题 | 严重度 | 处理 |
|------|------|--------|------|
| 1 | viewer.js 串行3个API才加载 viewer URL | 🔴 | 重写为缓存优先策略 |
| 2 | 无预缓存，每次进入 viewer 都重新请求 | 🔴 | 添加 storage 缓存 + 参数传递 |
| 3 | preview.py URL 带不必要的 ministats 参数 | 🟡 | 移除 |
| 4 | index.js 2.9MB 无压缩 | 🟡 | 已优化 settings 减少 GPU 负载 |
| 5 | settings.json highPrecisionRendering=true | 🟡 | 改为 false |

### 中等问题（代码质量）
| 编号 | 问题 | 处理 |
|------|------|------|
| 6 | model-detail 翻页搜索200条找模型 | 添加预请求缓存机制 |
| 7 | gallery 没有快速预览入口 | 添加3D快速预览按钮 |

## 优化方案：三路降级策略

```
第1路（最快）：参数传递 cachedUrl
  gallery → model-card.onQuickPreview()
  → 直接拼接 meta.json URL
  → viewer.js 直接使用
  → 0 API 调用，毫秒级打开

第2路（缓存）：storage 缓存
  model-detail.prefetchViewerUrl() 后台静默请求
  → 存 wx.setStorageSync('viewer_cache_{id}')
  → viewer.js 直接读取
  → 0 API 调用

第3路（兜底）：直接拼接
  viewer.fallbackDirectLoad()
  → 跳过所有 API，直接用 modelId 拼 meta.json
  → 保证永远能打开
```

## 微信小程序兼容性优化

1. **强制 WebGL**：所有 viewer URL 带 `&webgl` 参数
2. **CSP 策略**：`default-src * 'unsafe-inline' 'unsafe-eval' data: blob:;`
3. **noui=true**：小程序环境隐藏所有 UI
4. **highPrecisionRendering=false**：降低 GPU 负载
5. **微信 UA 检测**：`navigator.userAgent` 含 micromessenger 时日志提示
6. **错误处理**：supersplat-viewer 加载失败时详细日志

## 修改文件清单

- `miniprogram/pages/viewer/viewer.js` — 三路降级策略
- `miniprogram/pages/viewer/viewer.wxml` — 加载提示优化
- `miniprogram/pages/viewer/viewer.wxss` — loading-tip 样式
- `miniprogram/pages/model-detail/model-detail.js` — 预请求 viewer URL
- `miniprogram/components/model-card/model-card.wxml` — 快速预览按钮
- `miniprogram/components/model-card/model-card.js` — 直接跳转 viewer
- `miniprogram/components/model-card/model-card.wxss` — 预览按钮样式
- `backend/app/api/v1/preview.py` — 精简 URL 参数
- `backend/static/supersplat-viewer/index.html` — 微信兼容 + CSP
- `backend/static/supersplat-viewer/settings.json` — 微信优化
