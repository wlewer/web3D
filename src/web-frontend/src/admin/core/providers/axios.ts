/**
 * Web3D Admin - Axios 实例配置
 * 
 * 提供统一的 HTTP 客户端，包含拦截器、自动 token 刷新、错误处理等
 */

import axios, { type AxiosInstance, type AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { isCircuitOpen, recordSuccess, recordNetworkFailure, recordHttpResponse, circuitRemainMs } from './netCircuit';
import { message } from '@/shared/message';
import { reportError, isCanceledError } from '@/core/errors/errorReporter';

// 扩展 axios 配置：silent=true 的后台同步（会话记忆等）失败不弹 toast、不进异常采集
declare module 'axios' {
  interface AxiosRequestConfig {
    silent?: boolean;
  }
}
import { dictLookup } from '@/i18n/dict';

// ===== snake_case → camelCase 转换 =====
function snakeToCamel(str: string): string {
  return str.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
}

// 这些 key 对应的值是「后端约定的结构化 JSON」——内部 key 名（如 products[].nameZh、
// renderConfig.cameraPos）是前后端约定的具体字段，不能被自动 snake→camel 转换。
// 否则前端读 m.metadata_json 拿到的是 m.metadataJson，而 metadataJson.products[].name_zh
// 会被进一步转成 metadataJson.products[].nameZh，导致后续字段访问全错位。
const PASSTHROUGH_KEYS = new Set([
  'metadata_json', 'metadataJson',
  'render_config', 'renderConfig',
  'product_tags', 'productTags',
  'transform_json', 'transformJson',
]);

function transformKeys(obj: any): any {
  if (obj === null || obj === undefined) return obj;
  if (Array.isArray(obj)) return obj.map(transformKeys);
  if (typeof obj === 'object' && !(obj instanceof Date)) {
    const result: Record<string, any> = {};
    for (const [key, value] of Object.entries(obj)) {
      const camel = snakeToCamel(key);
      // ★ v1.7 关键修复：白名单内的 key 原样保留，内部结构不递归转换 key 名
      //   但**仍要同步生成 camelCase key**，让 axios 消费端按约定读到 metadataJson
      //   等 camel 字段；否则前端 (fullModel as any).metadataJson 会是 undefined。
      if (PASSTHROUGH_KEYS.has(key)) {
        result[key] = value;
        if (camel !== key) {
          result[camel] = value;
        }
        continue;
      }
      const v = transformKeys(value);
      // ★ 同时保留原 key 与 camelCase key，前端两种写法都能读到
      //   这样避免逐个改前端组件的字段名（项目已有大量代码用 snake_case）
      result[camel] = v;
      if (camel !== key) result[key] = v;
    }
    return result;
  }
  return obj;
}

// 扩展 AxiosRequestConfig 以支持 metadata 和重试标记
declare module 'axios' {
  interface InternalAxiosRequestConfig {
    metadata?: {
      startTime: Date;
    };
    _retry?: boolean;
    /** 断网/超时的幂等重试计数（2026-11-13） */
    _netRetry?: number;
  }
}

// API 基础 URL（从环境变量读取，默认走 Vite 代理）
// 注：使用相对路径 /api/v1 避免跨域请求，Vite 开发服务器会自动代理到后端
const API_BASE_URL = '/api/v1';
console.log('[Axios] baseURL:', API_BASE_URL, '(from:', import.meta.env.VITE_API_BASE_URL || 'default', ')');

// 创建 Axios 实例
const axiosInstance: AxiosInstance = axios.create({
  baseURL: API_BASE_URL,
  timeout: 30000, // 30秒超时
  headers: {
    'Content-Type': 'application/json',
  },
});

// ===== Token 刷新队列（防止并发刷新） =====
let isRefreshing = false;
let failedQueue: Array<{
  resolve: (token: string) => void;
  reject: (error: any) => void;
}> = [];

/**
 * 处理刷新队列：刷新成功时重新发送所有挂起请求，失败时全部拒绝
 */
function processQueue(error: any, token: string | null = null) {
  failedQueue.forEach(({ resolve, reject }) => {
    if (error) {
      reject(error);
    } else {
      resolve(token as string);
    }
  });
  failedQueue = [];
}

/**
 * 执行 token 刷新
 * 返回新的 access_token，失败抛出异常
 */
async function refreshAccessToken(): Promise<string> {
  const refreshToken = localStorage.getItem('refresh_token');
  if (!refreshToken) {
    throw new Error('No refresh token available');
  }

  // 使用原生 axios（绕过拦截器，避免循环）
  const response = await axios.post(`${API_BASE_URL}/auth/refresh`, {
    refresh_token: refreshToken,
  });

  const resData = response.data;
  const tokenData = resData.data || resData;
  const newAccessToken = tokenData.access_token;
  const newRefreshToken = tokenData.refresh_token;

  if (!newAccessToken) {
    throw new Error('Refresh response missing access_token');
  }

  // 更新本地存储
  localStorage.setItem('access_token', newAccessToken);
  if (newRefreshToken) {
    localStorage.setItem('refresh_token', newRefreshToken);
  }

  console.log('[Token] Access token refreshed successfully');
  return newAccessToken;
}

/**
 * 执行登出并跳转登录页
 */
function doLogout() {
  localStorage.removeItem('access_token');
  localStorage.removeItem('refresh_token');
  localStorage.removeItem('user_info');
  // 避免重复跳转
  if (!window.location.pathname.includes('/admin/login')) {
    message.warning('登录已过期，请重新登录');
    window.location.href = '/admin/login';
  }
}

// ===== 请求拦截器 =====
axiosInstance.interceptors.request.use(
  (config: InternalAxiosRequestConfig) => {
    // ★ 熔断：后端连续无响应时，新请求直接快速失败，避免请求风暴把渲染进程打满
    if (isCircuitOpen(config.url)) {
      const circuitErr = new axios.AxiosError(
        `后端暂时不可用（熔断中，约 ${Math.ceil(circuitRemainMs() / 1000)}s 后重试）`,
        'ERR_NETWORK',
        config as never,
      ) as AxiosError;
      return Promise.reject(circuitErr);
    }

    // 从 localStorage 获取 token
    const token = localStorage.getItem('access_token');

    // ★ 后端固定文案 i18n：把当前界面语言带给后端，后端在响应出口翻译 HTTPException.detail
    //   （后端只读本地 locales/*.json，零 API 依赖；未命中回落中文）
    if (config.headers) {
      const lang = localStorage.getItem('language') || 'zh-CN';
      config.headers['Accept-Language'] = lang;
    }

    if (token && config.headers) {
      config.headers.Authorization = `Bearer ${token}`;
      // 只报摘要，不打印 token（安全 + 避免请求风暴时刷爆控制台拖慢渲染进程）
      if (import.meta.env.DEV) console.debug('[Axios]', (config.baseURL ?? '') + (config.url ?? ''));
    } else {
      if (import.meta.env.DEV) console.debug('[Axios] 无 token', (config.baseURL ?? '') + (config.url ?? ''));
    }

    // 添加请求时间戳（用于调试）
    config.metadata = { startTime: new Date() };

    return config;
  },
  (error: AxiosError) => {
    console.error('[Request Error]', error);
    return Promise.reject(error);
  }
);

// ===== 响应拦截器 =====
axiosInstance.interceptors.response.use(
  (response) => {
    recordSuccess();
    // 计算请求耗时
    const endTime = new Date();
    const startTime = response.config.metadata?.startTime || endTime;
    const duration = endTime.getTime() - startTime.getTime();
    // 全局转换 snake_case → camelCase（后端返回 snake_case，前端 IModel 等用 camelCase）
    // ★ 2026-10-25 排除 Blob：Blob 也是 object，transformKeys 会把它转成 {size,type}
    //   普通对象、二进制本体被丢弃 ⇒ LOD 离线包等 blob 下载拿到的是损坏假文件
    //   （实测「压缩包打不开」真因）。凡二进制响应一律原样透传。
    if (
      response.data &&
      typeof response.data === 'object' &&
      !(response.data instanceof Blob) &&
      !(response.data instanceof ArrayBuffer)
    ) {
      response.data = transformKeys(response.data);

      // ★ 后端固定提示文案（成功响应里的 message / detail）跟随界面语言：
      //   后端有 100+ 处 `{"message": "中文"}`（生成进度、保存结果等），逐个改后端不现实；
      //   这里按"中文原文"查本地字典（同一份 translation-cache.json），未命中原样返回 —— 零风险。
      //  只翻译"后端固定提示"：命中本地字典才替换；且**排除业务型接口**（AI 对话/Agent），
      //  那里 message 可能是用户原文回显，翻译会改变语义（安全边界）。
      const url = String(response.config?.url || '');
      const isBusinessText = /\/(llm|agent|chat|ai)\//i.test(url);
      const lang = localStorage.getItem('language') || 'zh-CN';
      if (lang !== 'zh-CN' && !isBusinessText) {
        const d = response.data as Record<string, unknown>;
        if (typeof d.message === 'string') d.message = dictLookup(d.message, lang);
        if (typeof d.detail === 'string') d.detail = dictLookup(d.detail as string, lang);
      }
    }
    // ★ 性能事件：慢接口（>=3s）进总控台（kind=perf），让"性能问题"也能被监测到
    try {
      if (duration >= 3000 && !String(response.config.url || '').includes('/system/errors')) {
        reportError('perf', new Error(`SLOW ${response.config.method?.toUpperCase()} ${response.config.url} ${duration}ms`));
      }
    } catch {
      /* 采集失败不影响业务 */
    }
    console.log(`[API Success] ${response.config.method?.toUpperCase()} ${response.config.url} - ${duration}ms`);
    return response;
  },
  async (error: AxiosError<any>) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    // ★ 2026-11-13：后端短暂重启/机器卡顿导致的「无响应」不该立刻算故障。
    //   对幂等请求（GET/HEAD）先做 2 次退避重试（400ms / 1200ms）：
    //   · 成功 ⇒ 用户无感，也不写"网络错误"台账；
    //   · 仍失败 ⇒ 才计熔断并上报（保持真实性）。
    const _cfg = error.config as (InternalAxiosRequestConfig & { _netRetry?: number }) | undefined;
    const _method = String(_cfg?.method || 'get').toLowerCase();
    const _netErr = !error.response && !!error.request && !isCanceledError(error) && !_cfg?.silent;
    if (_cfg && _netErr && (_method === 'get' || _method === 'head') && (_cfg._netRetry || 0) < 2) {
      _cfg._netRetry = (_cfg._netRetry || 0) + 1;
      await new Promise((r) => setTimeout(r, _cfg._netRetry === 1 ? 400 : 1200));
      return axiosInstance(_cfg);
    }

    // ★ 熔断计数：区分"网络层无响应"（后端挂了/断网）与"业务错误"（有 response）
    if (!error.response && error.request) recordNetworkFailure();
    else if (error.response) recordHttpResponse();

    if (import.meta.env.DEV) {
      console.debug('[Axios] 响应错误', error.config?.method, error.config?.url, error.response?.status ?? '(无响应)');
    }

    // ===== 401 处理：自动刷新 token =====
    if (error.response?.status === 401 && originalRequest && !originalRequest._retry) {
      // 标记该请求已尝试重试，防止死循环
      originalRequest._retry = true;

      // 如果当前已在刷新中，将请求加入队列等待
      if (isRefreshing) {
        return new Promise<string>((resolve, reject) => {
          failedQueue.push({ resolve, reject });
        }).then((token) => {
          originalRequest.headers!.Authorization = `Bearer ${token}`;
          return axiosInstance(originalRequest);
        }).catch((err) => {
          return Promise.reject(err);
        });
      }

      isRefreshing = true;

      try {
        const newToken = await refreshAccessToken();
        processQueue(null, newToken);

        // 用新 token 重试原请求
        originalRequest.headers!.Authorization = `Bearer ${newToken}`;
        return axiosInstance(originalRequest);

      } catch (refreshError) {
        // 刷新失败，通知队列并执行登出
        processQueue(refreshError, null);
        console.warn('[Token] Refresh failed, logging out:', refreshError);
        doLogout();
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // ===== 其他错误统一处理 =====
    // ★ 5xx / 断网 = 用户当场遇到的接口故障，同步进总控台（kind=api）。
    //   只报这两类：4xx 多为业务校验，报进去只会变成噪声。上报本身用 fetch（见 errorReporter），
    //   不会再走本拦截器，不会形成循环；失败静默，绝不影响原有提示逻辑。
    try {
      const path = originalRequest?.url || '';
      // 主动取消（切页/卸载/重复请求）不是故障；上报接口自身也不采（防自激增噪）
      // silent=true 的后台同步（如会话记忆）失败不采集，避免把"记忆写失败"当成用户可见故障
      const silent = error.config?.silent === true;
      const skip = isCanceledError(error) || path.includes('/system/errors') || silent;
      if (!skip && error.response && (error.response.status ?? 0) >= 500) {
        reportError('api', new Error(`HTTP ${error.response.status} ${error.config?.method?.toUpperCase() || ''} ${path}`));
      } else if (!skip && !error.response && error.request) {
        reportError('api', new Error(`网络错误 ${error.config?.method?.toUpperCase() || ''} ${path}`));
      }
    } catch {
      /* 采集失败不影响业务 */
    }

    // ★ silent 请求（会话记忆同步等后台写）失败不弹全局错误，交给调用方静默处理
    if (error.config?.silent === true) {
      return Promise.reject(error);
    }

    if (error.response) {
      const { status, data } = error.response;

      switch (status) {
        case 400:
          message.error(data?.message || data?.detail || '请求参数错误');
          break;
        case 401:
          // 二次 401（已重试过）直接登出
          console.warn('[401] Token still invalid after refresh, logging out');
          doLogout();
          break;
        case 403:
          message.error('权限不足，无法访问该资源');
          break;
        case 404:
          message.error('请求的资源不存在');
          break;
        case 409:
          message.error(data?.message || data?.detail || '资源冲突');
          break;
        case 422:
          // FastAPI 422 的 detail 可能是数组: [{"type","loc","msg","input"}]
          if (Array.isArray(data?.detail)) {
            message.error(data.detail.map((d: any) => d.msg || JSON.stringify(d)).join('; '));
          } else if (typeof data?.detail === 'string') {
            message.error(data.detail);
          } else {
            message.error(data?.message || '数据验证失败');
          }
          break;
        case 500:
          message.error('服务器内部错误，请稍后重试');
          break;
        case 502:
        case 503:
        case 504:
          message.error('服务暂时不可用，请稍后重试');
          break;
        default:
          message.error(data?.message || data?.detail || `请求失败 (${status})`);
      }
    } else if (error.request) {
      // 请求已发送但没有收到响应
      message.error('网络错误，请检查网络连接或服务是否启动');
    } else {
      // 其他错误
      message.error(error.message || '未知错误');
    }

    return Promise.reject(error);
  }
);

export { axiosInstance };
export default axiosInstance;
