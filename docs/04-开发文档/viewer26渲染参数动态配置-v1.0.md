# Viewer26 渲染参数动态配置说明 - v1.0

> 版本: v1.0
> 创建日期: 2026-08-12
> 适用范围: web3D 项目 viewer26 引擎渲染参数的后台动态配置
> 优先级: P1（第三方引擎只改配置、不改代码）

---

## 一、背景与目标

用户反馈 viewer26 渲染「亮度/清晰度/色彩」与上传原图不一致。排查发现根因有两类：

| 类别 | 根因 | 解决 |
|:---|:---|:---|
| **亮度/色彩** | viewer26 静态 `settings.json` 硬编码 `tonemapping: aces`（压高光）+ bloom/vignette 等后处理 | 改为「后台动态配置」：后端 `render_defaults.viewer26` 为唯一数据源，可随时调整 |
| **清晰度** | viewer26 运行时 `performanceMode`（读 localStorage）开启后渲染分辨率砍半（0.5 倍）| 前端自动清理 localStorage `performanceMode`，强制 100% 分辨率 |

**核心原则（P1）**：viewer26 是已绑定的第三方引擎，**只能通过配置/协议控制，绝不修改 `backend/static/supersplat-viewer26/index.js` 代码**。

---

## 二、动态配置架构

```
┌────────────────────────────────────────────────────────────────────────────┐
│  后台管理页 SettingsPage「渲染参数」Tab                                       │
│  (src/web-frontend/src/admin/modules/settings/RenderDefaultsPanel.tsx)      │
│      │  PUT /api/v1/settings/render-defaults                                │
│      ▼                                                                      │
│  后端 HomepageSettings 表 (key='render_defaults', value.viewer26)           │
│  (backend/app/api/v1/settings.py)                                           │
│      │                                                                      │
│      │  viewer 预览时 GET /api/v1/models/{id}/viewer-settings               │
│      ▼                                                                      │
│  后端 models.py 动态生成 settings.json（合并 全局+每模型覆盖）               │
│      │                                                                      │
│      ▼                                                                      │
│  viewer26 iframe ?settings=/api/v1/models/{id}/viewer-settings              │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 三、viewer26 全参数清单（可动态控制）

### 3.1 基础渲染参数（settings.json 顶层）

| 参数 | 类型 | 默认值 | 可选值 | 说明 |
|:---|:---|:---|:---|:---|
| `tonemapping` | string | `none` | `none/linear/filmic/hejl/aces/aces2/neutral` | 色调映射曲线。**`none`=直出=最接近上传原始亮度**；`aces`=电影压高光（偏暗）；`hejl`=提亮暗部 |
| `highPrecisionRendering` | bool | `true` | `true/false` | 高精度渲染（FP16/FP32），开启抗锯齿更细腻 |
| `background.color` | number[3] | `[0.05,0.05,0.06]` | 0~1 每通道 | 背景色（深灰接近黑） |
| `startMode` | string | `default` | `default` | 启动模式 |

### 3.2 后处理参数（settings.json.postEffectSettings）

| 效果 | 子参数 | 默认 | 范围 | 说明 |
|:---|:---|:---|:---|:---|
| `sharpness` | `enabled` | `false` | bool | 锐化开关 |
| `sharpness` | `amount` | `0` | 0~1 | 锐化强度 |
| `bloom` | `enabled` | `false` | bool | 泛光发光开关 |
| `bloom` | `intensity` | `0` | 0~2 | 泛光强度（>0.4 会过曝） |
| `bloom` | `blurLevel` | `0` | int | 模糊级别 |
| `grading` | `enabled` | `false` | bool | 色彩分级开关 |
| `grading` | `brightness` | `0` | -1~1 | 亮度 |
| `grading` | `contrast` | `1` | 0~2 | 对比度 |
| `grading` | `saturation` | `1` | 0~2 | 饱和度 |
| `grading` | `tint` | `[1,1,1]` | 0~2 | RGB 色调 |
| `vignette` | `enabled` | `false` | bool | 晕影（边缘变暗）开关 |
| `vignette` | `intensity` | `0` | 0~1 | 晕影强度 |
| `vignette` | `inner/outer` | `0.3/0.75` | 0~1 | 晕影内/外半径 |
| `fringing` | `enabled` | `false` | bool | 色差（紫边）开关 |
| `fringing` | `intensity` | `0` | 0~1 | 色差强度 |

### 3.3 运行时参数（**非 settings.json，需单独处理**）

| 参数 | 存储位置 | 控制方式 | 说明 |
|:---|:---|:---|:---|
| `performanceMode` | localStorage | 前端清理 `localStorage['performanceMode']` | **开启后渲染分辨率砍半（0.5 倍）→ 画面发虚**。viewer26/index.js line 89918 读取。前端 ModelPreviewModal 打开预览前自动清理为 `false` |
| `cameraParams` | DB `camera_params` | postMessage `{command:'load-camera'}` | 保存镜头坐标，第一帧恢复正确位姿，避免"萎缩一团" |

---

## 四、每模型覆盖（metadata_json.renderConfig.viewer26）

全局配置是基线，单个模型可通过 `metadata_json.renderConfig.viewer26` 覆盖（深度合并）：

```json
{
  "metadata_json": {
    "renderConfig": {
      "viewer26": {
        "tonemapping": "aces",
        "postEffectSettings": {
          "grading": { "enabled": true, "brightness": 0.15, "saturation": 1.2 }
        }
      }
    }
  }
}
```

后端 `viewer-settings` 接口合并顺序：**全局 `render_defaults.viewer26` 为基线 → `metadata_json.renderConfig.viewer26` 深度覆盖**。

---

## 五、API 接口

| 方法 | 路径 | 权限 | 说明 |
|:---|:---|:---|:---|
| GET | `/api/v1/settings/render-defaults` | 公开 | 获取全局渲染默认配置（含 viewer26 段） |
| PUT | `/api/v1/settings/render-defaults` | admin | 保存全局配置（后台动态调整） |
| GET | `/api/v1/models/{id}/viewer-settings` | 公开 | 生成 viewer26 用 settings.json（合并全局+每模型） |

---

## 六、涉及文件清单

| 文件 | 改动 |
|:---|:---|
| `backend/app/api/v1/settings.py` | `BUILTIN_RENDER_DEFAULTS` 新增 `viewer26` 段；新增 `_ensure_viewer26_field` 迁移函数；`_load_render_defaults`/PUT 接口调用迁移 |
| `backend/app/api/v1/models.py` | `GET /models/{id}/viewer-settings` 从全局 `render_defaults.viewer26` 动态生成 + 每模型覆盖 |
| `src/web-frontend/src/admin/modules/settings/api/index.ts` | `settingsApi` 新增 `getRenderDefaults` / `saveRenderDefaults` |
| `src/web-frontend/src/admin/modules/settings/RenderDefaultsPanel.tsx` | **新增**后台渲染参数配置面板 |
| `src/web-frontend/src/admin/modules/settings/SettingsPage.tsx` | Tabs 新增「渲染参数」页 |
| `src/web-frontend/src/admin/modules/model/components/ModelPreviewModal.tsx` | `settings` 改用动态接口；打开预览前清理 `performanceMode` localStorage |

---

## 七、使用步骤

### 后台调整渲染参数
1. 登录 admin → 系统设置 → **「渲染参数」Tab**
2. 调整 tonemapping / bloom / 色彩分级 / 背景色等
3. 点击「保存」→ `PUT /api/v1/settings/render-defaults`
4. 重新打开任意 viewer26 流式模型预览 → 自动生效（`?settings=/api/v1/models/{id}/viewer-settings`）

### 每个模型单独调
在模型编辑页的 `metadata_json.renderConfig.viewer26` 里写覆盖参数（见第四节）。

---

## 八、常见问题

| 现象 | 原因 | 处理 |
|:---|:---|:---|
| 画面太暗 | `tonemapping` 为 `aces/hejl`（压高光）| 后台改成 `none` |
| 画面发虚 | `performanceMode=true`（localStorage）| 前端已自动清理；如仍模糊，DevTools 执行 `localStorage.removeItem('performanceMode')` |
| 太鲜艳/有晕染 | `bloom` 或 `saturation` 过高 | 后台调低 |
| 改了配置没生效 | 浏览器缓存 | 硬刷 `Ctrl+Shift+R`；确认后端已重启加载新代码 |
| 某个模型单独要不同风格 | — | 用 `metadata_json.renderConfig.viewer26` 覆盖 |

---

**执行规则**: 本规范为 P1，任何涉及 viewer26 渲染参数调整的改动，必须通过后台配置完成，**禁止直接修改 `backend/static/supersplat-viewer26/` 下的引擎代码**。
