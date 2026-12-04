/**
 * 模型管理模块 - API 调用
 */

import { axiosInstance } from '@/admin/core/providers';
import type {
  IModel,
  IModelCreateDTO,
  IModelReviewDTO,
  IModelListParams,
  IModelStats,
  IModelBatchReview,
} from '../types';
import type { IPaginatedResponse } from '@/admin/core/types';

/**
 * 模型 API
 */
export const modelApi = {
  /**
   * 获取模型列表（分页）
   *
   * ★ 修复 2026-10-08：前端参数是 camelCase（pageSize/createdBy/sortBy），
   *   后端 FastAPI 只认 snake_case（page_size/created_by/sort_by）。
   *   此前原样下发被后端静默忽略 → 分页恒为默认 10 条。
   *
   * ★ 修复 2026-10-15：映射层改为【双向兼容】pick(camel, snake)。
   *   背景：2026-09-14 scene-composer 曾按当时契约传 snake_case `page_size`
   *   （有注释为证），2026-10-08 映射层改为只认 camelCase 后，
   *   snake 键被下方 filter 静默丢弃 → scene-composer 回归「永远只拿 10 条」。
   *   两种命名在库里并存（ModelList 传 page_size、ModelConvertPage 传 pageSize），
   *   与其逐个改调用方不如让映射层兼容双写，杜绝同类断链再次复发。
   */
  getList: (params?: IModelListParams & Record<string, unknown>) => {
    const pick = (a: unknown, b: unknown) => (a !== undefined ? a : b);
    const p = (params ?? {}) as Record<string, unknown>;
    const mapped: Record<string, unknown> | undefined = params
      ? Object.fromEntries(
          Object.entries({
            page: p.page,
            page_size: pick(p.pageSize, p.page_size),
            name: p.name,
            category: p.category,
            status: p.status,
            format: p.format,
            created_by: pick(p.createdBy, p.created_by),
            sort_by: pick(p.sortBy, p.sort_by),
            sort_order: pick(p.sortOrder, p.sort_order),
            // ★ 修复 2026-10-10：漏传 has_streaming → 「可流式」筛选被后端静默忽略
            has_streaming: pick(p.hasStreaming, p.has_streaming),
            // ★ 2026-10-29：碰撞体筛选（行走模式产物），同 has_streaming 为后端动态列
            has_collision: pick(p.hasCollision, p.has_collision),
            // ★ 2026-10-30：「转换中」筛选（有进行中任务的模型）
            converting: p.converting,
            // ★ 2026-11-13：lite=1 —— 跳过逐模型磁盘探测/任务聚合（500 条全量实测 74s → 40ms）
            lite: pick(p.lite, p.lite),
          }).filter(([, v]) => v !== undefined && v !== ''),
        )
      : undefined;
    return axiosInstance.get<IPaginatedResponse<IModel>>('/models/', { params: mapped });
  },

  /**
   * 获取单个模型
   */
  getById: (id: string) => {
    return axiosInstance.get<IModel>(`/models/${id}`);
  },

  /**
   * LOD 离线包下载（2026-10-25）：后端把该模型分级流式目录（lod-meta.json + 瓦片，
   * 不含 SOG/PLY）打成 store zip 流式返回；blob 交给调用方触发保存（手机端「导入 LOD 包」用）。
   * ★ timeout:0 —— 打包+传输大 LOD 包可能远超 axios 默认 30s（实测 30s 超时报错），
   *   本请求单独解除时限；进度由 message.loading 提示。
   */
  downloadLodZip: (id: string) => {
    return axiosInstance.get(`/models/${id}/lod-zip`, { responseType: 'blob', timeout: 0 });
  },

  /**
   * 创建模型
   */
  create: (data: IModelCreateDTO) => {
    return axiosInstance.post<IModel>('/models/', data);
  },

  /**
   * 更新模型
   */
  update: (id: string, data: Partial<IModel>, config?: { timeout?: number }) => {
    return axiosInstance.put<IModel>(`/models/${id}`, data, config);
  },

  /**
   * 删除模型
   */
  delete: (id: string) => {
    return axiosInstance.delete(`/models/${id}`);
  },

  /**
   * 审核模型
   */
  review: (id: string, data: IModelReviewDTO) => {
    return axiosInstance.post<IModel>(`/models/${id}/review`, data);
  },

  /**
   * 批量删除模型
   */
  batchDelete: (ids: string[]) => {
    return axiosInstance.post('/models/batch-delete', { ids });
  },

  /**
   * 批量审核
   */
  batchReview: (data: IModelBatchReview, config?: { timeout?: number }) => {
    return axiosInstance.post('/models/batch-review', data, config);
  },

  /**
   * 获取模型统计
   */
  getStats: () => {
    return axiosInstance.get<IModelStats>('/models/stats');
  },

  /**
   * 归档模型
   */
  archive: (id: string) => {
    return axiosInstance.patch(`/models/${id}/archive`);
  },

  /**
   * 切换模型可见性（启用/禁用）
   */
  toggleVisibility: (id: string) => {
    return axiosInstance.patch<{ message: string; status: string }>(`/models/${id}/toggle-visibility`);
  },

  /**
   * 替换模型文件（管理员）
   */
  replaceFile: (id: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    return axiosInstance.post<IModel>(`/models/${id}/file`, formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * 上传模型文件（管理员）
   */
  upload: (file: File, category?: string, extraFields?: {
    displayName?: string;
    icon?: string;
    colorHex?: string;
    showOnHomepage?: boolean;
    sortOrder?: number;
    autoLod?: boolean;
    /** false = 入库为 pending（前台不可见），由「发布」步骤审核通过；不传 = 后端默认 approved */
    approve?: boolean;
  }) => {
    const formData = new FormData();
    formData.append('file', file);
    if (category) formData.append('category', category);
    if (extraFields?.displayName) formData.append('display_name', extraFields.displayName);
    if (extraFields?.icon) formData.append('icon', extraFields.icon);
    if (extraFields?.colorHex) formData.append('color_hex', extraFields.colorHex);
    if (extraFields?.approve !== undefined) formData.append('approve', String(extraFields.approve));
    if (extraFields?.showOnHomepage) {
      formData.append('show_on_homepage', 'true');
      formData.append('homepage_added', 'true');
    }
    if (extraFields?.sortOrder !== undefined) formData.append('sort_order', String(extraFields.sortOrder));
    // ★ 单传(autoLod=true)入库即自动建 LOD；批量(autoLod=false)走快速单文件，
    //   留待「批量转 LOD」按钮统一触发，避免占用通道拖慢批量入库。
    formData.append('auto_lod', extraFields?.autoLod === false ? 'false' : 'true');
    return axiosInstance.post<IModel>('/models/upload', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  /**
   * 一键建造分级 LOD 流式（服务端后台顺序执行）
   * 复用 settings/model-convert/batch-lod 端点：与批量转换共用同一套源解析
   * （优先原始 PLY，无则降级到压缩源），逻辑零重复。
   * body: { model_ids: [id], only_missing: false }
   * —— 单模型按钮是用户显式指定，语义为「建/重建」：目录里残留上次建的 lod-meta.json
   *    （转换记录已删但产物还在）时必须强制重建，否则 only_missing=true 会静默跳过，
   *    出现"已提交却没有任何转换记录"的假死（2026-10-11 实锤）。批量转换仍传 true 保持幂等。
   */
  buildLod: (id: string, opts?: { webp_effort?: number; keep_intermediates?: boolean }) => {
    return axiosInstance.post<{ batch_id: string; message: string; total: number }>(
      '/settings/model-convert/batch-lod',
      {
        model_ids: [id],
        only_missing: false,
        webp_effort: opts?.webp_effort,
        keep_intermediates: opts?.keep_intermediates,
      },
    );
  },

  /**
   * 批量建造 LOD（模型列表勾选多行 → 一次提交一个服务端批次）。
   * only_missing=true 幂等：已建 LOD 的自动跳过，与「批量转 LOD」按钮的批量语义一致
   * （单模型 buildLod 用 false 是显式重建，语义不同，见其注释）。
   */
  buildLodBatch: (ids: string[], opts?: { webp_effort?: number; keep_intermediates?: boolean; onlyMissing?: boolean }) => {
    return axiosInstance.post<{ batch_id: string; message: string; total: number }>(
      '/settings/model-convert/batch-lod',
      {
        model_ids: ids,
        // ★ 2026-11-23：上传向导「本批立即转换」是用户显式指定 ⇒ 必须强制重建，
        //   否则目录里残留上次中断的残缺 lod-meta 时 only_missing=true 会静默跳过（假死）。
        only_missing: opts?.onlyMissing !== false,
        webp_effort: opts?.webp_effort,
        keep_intermediates: opts?.keep_intermediates,
      },
    );
  },

  /**
   * 查询 batch-lod 批次实时状态（前端轮询，显示建造中/完成/失败）
   * 返回 { batches: [{ batch_id, status, total, done, skipped, failed, current, last_error, summary }] }
   */
  lodStatus: () => {
    return axiosInstance.get<{ batches: Array<Record<string, unknown>> }>(
      '/settings/model-convert/batch-lod/status',
    );
  },

  /**
   * ★ 2026-11-23「暂不转换 LOD」：停掉该模型入库时自动排上的分级 LOD 建造（排队中直接出队、
   * 运行中终止子进程），并落 metadata_json.lod_deferred ⇒ 服务重启的孤儿清理不再自动重排它。
   * 用户诉求：批量提交时不想每个模型都去烧几小时转换，先入库、随时再点「立即转换」。
   * 后端任务 id 规则 = `auto-lod-` + model_id 前 8 位（与 auto_convert._lod_task 同源）。
   */
  deferLod: (id: string) => {
    return axiosInstance.post<{ success: boolean; task_id: string; deferred: boolean; message: string }>(
      `/settings/model-convert/defer-lod/${id}`,
    );
  },

  /** 打开模型文件所在目录（系统文件管理器，仅 /static-models/ 下路径） */
  openModelDir: (path: string) => {
    return axiosInstance.get<{ success: boolean; message: string }>(
      '/settings/model-convert/open-static-dir',
      { params: { path } },
    );
  },

  // ==================== 碰撞体（行走模式 walk 前置产物）2026-10-29 ====================
  /**
   * 生成/重建碰撞体（scene.voxel.json + .bin），服务端后台串行执行
   * （与 LOD 建造共用全机机器级锁排队，绝不并发抢 GPU）。
   * force=false 时已就绪的自动跳过（幂等）；水平 <5m 或无源文件的跳过并回报原因。
   * opts（P1 可调）：voxel_size 0.02~0.2 / carve_h ≥1.7 / carve_r ≥0.2 /
   *   fill_size 0.5~4 / fill_mode auto|room|outdoor|none（服务端还会再夹紧一次）
   */
  buildCollision: (
    ids: string[] | string,
    opts?: {
      force?: boolean;
      opts?: {
        voxel_size?: number;
        voxel_opacity?: number;
        carve_h?: number;
        carve_r?: number;
        fill_size?: number;
        fill_mode?: 'auto' | 'room' | 'outdoor' | 'none';
        /** 合成房间（碰撞专用稳定兜底）：用「地板+四周墙」空心壳代替 carve */
        room_mode?: boolean;
        room_wall_h?: number;
        /** 手填真实地面 Y（米，世界系，可负）；留空=自动判地面 */
        ground_y?: number | null;
        [k: string]: unknown;
      };
    },
  ) => {
    const modelIds = Array.isArray(ids) ? ids : [ids];
    return axiosInstance.post<{
      batch_id: string;
      total: number;
      skipped: Array<{ id: string; name: string; reason: string }>;
      message: string;
      /** 队列是否处于暂停（true 时任务不会开跑，需先「继续队列」） */
      queue_paused?: boolean;
      /** 共用目录模型已自动先转流式/LOD 的数量（转换完成后自动生成碰撞体） */
      streaming_scheduled?: number;
    }>('/settings/model-convert/build-collision', {
      model_ids: modelIds, force: opts?.force, opts: opts?.opts,
    });
  },

  /**
   * 【合成房间碰撞】单模型同步生成「地板+四周墙」空心壳碰撞体（碰撞专用稳定兜底）。
   * 先备份旧产物(.colbak)，walk_verdict 不达标自动回滚；不改渲染画面 / model_url / 源文件。
   */
  buildRoomCollision: (modelId: string, opts?: { wall_h?: number; voxel_size?: number; ground_y?: number | null }) =>
    axiosInstance.post<{
      ok: boolean; reason?: string; walk_area_m2?: number; floor_y?: number;
      voxel_size?: number; sec?: number; continuity?: number; size_bytes?: number; err?: string;
    }>('/settings/model-convert/build-room-collision', {
      model_id: modelId,
      wall_h: opts?.wall_h,
      voxel_size: opts?.voxel_size,
      ground_y: opts?.ground_y,
    }, { timeout: 600_000 }),

  /**
   * 碰撞体任务诊断日志（提交参数 / 每档尝试的 CLI 命令与统计 / 判定原因 / 失败原因）。
   * taskId 传任务 id（auto-col-xxxx）或 `_submit` 看提交入口汇总。
   */
  collisionLog: (taskId: string, lines = 300) =>
    axiosInstance.get<{ task_id: string; path: string; lines: string[]; message: string }>(
      `/settings/model-convert/build-collision/log/${encodeURIComponent(taskId)}`,
      { params: { lines } },
    ),

  /** 查询碰撞体生成批次状态（前端轮询显示生成中/排队中/完成/失败） */
  collisionStatus: () => {
    return axiosInstance.get<{ batches: Array<Record<string, any>> }>(
      '/settings/model-convert/build-collision/status',
    );
  },

  /**
   * 【批量 B】自动挑选全库「可生成碰撞体」的模型排队生成（无需手工勾选）
   * 服务端串行 + 项间空档，绝不影响前台；limit 默认 50。
   */
  buildCollisionAuto: (opts?: {
    limit?: number;
    opts?: {
      voxel_size?: number; carve_h?: number; carve_r?: number;
      fill_size?: number; fill_mode?: 'auto' | 'room' | 'outdoor' | 'none';
    };
  }) => {
    return axiosInstance.post<{
      batch_id: string; total: number; candidates: number; truncated: number;
      skipped: Array<{ id: string; name: string; reason: string }>;
      skipped_reasons?: Record<string, number>;
      message: string;
    }>('/settings/model-convert/build-collision/auto-batch', {
      limit: opts?.limit ?? 50, opts: opts?.opts,
    });
  },

  /** 碰撞体队列状态（暂停/自动生成开关） */
  collisionQueue: () => {
    return axiosInstance.get<{ paused: boolean; paused_at: string; reason: string; gap_sec: number; auto_build: boolean; auto_delay_sec: number }>(
      '/settings/model-convert/build-collision/queue',
    );
  },

  /**
   * 正在转换/生成的任务列表（模型名 + 类型 + 实时进度）。
   * 说明：列表页「转换中」已改为统计数字 + 筛选（更轻），本接口保留给转换记录/排障页使用。
   */
  activeConvertTasks: (limit = 30) => {
    return axiosInstance.get<{
      total: number;
      tasks: Array<{
        task_id: string; model_id: string | null; model_name: string;
        target_format: string; kind: 'collision' | 'lod' | 'streaming';
        status: string; progress: number; message: string;
        updated_at: string; file_name: string;
      }>;
    }>('/settings/model-convert/active-tasks', { params: { limit } });
  },

  /**
   * 生成任务总览：碰撞体（可生成/已就绪/不合格/未分析/进行中）+ LOD 待建数。
   * 列表页「执行生成」抽屉用它显示"还能生成多少、正在跑多少"。
   */
  generationOverview: () => {
    return axiosInstance.get<{
      total: number; ready: number; eligible: number; ineligible: number;
      unanalyzed: number; lod_pending: number; no_source: number;
      collision_running: number; lod_running: number;
      queue: { paused: boolean; gap_sec: number; auto_build: boolean };
    }>('/settings/model-convert/generation-overview');
  },

  /** LOD 批量建造（自动挑选：model_ids 传空 → 后端挑 approved 且未建 LOD 的大模型） */
  buildLodAuto: () => {
    return axiosInstance.post<{ batch_id: string; message: string; total: number }>(
      '/settings/model-convert/batch-lod',
      { model_ids: [], only_missing: true },
    );
  },

  /** 暂停/继续碰撞体生成队列（在「两个模型之间」生效，不打断已在跑的体素化） */
  collisionPause: (paused: boolean, reason?: string) => {
    return axiosInstance.post(
      paused ? '/settings/model-convert/build-collision/pause'
        : '/settings/model-convert/build-collision/resume',
      paused ? { reason } : {},
    );
  },

  /**
   * 批量探针：分析模型是否可生成碰撞体（结果写入 metadata_json.collision 供列表打标记）。
   * @param ids 指定模型；不传=全库 approved
   * @param onlyMissing true=只补未分析过的（增量）；false=全部重新分析（覆盖旧标记，口径变更后必用）
   */
  probeCollision: (ids?: string[], opts?: { onlyMissing?: boolean }) => {
    const body: Record<string, unknown> = {};
    if (ids && ids.length) body.model_ids = ids;
    body.only_missing = opts?.onlyMissing !== false;
    return axiosInstance.post<{
      probed: number;
      ready: number;
      eligible: number;
      skipped: number;
      truncated: number;
      message: string;
      results: Array<Record<string, any>>;
    }>('/settings/model-convert/probe-collision', body);
  },

  /**
   * 碰撞体闭环复审：判据升级后，用**生成时同一套口径**重算已有产物的 walk_ok/walk_issues/walk_metrics。
   * @param ids 指定模型；不传 = 全库 approved 且已有碰撞体的
   * @param apply false = 试运行（只出结论不落库）；true = 回写变化项
   * 缺生成期 size 的产物只出 partial 且不会被回写（跨口径回填会把正常产物误判成孤岛），
   * 这类要走「生成碰撞体」重建，size 随新产物一起落库。
   */
  collisionReaudit: (ids?: string[], apply = false) => {
    const body: Record<string, unknown> = { apply };
    if (ids && ids.length) body.model_ids = ids;
    return axiosInstance.post<{
      audited: number;
      full: number;
      partial: number;
      changed: number;
      written: number;
      skipped_no_product: number;
      truncated: number;
      applied: boolean;
      message: string;
      results: Array<Record<string, any>>;
    }>('/settings/model-convert/reaudit-collision', body);
  },
};

export default modelApi;
