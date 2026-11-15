/**
 * editorCss - 标注编辑器共享样式（方案 A 新 UI，CSS 变量 + .aeed-* 命名空间）
 *
 * ★ 可移植：全部走 CSS 变量（宿主可覆盖）；自包含，不依赖宿主样式表。
 */
export const EDITOR_CSS = `
.aeed-layout{display:flex;flex-direction:column;height:100%;min-height:100vh;background:var(--bg,#0d0f15);color:var(--text,#e6e9f2);font-size:13px}
/* topbar */
.aeed-topbar{display:flex;align-items:center;gap:8px;padding:8px 14px;background:var(--panel,#171a24);border-bottom:1px solid var(--border,rgba(255,255,255,.08));flex-shrink:0}
.aeed-brand{font-weight:700;font-size:14px;display:flex;align-items:center;gap:6px;white-space:nowrap}
/* ★ 顶部上下文参数栏（Excel/PhotoShop 置顶） */
.aeed-contextbar{display:flex;align-items:center;gap:10px;padding:6px 14px;background:var(--bg-2,#12141c);border-bottom:1px solid var(--border,rgba(255,255,255,.08));flex-shrink:0;overflow-x:auto;white-space:nowrap;min-height:38px}
.aeed-ctx-idle{color:var(--text-dim,#8a90a3);font-size:12px}
.aeed-ctx-item{display:inline-flex;align-items:center;gap:5px;color:var(--text-dim,#8a90a3);font-size:12px;white-space:nowrap}
.aeed-ctx-toggle input{margin:0;width:14px;height:14px}
.aeed-ctx-spacer{flex:1}
.aeed-model{font-size:12px;color:var(--text-dim,#8a90a3);max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aeed-sep{width:1px;height:20px;background:var(--border,rgba(255,255,255,.08));margin:0 4px}
.aeed-spacer{flex:1}
.aeed-banner{font-size:12px;color:var(--primary,#3b82f6);white-space:nowrap}
.aeed-banner-conflict{background:rgba(255,77,79,.15);color:#ff7875;border:1px solid rgba(255,77,79,.4);padding:3px 6px;border-radius:5px;display:inline-flex;align-items:center;gap:6px}
.aeed-btn-mini{padding:2px 8px;font-size:10px;margin-left:2px}
.aeed-btn{padding:6px 12px;border-radius:6px;cursor:pointer;font-size:12px;border:1px solid var(--border,rgba(255,255,255,.1));background:var(--bg-2,#12141c);color:var(--text,#e6e9f2);transition:all .15s;white-space:nowrap}
.aeed-btn:hover{border-color:var(--primary,#3b82f6);color:var(--primary,#3b82f6)}
.aeed-btn:disabled{opacity:.4;cursor:not-allowed}
.aeed-btn-primary{background:var(--primary,#3b82f6);border-color:var(--primary,#3b82f6);color:#fff}
.aeed-btn-primary:hover{filter:brightness(1.1);color:#fff}
.aeed-btn-active{border-color:var(--success,#22c55e);color:var(--success,#22c55e)}
/* main 三栏 */
.aeed-main{flex:1;display:flex;overflow:hidden}
/* 左侧工具栏 */
.aeed-toolbar{width:72px;height:100%;background:var(--panel,#171a24);border-right:1px solid var(--border,rgba(255,255,255,.08));display:flex;flex-direction:column;align-items:center;padding:8px 6px;gap:4px;overflow-y:auto}
.aeed-toolbar-label{font-size:10px;color:var(--text-dim,#8a90a3);margin-bottom:4px;letter-spacing:1px}
.aeed-tool{width:58px;padding:8px 4px;border-radius:8px;border:1px solid transparent;background:transparent;color:var(--text-dim,#8a90a3);cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:3px;transition:all .15s;font-size:11px}
.aeed-tool:hover{border-color:var(--border,rgba(255,255,255,.12));background:var(--bg-2,#12141c);color:var(--text,#e6e9f2)}
.aeed-tool-active{border-color:var(--primary,#3b82f6);background:var(--primary-dim,rgba(59,130,246,.15));color:var(--primary,#3b82f6)}
.aeed-tool-disabled{opacity:.4;cursor:not-allowed}
.aeed-tool-icon{font-size:16px;line-height:1}
/* 工具设置面板（统一分隔/间距/字号，告别混乱） */
.aeed-tool-settings{padding:10px 0;border-top:1px solid var(--border,rgba(255,255,255,.08));flex-shrink:0}
.aeed-tool-settings+.aeed-tool-settings{border-top:1px solid var(--border,rgba(255,255,255,.08))}
.aeed-tool-settings-body{padding:10px 14px 14px;display:flex;flex-direction:column;gap:8px}
/* ★ 第 15 轮：字段布局改为 label 左(56px) + input 右(flex:1) 横排（紧凑一行） */
.aeed-tool-settings .field,.field{display:flex;flex-direction:row;align-items:center;gap:6px;margin:0;min-width:0}
.aeed-tool-settings .field label,.field label{font-size:11px;color:var(--text-dim,#8a90a3);font-weight:500;letter-spacing:.2px;line-height:1.2;text-align:left;flex:0 0 56px;white-space:nowrap}
.aeed-tool-settings .field input,.aeed-tool-settings .field select,.aeed-tool-settings .field textarea,.field input[type=text],.field input[type=number],.field input:not([type]),.field select,.field textarea{width:100%;min-width:0;background:var(--bg-2,#12141c);border:1px solid var(--border,rgba(255,255,255,.1));border-radius:5px;padding:5px 8px;font-size:12px;color:var(--text,#e6e9f2);outline:none;transition:border-color .15s;box-sizing:border-box}
.aeed-tool-settings .field input:focus,.aeed-tool-settings .field select:focus,.field input:focus,.field select:focus{border-color:var(--primary,#3b82f6)}
.aeed-tool-settings .field input[type=color],.field input[type=color]{width:100%;height:28px;padding:2px;cursor:pointer}
.aeed-tool-settings .field input[type=checkbox],.field input[type=checkbox]{width:14px;height:14px;min-width:0;margin:0}
/* toggle 字段：列内 checkbox + label 横排紧凑（左对齐） */
.field-toggle{flex-direction:row;align-items:center;gap:6px}
.field-toggle label{flex:0 0 auto;width:auto;text-align:left}
/* prop-group-body 改 grid 2 列：字段自动两两并排（颜色|圆角、样式|线宽 等） */
.aeed-prop-group-body{display:grid;grid-template-columns:1fr 1fr;gap:8px;padding:8px 14px 12px}
.aeed-prop-group-body .aeed-prop-media{grid-column:1/-1}
/* ★ 第 8 轮：可见性组 3 个 toggle 一行横排（pill 风格，蓝色填充开启状态） */
.aeed-toggles-row{display:flex;flex-wrap:wrap;gap:6px;padding:2px 0;grid-column:1/-1}
.aeed-toggle-pill{display:inline-flex;align-items:center;gap:5px;padding:5px 10px;border-radius:14px;border:1px solid var(--border,rgba(255,255,255,.12));background:transparent;color:var(--text-dim,#8a90a3);font-size:11px;cursor:pointer;transition:all .15s;user-select:none}
.aeed-toggle-pill input{width:0;height:0;opacity:0;position:absolute}
.aeed-toggle-pill:hover{border-color:var(--primary,#3b82f6);color:var(--text,#e6e9f2)}
.aeed-toggle-pill.on{background:var(--primary-dim,rgba(59,130,246,.18));border-color:var(--primary,#3b82f6);color:var(--primary,#3b82f6);font-weight:600}
.aeed-tool-settings button.aeed-btn{background:var(--bg-2,#12141c)}
.aeed-canvas{flex:1;height:100%;width:100%;position:relative;overflow:hidden;background:radial-gradient(ellipse at center,#1a2030 0%,#0c0e15 75%)}
.aeed-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;flex-direction:column;gap:8px;color:var(--text-dim,#8a90a3);font-size:14px}
/* ★ 画布覆盖提示（引擎加载失败 / 网格模型不支持）：
   原先 .aeed-canvas-error 在整个项目中**没有任何样式定义** → viewerFailed 的错误提示一直
   是"渲染了但不可见"（等于没有提示，用户只看到黑屏）。此处补齐为居中遮罩卡片。
   pointer-events:none 保证不拦截相机操作。 */
.aeed-canvas-error{position:absolute;inset:0;z-index:25;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;padding:24px;text-align:center;color:var(--text,#e6e9f2);font-size:13px;background:radial-gradient(ellipse at center,rgba(12,14,21,.55) 0%,rgba(8,10,15,.88) 80%);animation:aeed-fade-in .22s ease;pointer-events:none}
/* 右侧 Tab 面板系统（仿真 UI v2：330px 宽 + Tabs + 深蓝面板） */
.aeed-right{width:330px;height:100%;background:var(--panel,#171a24);border-left:1px solid var(--border,rgba(255,255,255,.08));display:flex;flex-direction:column;flex-shrink:0;overflow:hidden;position:relative}
/* ★ 第 12 轮：移除"◀收起/▶展开"按钮后，右侧面板常驻显示；以下历史 collapse CSS 已不再使用，保留 .aeed-right-panel/.aeed-right-tabs */
.aeed-right-panel{display:flex;flex-direction:column;height:100%;width:100%}
/* ★ 2026-09-11 重设计：Tab 由「下划线平铺」→「胶囊分段控件」（内凹底槽 + 选中态渐变 + 投影），层次与点击感更强 */
.aeed-right-tabs{display:flex;gap:3px;margin:10px 10px 8px;padding:3px;border-radius:10px;background:var(--bg,#0d0f15);border:1px solid var(--border,rgba(255,255,255,.07));flex-shrink:0}
.aeed-right-tabs button{flex:1;min-width:0;padding:7px 4px;background:transparent;border:none;border-radius:7px;color:var(--text-dim,#8a90a3);font-size:12px;font-family:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:5px;transition:background .18s,color .18s,box-shadow .18s}
.aeed-right-tabs button.active{color:#fff;background:linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,0)),var(--primary,#3b82f6);box-shadow:0 2px 8px var(--primary-dim,rgba(59,130,246,.4))}
.aeed-right-tabs button:hover:not(.active){color:var(--text,#e6e9f2);background:var(--bg-2,#12141c)}
.aeed-tab-icon{font-size:12px;line-height:1}
.aeed-tab-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aeed-right-body{flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin;scrollbar-color:var(--border,rgba(255,255,255,.18)) transparent}
/* Webkit 滚动条明显化（用户反馈"滚动条看不到"） */
.aeed-right-body::-webkit-scrollbar{width:8px;height:8px}
.aeed-right-body::-webkit-scrollbar-track{background:transparent}
.aeed-right-body::-webkit-scrollbar-thumb{background:var(--border,rgba(255,255,255,.18));border-radius:4px}
.aeed-right-body::-webkit-scrollbar-thumb:hover{background:rgba(255,255,255,.28)}
.aeed-properties .aeed-tool-settings:first-child{border-top:none}
/* 属性面板：选中标注编辑 */
.aeed-prop-hint{padding:8px 14px;font-size:11px;color:var(--text-dim,#8a90a3);background:var(--bg-2,#12141c)}
.aeed-prop-head{display:flex;align-items:center;gap:10px;padding:14px;border-bottom:1px solid var(--border,rgba(255,255,255,.08));background:linear-gradient(180deg,var(--panel-2,#1d2130),transparent)}
.aeed-prop-badge{width:32px;height:32px;border-radius:10px;display:flex;align-items:center;justify-content:center;font-size:14px;flex-shrink:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.2),0 2px 8px rgba(0,0,0,.25)}
.aeed-prop-meta{flex:1;min-width:0}
.aeed-prop-title{font-size:13px;font-weight:600;color:var(--text,#e6e9f2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aeed-prop-sub{font-size:10px;color:var(--text-dim,#8a90a3);margin-top:2px}
.aeed-prop-fields{padding:10px 14px;display:flex;flex-direction:column;gap:10px}
.aeed-prop-media{padding:10px 14px;border-bottom:1px solid var(--border,rgba(255,255,255,.08));display:flex;flex-direction:column;gap:6px}
.aeed-prop-media-el{width:100%;max-height:150px;object-fit:cover;border-radius:8px;border:1px solid rgba(255,255,255,.15);background:#000}
.aeed-prop-media-meta{font-size:10px;color:var(--text-dim,#8a90a3)}
/* ★ 第 14 轮：属性面板 5 组折叠式（参考截图 3/4） */
.aeed-prop-group{border-bottom:1px solid var(--border,rgba(255,255,255,.08))}
.aeed-prop-group-head{display:flex;align-items:center;gap:8px;padding:9px 14px;cursor:pointer;user-select:none;background:var(--bg-2,#12141c);transition:background .15s}
.aeed-prop-group-head:hover{background:var(--panel-2,#1d2130)}
.aeed-prop-group-open>.aeed-prop-group-head{background:var(--panel-2,#1d2130);box-shadow:inset 2px 0 0 var(--primary,#3b82f6)}
.aeed-prop-group-arrow{font-size:10px;color:var(--text-dim,#8a90a3);width:10px;flex-shrink:0}
.aeed-prop-group-icon{font-size:14px;flex-shrink:0}
.aeed-prop-group-title{flex:1;font-size:12px;font-weight:600;color:var(--text,#e6e9f2)}
.aeed-prop-group-more{width:20px;height:20px;border-radius:4px;border:none;background:transparent;color:var(--text-dim,#8a90a3);cursor:pointer;font-size:12px;opacity:0;transition:opacity .15s}
/* ★ 属性面板三 Tab：样式 / 数据 / 高级（对齐 DataEase，简洁） */
.aeed-prop-subtabs{display:flex;gap:3px;margin:10px 10px 8px;padding:3px;border-radius:9px;background:var(--bg,#0d0f15);border:1px solid var(--border,rgba(255,255,255,.07));flex-shrink:0}
.aeed-prop-subtab{flex:1;min-width:0;padding:6px 2px;border-radius:6px;border:none;background:transparent;color:var(--text-dim,#8a90a3);font-size:11px;font-family:inherit;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:4px;transition:background .18s,color .18s,box-shadow .18s}
.aeed-prop-subtab:hover:not(.on){color:var(--text,#e6e9f2);background:var(--bg-2,#12141c)}
.aeed-prop-subtab.on{color:#fff;background:linear-gradient(180deg,rgba(255,255,255,.16),rgba(255,255,255,0)),var(--primary,#3b82f6);font-weight:600;box-shadow:0 2px 8px var(--primary-dim,rgba(59,130,246,.4))}
.aeed-prop-subtab-ico{font-size:11px;line-height:1}
.aeed-prop-group-head:hover .aeed-prop-group-more{opacity:1}
.aeed-prop-group-more:hover{background:var(--bg-3,#252a3a);color:var(--text,#e6e9f2)}
/* ★ 第 15 轮：紧凑布局修复 — grid 2 列 + label 左右横排（参考高级面板截图） */
.aeed-prop-group-body{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px 10px;padding:8px 14px 12px}
.aeed-prop-group-body .aeed-prop-media{grid-column:1/-1}
.aeed-prop-section-title{padding:8px 14px;font-size:11px;color:var(--text-dim,#8a90a3);background:var(--bg-2,#12141c);border-top:1px solid var(--border,rgba(255,255,255,.08))}
/* ★ 第 6 轮：属性面板顶部 ☰ 工具条（一键展开/折叠所有折叠组） */
.aeed-prop-toolbar{display:flex;justify-content:flex-end;align-items:center;padding:6px 12px;background:var(--panel-2,#1d2130);border-bottom:1px solid var(--border,rgba(255,255,255,.08));position:sticky;top:0;z-index:2}
.aeed-prop-toolbar-btn{background:transparent;border:1px solid var(--border,rgba(255,255,255,.12));color:var(--text-dim,#8a90a3);width:26px;height:22px;border-radius:4px;cursor:pointer;font-size:14px;display:flex;align-items:center;justify-content:center;transition:all .15s}
.aeed-prop-toolbar-btn:hover{background:var(--primary-dim,rgba(59,130,246,.15));color:var(--primary,#3b82f6);border-color:var(--primary,#3b82f6)}
/* ★ 第 7 轮：tool-settings 紧凑布局（gap 6px，去除嵌套标题） */
.aeed-field-divider{height:1px;background:var(--border,rgba(255,255,255,.08));margin:6px -14px 4px}
.aeed-btn-reset{margin-top:6px;padding:5px 10px;background:transparent;border:1px solid var(--border,rgba(255,255,255,.12));border-radius:5px;color:var(--text-dim,#8a90a3);font-size:11px;cursor:pointer;transition:all .15s;width:100%}
.aeed-btn-reset:hover{background:var(--bg-2,#12141c);color:var(--text,#e6e9f2);border-color:var(--primary,#3b82f6)}
/* 字段渲染器通用：左右布局（label 左 64px + input flex:1 右），已合并到上方 */
.field-toggle{justify-content:flex-end;gap:8px}
.field-toggle label{flex:0 0 auto;width:auto;text-align:right}
/* 面板管理弹窗 */
.aeed-modal-mask{position:absolute;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:50}
.aeed-modal{background:var(--panel,#171a24);border:1px solid var(--border,rgba(255,255,255,.12));border-radius:10px;min-width:320px;max-width:420px;max-height:70%;display:flex;flex-direction:column}
.aeed-modal-head{display:flex;align-items:center;justify-content:space-between;padding:12px 16px;border-bottom:1px solid var(--border,rgba(255,255,255,.08));font-size:14px;font-weight:600}
.aeed-modal-body{padding:8px 12px;overflow-y:auto}
.aeed-modal-foot{padding:8px 16px;border-top:1px solid var(--border,rgba(255,255,255,.08))}
.aeed-pm-row{display:flex;align-items:center;gap:10px;padding:8px 6px;border-radius:6px}
.aeed-pm-row.disabled{opacity:.5}
.aeed-pm-toggle{background:none;border:none;cursor:pointer;font-size:16px}
.aeed-pm-title{flex:1;font-size:13px}
.aeed-pm-actions{display:flex;gap:4px}
.aeed-data-loading,.aeed-data-error{font-size:12px;color:var(--text-dim,#8a90a3);padding:8px 0}
.aeed-data-error{color:var(--danger,#ef4444)}
/* 全局 Toast */
.aeed-toast-wrap{position:fixed;top:16px;left:50%;transform:translateX(-50%);z-index:9999;display:flex;flex-direction:column;gap:8px;pointer-events:none}
.aeed-toast{padding:10px 16px;border-radius:8px;font-size:13px;color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.35);max-width:380px;animation:aeed-toast-in .2s ease;backdrop-filter:blur(4px)}
.aeed-toast-success{background:rgba(34,197,94,.92)}
.aeed-toast-error{background:rgba(239,68,68,.94)}
.aeed-toast-info{background:rgba(59,130,246,.92)}
.aeed-toast-warning{background:rgba(234,179,8,.94)}
@keyframes aeed-toast-in{from{opacity:0;transform:translateY(-8px)}to{opacity:1;transform:translateY(0)}}
/* 错误边界降级 UI */
.aeed-error-boundary{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;background:var(--bg,#0c0e15)}
.aeed-error-box{background:var(--panel,#171a24);border:1px solid var(--danger,#ef4444);border-radius:10px;padding:24px;max-width:520px}
.aeed-error-box h3{color:var(--danger,#ef4444);margin:0 0 12px;font-size:16px}
.aeed-error-box pre{background:var(--bg-2,#12141c);padding:10px;border-radius:6px;font-size:11px;color:var(--text-dim,#8a90a3);overflow:auto;max-height:200px;white-space:pre-wrap;margin:0 0 16px}
/* 数据看板 */
.aeed-data-panel{padding:14px;display:flex;flex-direction:column;gap:16px}
.aeed-data-section{background:var(--bg-2,#12141c);border:1px solid var(--border,rgba(255,255,255,.08));border-radius:8px;padding:12px}
.aeed-data-title{font-size:12px;color:var(--text-dim,#8a90a3);margin-bottom:10px}
.aeed-kpi-row{display:flex;gap:8px}
.aeed-kpi{flex:1;background:var(--panel-2,#1d2130);border-radius:6px;padding:10px;text-align:center}
.aeed-kpi b{display:block;font-size:16px;color:var(--primary,#3b82f6);margin-bottom:2px}
.aeed-kpi span{font-size:10px;color:var(--text-dim,#8a90a3)}
.aeed-chart-bar{height:80px;display:flex;align-items:flex-end;gap:6px;padding:6px 0}
.aeed-chart-bar div{flex:1;background:linear-gradient(to top,var(--primary,#3b82f6),rgba(59,130,246,.4));border-radius:3px 3px 0 0;min-height:4px}
.aeed-binding-json{font-size:10px;color:var(--text-dim,#8a90a3);background:var(--panel-2,#1d2130);padding:8px;border-radius:4px;overflow:auto;white-space:pre-wrap}
/* ===== 标注列表（★ 2026-09-11 重设计：卡片行 + 徽标 + 分段工具条） ===== */
/* ★ 面板根：原 AnnotationList 误用 .aeed-right（330px 固定宽 + 左边框）嵌套在 Tab 容器内
   → 双重宽度约束 + 多余左边框线，改为自适应铺满 Tab 内容区。 */
.aeed-list-panel{display:flex;flex-direction:column;height:100%;width:100%;min-height:0;overflow:hidden}
.aeed-list-head{display:flex;align-items:center;gap:8px;padding:12px 14px 8px;flex-shrink:0}
.aeed-list-head-title{font-size:12px;font-weight:600;color:var(--text,#e6e9f2);letter-spacing:.2px}
.aeed-list-count{font-size:10px;line-height:1;padding:3px 7px;border-radius:20px;color:var(--primary,#3b82f6);background:var(--primary-dim,rgba(59,130,246,.14));border:1px solid var(--primary-dim,rgba(59,130,246,.3));font-variant-numeric:tabular-nums}
.aeed-list-tools{display:flex;gap:6px;padding:0 12px 8px;flex-shrink:0}
.aeed-list-search{flex:1 1 auto;min-width:0;font-size:12px;padding:6px 10px;border-radius:8px;background:var(--bg,#0d0f15);color:var(--text,#e6e9f2);border:1px solid var(--border,rgba(255,255,255,.1));outline:none;transition:border-color .15s,box-shadow .15s}
.aeed-list-search:focus{border-color:var(--primary,#3b82f6);box-shadow:0 0 0 3px var(--primary-dim,rgba(59,130,246,.16))}
.aeed-list-search::placeholder{color:var(--text-dim,#8a90a3)}
.aeed-list-select{flex:0 0 auto;max-width:96px;font-size:11px;padding:6px;border-radius:8px;background:var(--bg,#0d0f15);color:var(--text-dim,#8a90a3);border:1px solid var(--border,rgba(255,255,255,.1));outline:none;cursor:pointer}
.aeed-list-batch{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin:0 12px 8px;padding:8px;border-radius:10px;background:var(--bg,#0d0f15);border:1px solid var(--primary-dim,rgba(59,130,246,.25));flex-shrink:0}
.aeed-list-batch-count{font-size:11px;font-weight:600;color:var(--primary,#3b82f6);margin-right:2px}
.aeed-list-chip{font-size:11px;font-family:inherit;color:var(--text,#e6e9f2);background:var(--panel-2,#1d2130);border:1px solid var(--border,rgba(255,255,255,.1));border-radius:6px;padding:4px 8px;cursor:pointer;white-space:nowrap;transition:border-color .15s,color .15s,background .15s}
.aeed-list-chip:hover:not(:disabled){border-color:var(--primary,#3b82f6);color:var(--primary,#3b82f6)}
.aeed-list-chip:disabled{opacity:.35;cursor:not-allowed}
.aeed-list-chip-danger:hover:not(:disabled){border-color:var(--danger,#ef4444);color:var(--danger,#ef4444)}
.aeed-list-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:2px 0 8px}
/* 行卡片：虚拟滚动槽位高 66px（ROW_HEIGHT），卡片 58px + 上留白 4px 保证对齐不错位 */
.aeed-item{box-sizing:border-box;height:58px;margin:4px 10px 0;display:flex;align-items:center;gap:9px;padding:0 10px;cursor:pointer;font-size:12px;border-radius:10px;border:1px solid transparent;border-left:3px solid transparent;background:transparent;transition:background .15s,border-color .15s}
.aeed-item:hover{background:var(--bg-2,#12141c);border-color:var(--border,rgba(255,255,255,.08))}
.aeed-item:focus-visible{outline:none;border-color:var(--primary,#3b82f6);box-shadow:0 0 0 3px var(--primary-dim,rgba(59,130,246,.18))}
.aeed-item-active{background:var(--primary-dim,rgba(59,130,246,.15));border-color:var(--primary-dim,rgba(59,130,246,.4));border-left-color:var(--primary,#3b82f6)}
.aeed-item-ico{width:30px;height:30px;border-radius:9px;display:flex;align-items:center;justify-content:center;font-size:13px;color:#fff;flex-shrink:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.18)}
.aeed-item-info{flex:1;min-width:0;overflow:hidden;display:flex;flex-direction:column;gap:3px}
.aeed-item-title{font-size:12px;color:var(--text,#e6e9f2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.aeed-item-meta{display:flex;align-items:center;gap:5px;min-width:0;font-size:10px;color:var(--text-dim,#8a90a3)}
.aeed-item-type{padding:1px 5px;border-radius:4px;background:var(--panel-2,#1d2130);border:1px solid var(--border,rgba(255,255,255,.09));flex-shrink:0}
.aeed-item-sub{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
.aeed-item-tag{padding:1px 5px;border-radius:4px;color:#eab308;background:rgba(234,179,8,.14);flex-shrink:0}
.aeed-item-level{flex:0 0 auto;align-self:center;font-size:9px;line-height:1;padding:3px 5px;border-radius:4px;color:var(--primary,#3b82f6);background:var(--primary-dim,rgba(59,130,246,.16));border:1px solid var(--primary-dim,rgba(59,130,246,.35));font-variant-numeric:tabular-nums}
.aeed-item-actions{display:flex;gap:3px;flex-shrink:0;opacity:0;transform:translateX(4px);transition:opacity .15s,transform .15s}
.aeed-item:hover .aeed-item-actions,.aeed-item-active .aeed-item-actions,.aeed-item:focus-within .aeed-item-actions{opacity:1;transform:none}
/* 行内小按钮：默认主色 hover；破坏性操作单独走 danger（原实现所有按钮 hover 都变红 → 语义错乱） */
.aeed-btn-s{width:24px;height:24px;border-radius:6px;border:1px solid transparent;background:var(--panel-2,#1d2130);color:var(--text-dim,#8a90a3);cursor:pointer;font-size:11px;line-height:1;display:inline-flex;align-items:center;justify-content:center;transition:background .15s,color .15s,border-color .15s}
.aeed-btn-s:hover:not(:disabled){color:var(--primary,#3b82f6);border-color:var(--primary-dim,rgba(59,130,246,.45));background:var(--primary-dim,rgba(59,130,246,.14))}
.aeed-btn-s:disabled{opacity:.35;cursor:not-allowed}
.aeed-btn-s-danger:hover:not(:disabled){color:var(--danger,#ef4444);border-color:rgba(239,68,68,.45);background:rgba(239,68,68,.14)}
/* ===== 空态（属性面板 / 标注列表共用） =====
   ★ 2026-09-11 新增：原先属性面板空态用的 .aeed-prop-empty 在本样式表中根本没有定义
   （裸 emoji + 裸按钮），这正是空态观感"廉价"的直接原因。此处统一为
   「发光图标 + 标题 + 说明 + 行动 + 导览 chip」的层次化空态。 */
.aeed-empty-state{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;padding:34px 22px;text-align:center;animation:aeed-fade-in .22s ease}
.aeed-empty-state-sm{padding:30px 18px}
.aeed-empty-orb{width:56px;height:56px;border-radius:18px;display:flex;align-items:center;justify-content:center;font-size:24px;line-height:1;background:radial-gradient(circle at 50% 28%,var(--primary-dim,rgba(59,130,246,.32)),transparent 72%),var(--bg-2,#12141c);border:1px solid var(--border,rgba(255,255,255,.1));box-shadow:0 8px 24px rgba(0,0,0,.28),inset 0 0 0 1px rgba(255,255,255,.04);margin-bottom:2px}
.aeed-empty-state-sm .aeed-empty-orb{width:46px;height:46px;border-radius:14px;font-size:20px}
.aeed-empty-title{font-size:13px;font-weight:600;color:var(--text,#e6e9f2)}
.aeed-empty-desc{font-size:11px;line-height:1.6;color:var(--text-dim,#8a90a3);max-width:232px}
.aeed-empty-actions{display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-top:4px}
.aeed-empty-guide{display:flex;flex-wrap:wrap;gap:6px;justify-content:center;margin-top:14px;padding-top:14px;border-top:1px solid var(--border,rgba(255,255,255,.07));width:100%}
.aeed-empty-chip{display:inline-flex;align-items:center;gap:4px;font-size:10px;color:var(--text-dim,#8a90a3);background:var(--bg-2,#12141c);border:1px solid var(--border,rgba(255,255,255,.08));border-radius:20px;padding:3px 9px;cursor:default;transition:border-color .15s,color .15s}
.aeed-empty-chip:hover{border-color:var(--primary,#3b82f6);color:var(--primary,#3b82f6)}
.aeed-empty-chip em{font-style:normal;font-size:11px;line-height:1}
@keyframes aeed-fade-in{from{opacity:0;transform:translateY(4px)}to{opacity:1;transform:none}}
/* statusbar */
.aeed-statusbar{display:flex;align-items:center;gap:10px;padding:6px 14px;background:var(--panel,#171a24);border-top:1px solid var(--border,rgba(255,255,255,.08));font-size:11px;color:var(--text-dim,#8a90a3);flex-shrink:0}
.aeed-statusbar-spacer{flex:1}
.scrollbar::-webkit-scrollbar{width:6px}
.scrollbar::-webkit-scrollbar-thumb{background:var(--border,rgba(255,255,255,.1));border-radius:3px}
.scrollbar::-webkit-scrollbar-track{background:transparent}

/* ===== 主题（data-theme 覆盖 CSS 变量 · 对齐仿真 UI v2：dark/light/pro） ===== */
/* ---- light ---- */
[data-theme="light"]{
  --bg:#f4f6fb;--bg-2:#eef1f7;--panel:#ffffff;--panel-2:#f0f3f9;
  --border:rgba(20,30,60,.12);--text:#1c2333;--text-dim:#6b7385;
  --primary:#2563eb;--primary-dim:rgba(37,99,235,.10);
  --success:#16a34a;--danger:#dc2626;
}
[data-theme="light"] .aeed-layout{background:var(--bg)}
[data-theme="light"] .aeed-canvas{background:radial-gradient(ellipse at center,#e8edf7 0%,#d5dcee 75%)}
[data-theme="light"] .aeed-btn,.field input, .field select, .field textarea{color:#1c2333}
/* ---- pro ---- */
[data-theme="pro"]{
  --bg:#0a0f1e;--bg-2:#0e1528;--panel:#111a2f;--panel-2:#182341;
  --border:rgba(120,160,255,.15);--text:#eaf0ff;--text-dim:#8fa3cc;
  --primary:#4f8cff;--primary-dim:rgba(79,140,255,.16);
  --success:#2ee6a8;--danger:#ff5d5d;
}
[data-theme="pro"] .aeed-layout{background:var(--bg)}
[data-theme="pro"] .aeed-canvas{background:radial-gradient(ellipse at center,#16203f 0%,#0a0f1e 75%)}
`;

