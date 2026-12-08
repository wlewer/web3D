// AntD 弹框/下拉的挂载点：全屏时必须挂到 fullscreen 根节点内，
// 否则弹框 portal 到 document.body，而 body 在全屏元素之外 → 全屏下打不开设置/模型中心。
export function ocPopupContainer(): HTMLElement {
  const fs = document.fullscreenElement;
  return fs instanceof HTMLElement ? fs : document.body;
}
