// 浏览器下载工具：ZIP / 视频共用，避免两处重复实现。

/** 触发一次浏览器下载，并在下载开始后释放 objectURL */
export function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // 延迟释放，确保下载已开始
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
