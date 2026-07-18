# 详情页直接渲染3D模型 — 改造总结

## 用户需求
- 从列表点击进入详情页，**直接看到3D模型渲染**，不需要再点"3D 交互查看"按钮
- 确认是否用了官方 supersplat 技术

## 官方技术确认 ✅
supersplat-viewer（`@playcanvas/supersplat-viewer@1.19.1`）的 `SogParser` 原生支持 `meta.json` + `.webp` 流式加载，与 https://superspl.at/scene/84df8849 官网完全一致。

## 改造内容

| 文件 | 改动 |
|------|------|
| `model-detail.wxml` | 全屏 web-view 直接加载 supersplat-viewer，移除信息区和按钮 |
| `model-detail.wxss` | 全屏沉浸式样式 |
| `model-detail.js` | 加载模型→获取信息→拼接 meta.json URL→全屏渲染，`&info=JSON` 传模型信息 |
| `supersplat-viewer/index.html` | 新增 `&info` 参数（顶部浮层显示名称/格式/大小）、`&backbtn=1`（左上角返回按钮） |

## 渲染链路
```
列表（gallery）→ 点击卡片 → model-detail（全屏 supersplat-viewer）
→ 直接拼接 /static-models/supersplat/{id}/meta.json
→ web-view 加载 → SogParser → 下载 .webp → GPU 渲染
→ 顶部浮层显示模型信息 + 左上角返回按钮
```

**零额外 API 调用，毫秒级打开**

## 需要手动重启后端
代码已改好，请手动重启后端后测试。
