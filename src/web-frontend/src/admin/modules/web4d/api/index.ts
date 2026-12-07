/** 4D 作品管理 —— API（复用 admin 的统一 axios，自带 token 拦截） */
import { axiosInstance } from '@/admin/core/providers';

export interface Web4DAsset {
  id: string;
  title?: string;
  poster?: string;
  preview?: string | null;
  url?: string;
  points?: string | number;
  duration?: number;
  segments?: number;
  frames?: number;
  fps?: number;
  mode?: string;
  created_at?: string;
  /** ── 管理端字段（GET /web4d/submissions 专属，公共 catalog 无）── */
  action?: string;
  published?: boolean;
  sh_deg?: number;
  /** 资产相对路径（Mode C = sequence.json 所在目录，canonical = 资产文件） */
  asset_path?: string;
  /** 磁盘实况字节数（Mode C = 动作目录合计） */
  bytes?: number;
  /** ok=关键文件齐全 / missing=磁盘缺文件 */
  status?: 'ok' | 'missing' | string;
}

export interface UploadResult {
  ok: boolean;
  id: string;
  frames: number;
  duration: number;
  bytes?: number;
  poster: string;
  published: boolean;
}

/** 自然排序：time_9 排在 time_10 之前（纯字典序会反）。
 *  ★ 与后端 `_natural_key` 同规则；后端仍会再排一次（它才是权威），这里只为界面显示顺序正确。 */
export function naturalCompare(a: string, b: string): number {
  const ax = a.toLowerCase().split(/(\d+)/);
  const bx = b.toLowerCase().split(/(\d+)/);
  for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
    const x = ax[i];
    const y = bx[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x);
    const ny = /^\d+$/.test(y);
    if (nx && ny) return Number(x) - Number(y);
    return x < y ? -1 : 1;
  }
  return ax.length - bx.length;
}

export const web4dApi = {
  /** 4D 作品管理清单（管理端：含未发布 + 状态/大小/路径磁盘实况）。
   *  公共画廊仍走 /web4d/asset-catalog（只出已发布且完整条目），两者职责分离。 */
  async list(): Promise<{ items: Web4DAsset[] }> {
    const { data } = await axiosInstance.get('/web4d/submissions');
    return { items: data?.items || [] };
  },

  /** 上传：多帧 PLY → 逐帧 3DGS 序列（Mode C，无需转码）
   *  onProgress 给真实上传百分比（axios onUploadProgress）。 */
  async upload(
    files: File[],
    opts: { title: string; action?: string; fps?: number },
    onProgress?: (pct: number) => void,
  ): Promise<UploadResult> {
    // 按文件名自然排序后再 append —— 浏览器多选/拖拽顺序不可信（乱序会让动画乱跳）
    const ordered = [...files].sort((a, b) => naturalCompare(a.name, b.name));
    const fd = new FormData();
    ordered.forEach((f) => fd.append('frames', f, f.name));
    fd.append('title', opts.title);
    fd.append('action', opts.action || 'main');
    fd.append('fps', String(opts.fps ?? 12));
    fd.append('publish', 'true');
    // ★ 必须显式覆盖 Content-Type：admin axios 实例默认 application/json，
    //   否则 FormData 会被当 JSON 序列化 → 后端收到空 body → 422 "frames/title Field required"。
    //   设成 multipart/form-data 后 axios 会自动补 boundary。
    const { data } = await axiosInstance.post('/web4d/submissions', fd, {
      headers: { 'Content-Type': 'multipart/form-data' },
      timeout: 30 * 60 * 1000,
      onUploadProgress: (e) => {
        if (onProgress && e.total) onProgress(Math.min(100, Math.round((e.loaded / e.total) * 100)));
      },
    });
    return data as UploadResult;
  },

  /** 删除作品（含资产与海报） */
  async remove(id: string): Promise<{ ok: boolean; removed_files: number }> {
    const { data } = await axiosInstance.delete(`/web4d/submissions/${encodeURIComponent(id)}`);
    return data;
  },

  /** 编辑作品信息（PATCH：只改传入字段 —— title / duration / published） */
  async update(
    id: string,
    patch: { title?: string; duration?: number; published?: boolean },
  ): Promise<{ ok: boolean; item: Pick<Web4DAsset, 'id' | 'title' | 'duration' | 'published'> }> {
    const { data } = await axiosInstance.patch(`/web4d/submissions/${encodeURIComponent(id)}`, patch);
    return data;
  },

  /** 在系统文件管理器中打开该作品的资产目录（Mode C = 动作目录） */
  async openFolder(id: string): Promise<{ ok: boolean; path: string }> {
    const { data } = await axiosInstance.post(`/web4d/submissions/${encodeURIComponent(id)}/open-folder`);
    return data;
  },

  /** 上传上限真源（max_total 与后端/adapter 同源；选完文件即拦截，避免大包白传才 413） */
  async limits(): Promise<{ max_total: number; max_file: number; max_files: number }> {
    const { data } = await axiosInstance.get('/web4d/submissions/limits');
    return data;
  },

  /** 转流式：逐帧 PLY→SOG→meta.json+webp 目录（不限大小；产物固定在动作源目录内 streaming/） */
  async convertStreaming(id: string): Promise<{ ok: boolean; item_id: string; frames: number; streaming_rel: string; status_url: string }> {
    const { data } = await axiosInstance.post(`/web4d/submissions/${encodeURIComponent(id)}/convert-streaming`);
    return data;
  },

  /** 流式转换进度（state: running/done/partial/failed + converted/total） */
  async convertStreamingStatus(id: string): Promise<{ ok: boolean; state: string; converted: number; skipped: number; total: number; disk_done: number; failed_frames?: { frame: string; error: string }[]; streaming_rel: string; error?: string }> {
    const { data } = await axiosInstance.get(`/web4d/submissions/${encodeURIComponent(id)}/convert-streaming/status`);
    return data;
  },

  health() {
    return axiosInstance.get('/web4d/health').then((r) => r.data);
  },
};
