/**
 * imageCompress —— 上传前图片压缩（浏览器端）
 *
 * 为什么需要：手机直出照片常见 3–8MB，服务端上传端点限 2MB 会频繁失败；
 * 上传前压到长边 1600px / JPEG q0.82 通常 200–600KB，画质对前台内容卡足够。
 *
 * 失败（浏览器不支持 createImageBitmap / 解码异常 / 压缩反而更大）一律**返回原文件**，
 * 交给服务端类型与大小校验兜底——压缩是优化，不是正确性前提。
 *
 * @date 2026-09-13 · B2 合并 dataURL 压缩 2026-09-14
 */

/** 小文件免压阈值（1.5MB 以下不值得压） */
const SKIP_BYTES = 1.5 * 1024 * 1024;

/**
 * dataURL 压缩（B2）：离屏画布等比缩到 ≤maxWidth 宽，输出 JPEG。
 * 供「拍照海报」「场景封面截取」共用——原先 InspectorPanel 内联一份
 * compressPoster，RoomPanel 截封面又得复制一份，收口到这里（P2 去重）。
 * 失败/异常时原样返回原图（降级不阻断拍照）。
 */
export function compressDataUrl(dataUrl: string, maxWidth = 960, quality = 0.85): Promise<string> {
  return new Promise((resolve) => {
    if (!dataUrl.startsWith('data:image')) {
      resolve(dataUrl);
      return;
    }
    const img = new Image();
    img.onload = () => {
      try {
        const scale = Math.min(1, maxWidth / (img.width || maxWidth));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

/** dataURL → File（走上传管线用；B2 场景封面截取消费，避免 base64 直存快照） */
export function dataUrlToFile(dataUrl: string, name = 'cover'): File {
  const [head, b64 = ''] = dataUrl.split(',');
  const mime = /:(.*?);/.exec(head)?.[1] ?? 'image/jpeg';
  const bin = atob(b64);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) arr[i] = bin.charCodeAt(i);
  return new File([arr], `${name}.jpg`, { type: mime });
}

export async function compressImageFile(file: File, maxEdge = 1600, quality = 0.82): Promise<File> {
  if (file.size <= SKIP_BYTES) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    if (scale >= 1) {
      bitmap.close?.();
      return file;
    }
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close?.();
      return file;
    }
    ctx.drawImage(bitmap, 0, 0, w, h);
    bitmap.close?.();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
    // 压缩失败或没变小 → 用原文件（服务端还会兜大小限制）
    if (!blob || blob.size >= file.size) return file;
    const baseName = file.name.replace(/\.[^.]+$/, '') || 'note-image';
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}
