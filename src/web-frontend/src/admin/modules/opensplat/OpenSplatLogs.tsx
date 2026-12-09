/**
 * OpenSplat 模型日志页签
 * 展示 OpenSplat 训练过程的任务列表与详细日志。
 * 日志持久化于 models/opensplat/_logs/<uid>.log，记录 COLMAP + OpenSplat 全流程，
 * 用于复盘与改进。
 *
 * 可靠性设计：
 *   - 自动重试（最多 3 次，指数退避）
 *   - 降级机制：getApiBase() 失败时自动回退到同域代理路径
 *   - 解决 "Failed to fetch" 因 localStorage 存储不可达旧地址导致的问题
 *   - 自动刷新（5s 轮询）：检测到 processing 任务后自动同步任务列表
 *   - 高频触发：训练任务启动（开始生成/导入精修）时立即 1s 刷新接上，输出稳定后自动停止
 */
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { Card, Table, Tag, Button, Space, Typography, Empty, Spin, Alert, Drawer, Tooltip, Popconfirm, Progress, Modal } from 'antd';
import { message } from '@/shared/message';
import {
  FileTextOutlined, ReloadOutlined, CheckCircleOutlined, CloseCircleOutlined, SyncOutlined,
  ClearOutlined, StopOutlined, FolderOpenOutlined,
  ApartmentOutlined, NodeIndexOutlined, ClusterOutlined, ThunderboltOutlined, CheckOutlined,
} from '@ant-design/icons';
import { buildApiUrl } from '../../../utils/apiConfig';
import { readSessionCache, writeSessionCache } from './sessionListCache';
import { tf } from '@/i18n/dict';

const { Text } = Typography;
const { Paragraph } = Typography;

/** 最大重试次数 */
const MAX_RETRIES = 3;
/** 重试延迟基数(ms) */
const RETRY_BASE_DELAY = 800;
/** ★ v2.22 高频刷新间隔（训练启动后 1s 接上） */
const FAST_REFRESH_MS = 1000;
/** 低频刷新间隔（稳定后 / 有进行中任务） */
const SLOW_REFRESH_MS = 5000;
/** 高频刷新持续时间（ms）→ 之后自动转为低频 */
const FAST_REFRESH_DURATION = 45_000;
const LOGS_CACHE_KEY = 'opensplat_logs_cache_v1';
const LOGS_CACHE_TTL = 10 * 60 * 1000;

interface LogsCache {
  tasks: any[];
  total: number;
  current: number;
  pageSize: number;
}

export const OpenSplatLogs: React.FC<{
  active?: boolean;
  trainingStartedTick?: number;
  logTabActivatedTick?: number;
}> = ({ active = true, trainingStartedTick = 0, logTabActivatedTick = 0 }) => {
  const activeRef = useRef(active);
  useEffect(() => { activeRef.current = active; }, [active]);
  const logsCacheRef = useRef<LogsCache | null>(readSessionCache<LogsCache>(LOGS_CACHE_KEY, LOGS_CACHE_TTL));
  const cachedLogs = logsCacheRef.current;
  const [loading, setLoading] = useState(!cachedLogs?.tasks?.length);
  const [tasks, setTasks] = useState<any[]>(cachedLogs?.tasks || []);
  const [logLoading, setLogLoading] = useState(false);
  const [currentTask, setCurrentTask] = useState<any | null>(null);
  const [logContent, setLogContent] = useState('');
  const [logError, setLogError] = useState<string | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [logMetrics, setLogMetrics] = useState<any>(null);
  const [logTotalLines, setLogTotalLines] = useState(0);
  const [logLoadingMore, setLogLoadingMore] = useState(false);
  const [fastRefreshing, setFastRefreshing] = useState(false);
  // ★ v2.28 批量删除日志
  const [logSelectedKeys, setLogSelectedKeys] = useState<React.Key[]>([]);
  const [batchDelLogLoading, setBatchDelLogLoading] = useState(false);
  // ★ v2.29 停止训练（按任务）
  const [stoppingTaskId, setStoppingTaskId] = useState<string | null>(null);
  // 2026-08-13：后端分页状态，日志翻页只加载当前页数据，避免任务多卡死
  const [pagination, setPagination] = useState({ current: cachedLogs?.current || 1, pageSize: cachedLogs?.pageSize || 8, total: cachedLogs?.total || 0 });
  // ★ 2026-08-13 质量修复：ensureAutoRefresh 用 useCallback([]) 缓存，setInterval 闭包会捕获首帧
  //   pagination，导致自动刷新永远拉第 1 页。用 ref 持有最新分页，消除陈旧闭包。
  const paginationRef = useRef(pagination);
  paginationRef.current = pagination;
  const tasksRef = useRef<any[]>([]);
  tasksRef.current = tasks;
  const retryCountRef = useRef(0);

  /** ★ v2.28 批量删除选中任务的日志文件 */
  const handleBatchDeleteLogs = async () => {
    if (logSelectedKeys.length === 0) { message.warning(tf('请先选择要删除的日志')); return; }
    setBatchDelLogLoading(true);
    try {
      const uids = logSelectedKeys.map((k) => String(k));
      const resp = await fetch(buildApiUrl('/api/v1/experimental/opensplat/logs/batch-delete'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uids }),
      });
      const d = await resp.json();
      if (resp.ok && d.success) {
        const totalFiles = d.deleted?.reduce((s: number, x: any) => s + (x.deleted_files || 0), 0) || 0;
        message.success(`已删除 ${d.deleted?.length || 0} 个任务的 ${totalFiles} 个日志文件`);
        setLogSelectedKeys([]);
        // ★ 2026-08-13 质量修复：删除后总数变化，避免停留在已空的末页
        const removed = d.deleted?.length || 0;
        const maxPage = Math.max(1, Math.ceil((pagination.total - removed) / pagination.pageSize));
        fetchTasks(Math.min(pagination.current, maxPage), pagination.pageSize);
      } else {
        message.error(d.detail || '批量删除失败');
      }
    } catch (e: any) {
      message.error(tf('批量删除日志失败:') + (e.message || '网络错误'));
    } finally {
      setBatchDelLogLoading(false);
    }
  };

  /** ★ v2.29 停止训练中的任务（早停并保存） */
  const handleStopTraining = async (task: any) => {
    const tid = task.task_id || task.uid;
    if (!tid) { message.warning(tf('无法获取任务ID')); return; }

    // 确认弹窗
    Modal.confirm({
      title: tf('确认停止训练？'),
      content: (
        <div>
          <p>{tf('任务')} <strong>{tid}</strong> {tf('正在训练中，停止后将：')}</p>
          <ul style={{ margin: 0, paddingLeft: 20 }}>
            <li>{tf('优雅收尾当前检查点（保存已训练的 PLY）')}</li>
            <li>{tf('写入 sidecar meta.json（可用于后续精修）')}</li>
            <li>{tf('标记为「已完成」状态（非取消/失败）')}</li>
          </ul>
        </div>
      ),
      okText: tf('确认停止'),
      cancelText: tf('继续训练'),
      okType: 'danger',
      icon: <StopOutlined />,
      onOk: async () => {
        setStoppingTaskId(tid);
        try {
          // ★ 2026-11-06（前端契约核对）：原来这里还并发 POST /api/v1/docker/containers/stop，
          //   但后端根本没有该路由（恒 404），且 early-stop 内部已在收尾时调用
          //   _cleanup_opensplat_docker_containers() 清理容器。保留它会永远走
          //   「Docker 关闭可能延迟」分支，等于界面谎报容器未关。
          const stopResp = await fetch(buildApiUrl(`/api/v1/experimental/task/${tid}/early-stop`), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
          });
          const stopOk = stopResp.ok;
          if (stopOk) {
            message.success(`任务 ${tid} 已停止（容器由后端收尾一并清理）`);
          } else {
            const d = await stopResp.json().catch(() => ({}));
            message.error(d.detail || tf('停止失败'));
          }
          fetchTasks(pagination.current, pagination.pageSize); // 刷新当前页
        } catch (e: any) {
          message.error(tf('停止请求异常:') + (e.message || ''));
        } finally {
          setStoppingTaskId(null);
        }
      },
    });
  };
  const abortRef = useRef<AbortController | null>(null);
  /** 自动刷新定时器（5s 轮询，有 processing 任务时保持活跃） */
  const autoRefreshTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  /** 高频刷新停止定时器（FAST_REFRESH_DURATION 后触发） */
  const fastStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const processingRef = useRef(false);
  /** ★ 修复 (2026-08-12)：请求进行中标志，去抖防止后端 9.5s 响应期间被多次 abort */
  const fetchingRef = useRef(false);

  /** 带重试+降级的 fetch 封装 */
  const fetchTasksWithFallback = useCallback(async (attempt: number = 0, page: number = pagination.current, pageSize: number = pagination.pageSize): Promise<any> => {
    // ★ 修复 (2026-08-12)：只在 attempt=0 时取消上一轮重试链，避免递归重试自我 abort 导致永远失败
    if (attempt === 0) {
      if (abortRef.current) abortRef.current.abort();
    }
    const ctrl = new AbortController();
    if (attempt === 0) abortRef.current = ctrl;

    // 使用 buildApiUrl 统一相对路径：getApiBase() 为空时走同域代理
    const params = new URLSearchParams();
    params.set('engine', 'opensplat');
    params.set('fast', '1');
    params.set('limit', String(pageSize));
    params.set('offset', String((page - 1) * pageSize));
    const url = buildApiUrl(`/api/v1/experimental/tasks?${params.toString()}`);

    console.log(`[Logs] fetch attempt=${attempt}/${MAX_RETRIES} url=${url}`);

    try {
      const resp = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      console.log('[Logs] OK, tasks=', data?.tasks?.length, 'total=', data?.total);
      return data;
    } catch (e: any) {
      // ★ 修复 (2026-08-12)：主动取消/组件卸载不应触发重试，否则会出现"面板已关闭但请求链还在跑"
      if (e?.name === 'AbortError' || ctrl.signal.aborted) {
        console.log(`[Logs] attempt=${attempt} aborted (signal=${ctrl.signal.aborted}), stop retry`);
        throw e;
      }
      console.warn(`[Logs] attempt=${attempt} failed:`, e?.message || e);

      if (attempt < MAX_RETRIES) {
        const delay = RETRY_BASE_DELAY * Math.pow(2, attempt);
        console.log(`[Logs] retry in ${delay}ms (fallback=${attempt > 0})`);
        await new Promise(r => setTimeout(r, delay));
        return fetchTasksWithFallback(attempt + 1, page, pageSize);
      }
      throw e;
    }
  }, [pagination.current, pagination.pageSize]);

  const fetchTasks = async (page?: number, pageSize?: number, force = false, silent = false) => {
    // ★ 修复 (2026-08-12)：请求去抖 —— 如果上一次还在飞，直接放弃本次（避免 9.5s 响应期间被 abort 链覆盖，永远拿不到数据）
    // ★ 但页签切换触发的强制刷新，应先 abort 旧请求再重新拉取
    if (fetchingRef.current) {
      if (!force) {
        console.log('[Logs] fetchTasks skipped: previous request in flight');
        return;
      }
      if (abortRef.current) {
        try { abortRef.current.abort(); } catch {}
        abortRef.current = null;
      }
    }
    fetchingRef.current = true;
    if (!silent || tasksRef.current.length === 0) setLoading(true);
    retryCountRef.current = 0;
    const targetPage = page ?? pagination.current;
    const targetSize = pageSize ?? pagination.pageSize;
    try {
      const data = await fetchTasksWithFallback(0, targetPage, targetSize);
      const nextTasks = data?.tasks || [];
      const nextTotal = data?.total ?? paginationRef.current.total;
      setTasks(nextTasks);
      setPagination({ current: targetPage, pageSize: targetSize, total: nextTotal });
      if (nextTasks.length || nextTotal > 0) {
        writeSessionCache(LOGS_CACHE_KEY, { tasks: nextTasks, total: nextTotal, current: targetPage, pageSize: targetSize });
      }
    } catch (e: any) {
      // ★ 修复 (2026-08-12)：AbortError 是组件卸载/重新挂载触发的主动取消，不是真错误，不弹 message.error（避免"切换Tab弹3条错误"）
      // 必须用标志位而不是 early-return，否则会跳过 finally 导致 setLoading(false) 不执行 → loading 永远卡死 → 页面空白
      if (e?.name === 'AbortError' || e?.message?.includes('aborted')) {
        console.log('[Logs] fetch aborted, silent ignore:', e?.message);
      } else {
        console.error('[Logs] all retries exhausted:', e);
        message.error(tf('加载任务列表失败：') + (e?.message || '请检查网络或刷新页面'));
      }
    } finally {
      if (!silent) setLoading(false);  // ★ 无论如何都解除 loading（防止页面卡白）
      fetchingRef.current = false;  // ★ 释放请求锁
    }
  };

  /** 自动刷新只拉“当前页活跃任务”的详情并局部替换，避免整表 loading/重拉 */
  const refreshActiveTasks = useCallback(async () => {
    const activeStatus = new Set(['processing', 'uploading', 'refining', 'running', 'queued']);
    const active = tasksRef.current.filter((t) => activeStatus.has(String(t?.status || '')));
    if (!active.length) return;
    const updates = await Promise.all(active.map(async (t) => {
      const tid = t.task_id || t.uid;
      if (!tid) return null;
      try {
        const resp = await fetch(buildApiUrl(`/api/v1/experimental/task/${encodeURIComponent(tid)}`), { cache: 'no-store' });
        if (!resp.ok) return null;
        return [String(tid), await resp.json()] as const;
      } catch {
        return null;
      }
    }));
    const patch = new Map(updates.filter(Boolean) as Array<readonly [string, any]>);
    if (!patch.size) return;
    setTasks((prev) => prev.map((t) => {
      const tid = String(t.task_id || t.uid || '');
      const next = patch.get(tid);
      return next ? { ...t, ...next, task_id: t.task_id || tid } : t;
    }));
  }, []);

  /** 启动/停止自动刷新：有 processing 任务时按给定间隔持续轮询 */
  const ensureAutoRefresh = useCallback((fast: boolean = false) => {
    if (!activeRef.current) { stopAutoRefresh(); return; }
    stopAutoRefresh();
    setFastRefreshing(fast);
    autoRefreshTimerRef.current = setInterval(() => {
      void refreshActiveTasks();
    }, fast ? FAST_REFRESH_MS : SLOW_REFRESH_MS);
    console.log(`[Logs] 启动自动刷新（${fast ? '1s 高频' : '5s 低频'}）`);
  }, [refreshActiveTasks]);

  const stopAutoRefresh = useCallback(() => {
    if (autoRefreshTimerRef.current) {
      clearInterval(autoRefreshTimerRef.current);
      autoRefreshTimerRef.current = null;
    }
    if (fastStopTimerRef.current) {
      clearTimeout(fastStopTimerRef.current);
      fastStopTimerRef.current = null;
    }
    setFastRefreshing(false);
  }, []);

  /** ★ v2.50 高频刷新（1s）：训练启动后接上，FAST_REFRESH_DURATION 后直接停止。
   *   不再转为 5s 低频——用户明确反馈"已经在训练中就不需要刷新列表"。
   *   训练中进度由生成页面自己的轮询负责；日志列表只需在状态变化时更新
   *   （生成页面轮询完成/失败时会触发 trainingStartedTick → 日志页签激活时 fetchTasks）。
   */
  const startFastRefresh = useCallback(() => {
    ensureAutoRefresh(true);
    if (fastStopTimerRef.current) clearTimeout(fastStopTimerRef.current);
    fastStopTimerRef.current = setTimeout(() => {
      // 高频结束后若日志页签仍在前台且有进行中任务，降到 5s 持续刷新；
      // 否则停止，避免隐藏页签/空闲时后台轮询。
      if (processingRef.current) ensureAutoRefresh(false);
      else stopAutoRefresh();
      console.log(`[Logs] 高频刷新结束（${FAST_REFRESH_DURATION / 1000}s）`);
    }, FAST_REFRESH_DURATION);
  }, [ensureAutoRefresh, stopAutoRefresh]);

  const hasProcessing = tasks.some((task) =>
    ['processing', 'uploading', 'refining', 'running', 'queued'].includes(String(task?.status || '')),
  );
  processingRef.current = hasProcessing;

  /** 只有日志页签可见且存在进行中任务时才轮询；隐藏页签不抢主线程 */
  useEffect(() => {
    if (active && hasProcessing) ensureAutoRefresh(false);
    else stopAutoRefresh();
    return () => stopAutoRefresh();
  }, [active, hasProcessing, ensureAutoRefresh, stopAutoRefresh]);

  /** ★ v2.50 首次加载：只 fetch 一次任务列表，不再因有 processing 任务而启动自动刷新。
   *   训练中进度由生成页面轮询负责；日志列表只需用户手动刷新或切页时更新。
   */
  useEffect(() => {
    if (!active) return;
    // force=true：StrictMode 双挂载/初次进入时，前一个请求的 abort 不应把第二次
    // fetch 以“上一请求在飞”为由跳过，否则日志页会稳定显示“暂无任务”。
    // 有首屏缓存时静默刷新，避免冷启动 4~9s 磁盘扫描把列表卡成空白
    const hasCache = !!logsCacheRef.current?.tasks?.length;
    // StrictMode 会 mount → cleanup → mount；延迟 50ms 让第一次 cleanup 取消定时器，
    // 只让最终挂载发一次请求，避免两个 fetch 互相 abort 后停在“暂无”。
    const loadTimer = window.setTimeout(() => {
      fetchTasks(paginationRef.current.current, paginationRef.current.pageSize, true, hasCache);
    }, 50);
    // ★ 修复 (2026-08-12)：组件卸载时取消未完成的请求和重试链
    return () => {
      window.clearTimeout(loadTimer);
      if (abortRef.current) {
        abortRef.current.abort();
        abortRef.current = null;
      }
      stopAutoRefresh();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** ★ 2026-12-01 稳定性：tick 类信号只响应“变化”，避免挂载时与首载 fetch 重复触发导致列表闪跳 */
  const lastTrainingTickRef = useRef(trainingStartedTick);
  const lastLogTickRef = useRef(logTabActivatedTick);

  /** ★ v2.26 外部注入刷新信号（由 OpenSplatTabs 在切换到 logs tab 时触发）：
   *    每次切换到模型日志页签时强制刷新一次任务列表，确保当前训练任务立即可见。
   *    ★ v2.50 不再因有 processing 任务而启动低频刷新——只刷新一次。
   */
  useEffect(() => {
    if (!active || trainingStartedTick <= 0 || trainingStartedTick === lastTrainingTickRef.current) return;
    lastTrainingTickRef.current = trainingStartedTick;
    console.log('[Logs] 接收到训练启动/切页信号，立即刷新任务列表（单次）');
    fetchTasks(paginationRef.current.current, paginationRef.current.pageSize, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, trainingStartedTick]);

  /** ★ v2.26 切换到日志页签时的刷新信号：强制刷新任务列表（仅单次，不启动自动刷新） */
  useEffect(() => {
    if (!active || logTabActivatedTick <= 0 || logTabActivatedTick === lastLogTickRef.current) return;
    lastLogTickRef.current = logTabActivatedTick;
    console.log('[Logs] 日志页签被激活，强制刷新任务列表（单次）');
    fetchTasks(paginationRef.current.current, paginationRef.current.pageSize, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, logTabActivatedTick]);

  /** ★ v2.22 训练启动信号：每次 tick 变化 → 立即以 1s 高频刷新接上 */
  const lastFastTickRef = useRef(trainingStartedTick);
  useEffect(() => {
    if (!active || trainingStartedTick <= 0 || trainingStartedTick === lastFastTickRef.current) return;
    lastFastTickRef.current = trainingStartedTick;
    console.log('[Logs] 接收到训练启动信号，立即 1s 高频刷新');
    startFastRefresh();
    return () => { /* 不在此清理，让高频自然结束 */ };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, trainingStartedTick]);

  /** ★ 2026-12-01 稳定性：总数为 0 或变少时把页码收敛到有效页，避免空白页/跳页 */
  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil((pagination.total || 0) / pagination.pageSize));
    if (pagination.current > maxPage) {
      setPagination((prev) => ({ ...prev, current: maxPage }));
    }
  }, [pagination.total, pagination.current, pagination.pageSize]);

  const openLog = async (task: any) => {
    setCurrentTask(task);
    setDrawerOpen(true);
    setLogLoading(true);
    setLogError(null);
    setLogContent('');
    setLogMetrics(null);
    setLogTotalLines(0);
    try {
      const uid = task.task_id || task.uid;
      const resp = await fetch(buildApiUrl(`/api/v1/experimental/task/${uid}/log`));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setLogContent(data?.log || '(暂无日志内容)');
      setLogMetrics(data?.metrics || null);
      setLogTotalLines(data?.total_lines || 0);
      if (data?.error) setLogError(data.error);
    } catch (e: any) {
      setLogError(e?.message || '读取日志失败');
    } finally {
      setLogLoading(false);
    }
  };

  /** ★ v2.40 打开任务关联的文件目录（PLY / 工作目录 / 日志）
   *  dirType: 'work'=模型工作目录 | 'root'=模型主目录 | 'log'=日志目录(唯一真源)
   */
  const openDirectory = async (task: any, dirType: 'work' | 'root' | 'log' = 'work') => {
    // 提取纯 uid（去掉 opensplat_ 前缀）
    const rawId = task.task_id || task.uid || '';
    const uid = rawId.replace(/^opensplat_/, '');

    let targetPath: string;
    if (dirType === 'log') {
      // ★ 日志文件直接在 backend/logs/opensplat/ 下（如 c41af26d.log），不是子目录
      // 所以打开日志目录本身，让用户看到所有 .log 文件
      targetPath = 'backend/logs/opensplat';
    } else if (dirType === 'work' && uid) {
      targetPath = `models/opensplat/_work_opensplat_${uid}`;
    } else {
      targetPath = 'models/opensplat'; // 默认：主目录
    }

    try {
      const resp = await fetch(buildApiUrl('/api/v1/experimental/opensplat/open-dir'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: targetPath }),
      });
      if (resp.ok) {
        message.success(tf('已打开文件目录'));
      } else {
        const d = await resp.json().catch(() => ({}));
        message.error(d.detail || '打开目录失败');
      }
    } catch (e: any) {
      message.error(tf('请求异常:') + (e.message || ''));
    }
  };

  // 指标卡片数据（结构化提炼，供快速复盘）
  const metricCards = logMetrics ? [
    { label: tf('参与图片'), value: logMetrics.image_count, unit: '张' },
    { label: tf('注册图片'), value: logMetrics.register_images, unit: '张' },
    { label: tf('训练步数'), value: logMetrics.train_steps, unit: '步' },
    { label: tf('最终 Loss'), value: logMetrics.final_loss, unit: '' },
    { label: tf('最优 Loss'), value: logMetrics.best_loss, unit: '' },
    { label: tf('最终高斯数'), value: logMetrics.final_gauss_count, unit: '' },
    { label: tf('新增高斯'), value: logMetrics.gauss_added, unit: '' },
    { label: tf('剔除高斯'), value: logMetrics.gauss_culled, unit: '' },
    { label: tf('BA 迭代'), value: logMetrics.ba_iterations, unit: '次' },
    { label: tf('BA 误差'), value: logMetrics.ba_final_cost, unit: 'px' },
    // v1.3 精修 / SSIM 门禁指标（有精修日志时展示）
    { label: tf('源步数'), value: logMetrics.refine_source_step, unit: '步' },
    { label: tf('有效总步数'), value: logMetrics.refine_effective_n, unit: '步' },
    { label: tf('高斯 before→after'), value: logMetrics.refine_source_gauss && logMetrics.refine_output_gauss
        ? `${Number(logMetrics.refine_source_gauss).toLocaleString()}→${Number(logMetrics.refine_output_gauss).toLocaleString()}` : undefined, unit: '' },
    { label: 'SSIM before→after', value: logMetrics.ssim_before != null && logMetrics.ssim_after != null
        ? `${Number(logMetrics.ssim_before).toFixed(3)}→${Number(logMetrics.ssim_after).toFixed(3)}${logMetrics.ssim_improved ? ' ▲' : ''}` : undefined, unit: '' },
    { label: 'PSNR before→after', value: logMetrics.psnr_before != null && logMetrics.psnr_after != null
        ? `${Number(logMetrics.psnr_before).toFixed(1)}→${Number(logMetrics.psnr_after).toFixed(1)}` : undefined, unit: 'dB' },
  ].filter((c) => c.value !== undefined && c.value !== null && c.value !== 0 && c.value !== '') : [];

  const loadMoreLog = async () => {
    if (!currentTask || logLoadingMore) return;
    setLogLoadingMore(true);
    try {
      const uid = currentTask.task_id || currentTask.uid;
      // 请求更多行（offset 增加），后端返回末尾 max_chars 字符
      const resp = await fetch(buildApiUrl(`/api/v1/experimental/task/${uid}/log?offset=${logTotalLines}`));
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      // 拼接：保留现有 + 追加新请求到的
      setLogContent((prev) => prev + '\n' + (data?.log || ''));
      if (data?.total_lines) setLogTotalLines(data.total_lines);
    } catch (e: any) {
      message.error(tf('加载更多日志失败：') + (e?.message || ''));
    } finally {
      setLogLoadingMore(false);
    }
  };

  const statusTag = (s: string) => {
    if (s === 'completed') return <Tag color="green" icon={<CheckCircleOutlined />}>{tf('完成')}</Tag>;
    if (s === 'failed') return <Tag color="red" icon={<CloseCircleOutlined />}>{tf('失败')}</Tag>;
    if (s === 'processing') return <Tag color="blue" icon={<SyncOutlined spin />}>{tf('训练中')}</Tag>;
    return <Tag>{s || '—'}</Tag>;
  };

  const columns: any[] = [
    {
      title: tf('任务'), key: 'id', width: 210, ellipsis: true,
      render: (_: any, r: any) => (
        // ★ 规范命名：label = {模型名}_{res}d{densify}i{iters}_{时间}（后端 _resolve_task_label）；
        //   历史任务无 label 时回退裸 uid，tooltip 永远显示真实 uid 便于排查
        <Tooltip title={`${r.task_id || r.uid}${r.label ? ` · ${r.label}` : ''}`}>
          <div style={{ display: 'flex', flexDirection: 'column', lineHeight: 1.25, minWidth: 0 }}>
            <Text strong style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {r.label || r.task_id || r.uid}
            </Text>
            {r.label ? (
              <Text type="secondary" style={{ fontSize: 10, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {r.task_id || r.uid}
              </Text>
            ) : null}
          </div>
        </Tooltip>
      ),
    },
    {
      title: tf('状态'), key: 'status', width: 160,
      render: (_: any, r: any) => {
        const isProcessing = r.status === 'processing';
        // ★ 单一进度真源：用 step_info 重算 floor(step/total*100)，与日志抽屉/面板进度完全对齐
        //   （后端 round 与前端 floor 在跨过半步时会有 1% 误差，导致「列表 42% / 抽屉 41%」不一致）
        const stepInfoStr: string = r.step_info || '';
        const sm = stepInfoStr.match(/(\d+)\/(\d+)/);
        let progress = Number(r.progress) || 0;
        if (sm) {
          const cur = Number(sm[1]);
          const tot = Number(sm[2]);
          if (tot > 0) progress = Math.max(progress, Math.floor((cur * 100) / tot));
        }
        return (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 120 }}>
            {statusTag(r.status)}
            {/* ★ v2.29 训练中任务显示进度条 */}
            {isProcessing && progress > 0 && (
              <Progress
                percent={Math.min(progress, 99)}
                size="small"
                strokeColor={progress >= 75 ? '#52c41a' : progress >= 40 ? '#1890ff' : '#faad14'}
                style={{ marginBottom: 0 }}
              />
            )}
            {isProcessing && (!progress || progress <= 0) && (
              <Text type="secondary" style={{ fontSize: 10 }}>{tf('准备中...')}</Text>
            )}
            {/* 显示阶段信息（如果有） */}
            {r.phase && isProcessing && (
              <Tooltip title={r.message || ''}>
                <Text type="secondary" style={{ fontSize: 10, maxWidth: 140, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', display: 'block' }}>
                  阶段: {r.phase}
                </Text>
              </Tooltip>
            )}
          </div>
        );
      },
    },
    {
      title: tf('设备'), key: 'device', width: 70,
      render: (_: any, r: any) => r.device ? <Tag style={{ margin: 0 }}>{String(r.device).toUpperCase()}</Tag> : <Text type="secondary">—</Text>,
    },
    {
      title: tf('迭代'), key: 'iters', width: 70,
      render: (_: any, r: any) => {
        // CPU-native 行只落 total_iters/step_info，旧实现只读 iters 导致整列显示「—」
        const total = Number(r.iters ?? r.total_iters ?? (typeof r.step_info === 'string' ? r.step_info.split('/')[1] : 0));
        return total > 0 ? <Text style={{ fontSize: 12 }}>{total.toLocaleString()}</Text> : <Text type="secondary">—</Text>;
      },
    },
    {
      title: tf('开始时间'), key: 'started_at', width: 155,
      render: (_: any, r: any) => <Text style={{ fontSize: 12 }}>{r.started_at || r.created_at || '—'}</Text>,
    },
    {
      title: tf('结束时间'), key: 'finished_at', width: 155,
      render: (_: any, r: any) => <Text style={{ fontSize: 12 }}>{r.finished_at || '—'}</Text>,
    },
    {
      title: tf('操作'), key: 'action', width: 220, fixed: 'right',
      render: (_: any, r: any) => {
        const isProcessing = r.status === 'processing';
        const tid = r.task_id || r.uid;
        return (
          <Space size={4}>
            {/* 打开日志目录 */}
            <Tooltip title={tf('打开日志目录')}>
              <Button
                size="small"
                icon={<FolderOpenOutlined />}
                onClick={() => openDirectory(r, 'log')}
                style={{ fontSize: 11 }}
              >
                目录
              </Button>
            </Tooltip>
            <Button size="small" icon={<FileTextOutlined />} onClick={() => openLog(r)} style={{ fontSize: 11 }}>
              日志
            </Button>
            {isProcessing && (
              <Button
                size="small"
                danger
                icon={<StopOutlined />}
                loading={stoppingTaskId === tid}
                onClick={() => handleStopTraining(r)}
                style={{ fontSize: 11 }}
              >
                停止
              </Button>
            )}
          </Space>
        );
      },
    },
  ];

  return (
    <Card
      title={<Space><FileTextOutlined style={{ color: '#764ba2' }} /> OpenSplat 训练日志</Space>}
      extra={
        <Space size={8}>
          {/* ★ v2.28 批量删除日志 */}
          <Popconfirm
            title={logSelectedKeys.length > 0 ? `确认批量删除 ${logSelectedKeys.length} 个日志？` : '请先勾选要删除的日志'}
            description={tf('只删除 .log 文件，不影响 PLY 模型和工作目录')}
            onConfirm={handleBatchDeleteLogs}
            okText="确认删除"
            cancelText="取消"
            okButtonProps={{ danger: true, disabled: logSelectedKeys.length === 0 }}
          >
            <Button
              size="small" danger icon={<ClearOutlined />}
              loading={batchDelLogLoading}
              disabled={logSelectedKeys.length === 0}
            >
              批量删日志{logSelectedKeys.length > 0 ? `(${logSelectedKeys.length})` : ''}
            </Button>
          </Popconfirm>
          {autoRefreshTimerRef.current && (
            <Tag color={fastRefreshing ? 'purple' : 'blue'} style={{ margin: 0, fontSize: 11 }}>
              <SyncOutlined spin /> {fastRefreshing ? '1s 高频刷新中' : '自动刷新中'}
            </Tag>
          )}
          <Button size="small" icon={<ReloadOutlined />} onClick={() => fetchTasks(pagination.current, pagination.pageSize)}>{tf('刷新')}</Button>
        </Space>
      }
    >
      <Alert
        type="info"
        showIcon
        style={{ marginBottom: 14 }}
        message="日志记录了 COLMAP SfM + OpenSplat 训练的完整过程（特征提取、匹配、BA、逐步 loss、AI 早停/筛选），对后续改进很有帮助。"
      />
      <Spin spinning={loading}>
        <Table
          rowKey="task_id"
          rowSelection={{
            selectedRowKeys: logSelectedKeys,
            onChange: (keys) => setLogSelectedKeys(keys),
          }}
          columns={columns}
          dataSource={tasks}
          pagination={{
            current: pagination.current,
            pageSize: pagination.pageSize,
            total: pagination.total,
            showTotal: (t) => `共 ${t} 个任务`,
          }}
          onChange={(p) => fetchTasks(p.current, p.pageSize)}
          locale={{ emptyText: loading ? <div style={{ padding: 24, color: '#94a3b8' }}><Spin size="small" /> {tf('正在读取训练任务…')}</div> : <Empty description={tf('暂无训练任务记录')} /> }}
          scroll={{ x: 800 }}
        />
      </Spin>

      {/* 日志查看抽屉 */}
      <Drawer
        title={currentTask ? `训练日志：${(currentTask as any).label || currentTask.task_id || currentTask.uid}` : '训练日志'}
        placement="right"
        width={760}
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
      >
        {logError && <Alert type="warning" message="日志提示" description={logError} showIcon style={{ marginBottom: 8 }} />}

        {/* 任务消息（单行紧凑显示） */}
        {currentTask?.message && (
          <div style={{
            fontSize: 11, color: '#475569', lineHeight: 1.4,
            maxHeight: 40, overflowY: 'auto', whiteSpace: 'pre-wrap',
            wordBreak: 'break-all', marginBottom: 8,
            padding: '4px 8px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 6,
          }}>
            {currentTask.message}
          </div>
        )}

        {/* ★ 紧凑合并：任务状态 + 训练阶段进度条（一体化头部） */}
        {logContent && (() => {
          // 解析日志中的 PROGRESS 行，提取当前阶段和步数
          // ★ 日志格式：PROGRESS-<id> step=<cur>/<total> 或 PROGRESS=<pct> colmap=<stage>
          //   兼容两种格式（旧版 PROGRESS=0 / 新版 PROGRESS-17）
          const lines = logContent.split('\n');
          const progressLines = lines.filter(l => /\bPROGRESS\b.*\bstep=/.test(l) || /\bPROGRESS=\d+\b.*\bcolmap=/.test(l));
          const lastProgress = progressLines[progressLines.length - 1] || '';
          // 阶段判定：COLMAP / SfM / Training / Done
          let currentPhase = 'idle';
          let stepInfo = '';
          let totalSteps = 0;
          let currentStep = 0;
          if (lastProgress) {
            const stepMatch = lastProgress.match(/step=(\d+)\/(\d+)/);
            if (stepMatch) {
              currentStep = Number(stepMatch[1]);
              totalSteps = Number(stepMatch[2]);
              stepInfo = `${currentStep.toLocaleString()}/${totalSteps.toLocaleString()}`;
            }
            if (lastProgress.includes('COLMAP') || lastProgress.includes('colmap=')) {
              if (lastProgress.includes('feature_extractor')) currentPhase = 'colmap_feature';
              else if (lastProgress.includes('exhaustive_matcher') || lastProgress.includes('match')) currentPhase = 'colmap_matcher';
              else if (lastProgress.includes('mapper') || lastProgress.includes('sparse')) currentPhase = 'colmap_mapper';
              else currentPhase = 'colmap';
            } else if (lastProgress.includes('Resume') || lastProgress.includes('opensplat') || stepMatch) {
              // ★ 兜底：只要解析到 step=X/Y 就判定为训练阶段（覆盖日志格式变化导致的漏判）
              currentPhase = 'training';
            }
          }
          // 从任务状态判断完成
          if (currentTask?.status === 'completed' || currentTask?.state === 'completed') {
            currentPhase = 'done';
          } else if (currentTask?.status === 'failed' || currentTask?.status === 'error') {
            currentPhase = 'failed';
          }
          // 阶段定义
          const phases = [
            { key: 'colmap_feature', label: tf('COLMAP 特征提取'), icon: <ApartmentOutlined />, color: '#f59e0b' },
            { key: 'colmap_matcher', label: tf('COLMAP 匹配'), icon: <NodeIndexOutlined />, color: '#f97316' },
            { key: 'colmap_mapper', label: tf('COLMAP 稀疏重建'), icon: <ClusterOutlined />, color: '#ef4444' },
            { key: 'training', label: tf('OpenSplat 训练'), icon: <ThunderboltOutlined />, color: '#6366f1' },
            { key: 'done', label: tf('已完成'), icon: <CheckCircleOutlined />, color: '#22c55e' },
            { key: 'failed', label: tf('失败/已停止'), icon: <CloseCircleOutlined />, color: '#ef4444' },
          ];
          // 找到当前阶段索引
          const phaseKeys = phases.map(p => p.key);
          const currentIdx = Math.max(phaseKeys.indexOf(currentPhase), 0);
          const pct = totalSteps > 0 ? Math.floor((currentStep * 100) / totalSteps) : 0;
          return (
            <div style={{ marginBottom: 8, padding: '8px 12px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
              {/* 第一行：状态 Tags + 步数 + 进度百分比（合并原状态信息栏） */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <Space wrap size={[4, 4]}>
                  {currentTask && statusTag(currentTask.status)}
                  {currentTask?.device && <Tag style={{ fontSize: 11, margin: 0 }}>{String(currentTask.device).toUpperCase()}</Tag>}
                  {(currentTask?.iters || currentTask?.total_iters) && <Tag style={{ fontSize: 11, margin: 0 }}>迭代 {currentTask.iters || currentTask.total_iters}</Tag>}
                  {currentTask?.result_url && <Tag color="blue" style={{ fontSize: 11, margin: 0 }}>{tf('已出结果')}</Tag>}
                </Space>
                {stepInfo && (
                  <Tag color={currentPhase === 'training' ? 'blue' : 'default'} style={{ fontSize: 11, margin: 0 }}>
                    步数 {stepInfo} ({pct}%)
                  </Tag>
                )}
              </div>
              {/* 第二行：阶段步骤条 */}
              <div style={{ display: 'flex', alignItems: 'center', gap: 0 }}>
                {phases.slice(0, 5).map((p, i) => {
                  const isActive = i === currentIdx && currentPhase !== 'done' && currentPhase !== 'failed';
                  const isDone = i < currentIdx || currentPhase === 'done';
                  const isCurrentFailed = i === currentIdx && currentPhase === 'failed';
                  return (
                    <React.Fragment key={p.key}>
                      <div style={{
                        display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 3,
                        minWidth: 70,
                      }}>
                        <div style={{
                          width: 28, height: 28, borderRadius: '50%',
                          background: isDone ? p.color : (isActive || isCurrentFailed) ? p.color + '20' : '#e2e8f0',
                          border: `2px solid ${isDone ? p.color : (isActive ? p.color : '#cbd5e1')}`,
                          display: 'flex', alignItems: 'center', justifyContent: 'center',
                          fontSize: 12, color: isDone ? '#fff' : (isActive || isCurrentFailed ? p.color : '#94a3b8'),
                          transition: 'all 0.3s',
                        }}>
                          {isDone ? <CheckOutlined /> : React.cloneElement(p.icon, { style: { fontSize: 13 } })}
                        </div>
                        <span style={{
                          fontSize: 9.5, color: isDone ? p.color : (isActive ? p.color : '#94a3b8'),
                          fontWeight: isActive ? 600 : 400, textAlign: 'center', lineHeight: 1.2,
                        }}>{p.label}</span>
                      </div>
                      {/* 连线 */}
                      {i < 4 && (
                        <div style={{
                          flex: 1, height: 2,
                          background: i < currentIdx || currentPhase === 'done'
                            ? `linear-gradient(90deg, ${phases[i].color}, ${phases[i+1].color})`
                            : '#e2e8f0',
                          margin: '0 2px',
                          marginTop: -18,
                        }} />
                      )}
                    </React.Fragment>
                  );
                })}
              </div>
              {/* 当前进度条（训练阶段显示详细步数进度） */}
              {(currentPhase === 'training' || currentPhase === 'done' || currentPhase === 'failed') && totalSteps > 0 && (
                <div style={{ marginTop: 6 }}>
                  <Progress
                    percent={Math.min(pct, 100)}
                    size="small"
                    status={currentPhase === 'failed' ? 'exception' : (currentPhase === 'done' ? 'success' : 'active')}
                    strokeColor={currentPhase === 'training'
                      ? { from: '#6366f1', to: '#8b5cf6' }
                      : currentPhase === 'done' ? '#22c55e' : '#ef4444'}
                    format={(percent) => `${percent}%`}
                  />
                </div>
              )}
              {/* 指标卡片（如果有，紧凑内联） */}
              {metricCards.length > 0 && (
                <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                  {metricCards.slice(0, 4).map((c) => (
                    <div key={c.label} style={{
                      background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6, padding: '4px 8px',
                      fontSize: 11,
                    }}>
                      <span style={{ color: '#94a3b8' }}>{c.label}</span>{' '}
                      <span style={{ fontWeight: 700, color: '#4338ca' }}>
                        {typeof c.value === 'number' && c.value > 1000 ? c.value.toLocaleString() : c.value}
                        {c.unit}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
        <Spin spinning={logLoading}>
          <Paragraph
            style={{
              background: '#0f172a', color: '#a5f3fc', padding: 12, borderRadius: 8,
              fontFamily: 'Consolas, Menlo, monospace', fontSize: 11.5, lineHeight: 1.55,
              maxHeight: 'calc(100vh - 200px)', overflow: 'auto', whiteSpace: 'pre-wrap',
            }}
          >
            {logContent || '(日志加载中或为空)'}
          </Paragraph>
          {logTotalLines > 0 && (
            <Button
              type="dashed"
              block
              loading={logLoadingMore}
              onClick={loadMoreLog}
              style={{ marginTop: 8 }}
            >
              加载更早的日志（当前已显示部分）
            </Button>
          )}
        </Spin>
      </Drawer>
    </Card>
  );
};

export default OpenSplatLogs;
