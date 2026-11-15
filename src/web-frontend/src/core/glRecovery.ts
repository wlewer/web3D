/**
 * glRecovery —— 显卡驱动重置（TDR）自愈（全局，不依赖 React/antd）
 * ------------------------------------------------------------------
 * 背景（2026-11-12 本机取证）：System 日志 `Display 4101 igfxn 已停止响应` 近 14 天 **12 次**。
 * 驱动被系统重置 → WebGL 上下文丢失 → 3D 编辑页画面黑掉，用户会当成"页面崩溃"。
 * 之前只有零星卡片（GaussianCard/Model3DCard/SparkViewer）处理了 contextlost，
 * **编辑器本体 Base3DViewer 没有** → 驱动一抖整页就废。
 *
 * 处置（保留 GPU，不做"禁用硬件加速"那种降级）：
 *   · Base3DViewer 上下文丢失时 preventDefault 并 dispatch `web3d:gl-lost`；
 *   · 这里提示"正在恢复"；3 秒内没收到 `web3d:gl-restored` 就整页重载一次
 *     （60 秒内只重载一次，避免驱动连续抖动引发刷新风暴；文档有 autoSave，不丢数据）。
 *
 * 关于"禁用 GPU"：实测 `--disable-gpu`（保留软件光栅 SwiftShader）编辑器仍能渲染（慢）；
 * 但 `--disable-gpu --disable-software-rasterizer` 时 WebGL 不可用，编辑器会直接报
 * "WebGL 上下文创建失败"——所以**不能靠禁用 GPU 来规避崩溃**，正确做法是内存治理 + 驱动抖动自愈。
 */
const RELOAD_KEY = 'web3d-gl-reload-at';
const RELOAD_GUARD_MS = 60_000;
const RESTORE_WAIT_MS = 3000;

let toastEl: HTMLDivElement | null = null;
let hideTimer: number | undefined;

function showToast(text: string, ok = false) {
  try {
    if (!toastEl) {
      toastEl = document.createElement('div');
      toastEl.style.cssText = [
        'position:fixed', 'left:50%', 'top:16px', 'transform:translateX(-50%)',
        'z-index:2147483001', 'padding:8px 14px', 'border-radius:8px', 'font-size:12px',
        'box-shadow:0 2px 10px rgba(0,0,0,.12)', 'transition:opacity .2s', 'max-width:80vw',
      ].join(';');
      document.body.appendChild(toastEl);
    }
    toastEl.textContent = text;
    toastEl.style.background = ok ? '#f6ffed' : '#fffbe6';
    toastEl.style.border = `1px solid ${ok ? '#b7eb8f' : '#ffe58f'}`;
    toastEl.style.color = ok ? '#237804' : '#874d00';
    toastEl.style.opacity = '1';
    window.clearTimeout(hideTimer);
    hideTimer = window.setTimeout(() => { if (toastEl) toastEl.style.opacity = '0'; }, ok ? 1500 : 4000);
  } catch { /* 忽略 */ }
}

export function startGlRecovery(): () => void {
  if (typeof window === 'undefined') return () => {};
  let timer: number | undefined;

  const onLost = () => {
    showToast('显卡驱动重置，3D 画面正在尝试恢复…（3 秒内未恢复会自动刷新）');
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      try {
        const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
        if (Date.now() - last < RELOAD_GUARD_MS) return;   // 60s 内只重载一次
        sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
        console.warn('[gl-recovery] WebGL 上下文 3s 未恢复 → 整页重载（文档有 autoSave）');
        location.reload();
      } catch { /* 忽略 */ }
    }, RESTORE_WAIT_MS);
  };

  const onRestored = () => {
    window.clearTimeout(timer);
    timer = undefined;
    showToast('3D 画面已恢复', true);
  };

  window.addEventListener('web3d:gl-lost', onLost);
  window.addEventListener('web3d:gl-restored', onRestored);
  return () => {
    window.clearTimeout(timer);
    window.removeEventListener('web3d:gl-lost', onLost);
    window.removeEventListener('web3d:gl-restored', onRestored);
  };
}
