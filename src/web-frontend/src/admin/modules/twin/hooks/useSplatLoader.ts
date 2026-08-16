/**
 * Twin 模型加载器 hook
 * 复用 @playcanvas/splat-transform 的 readPly/readSog/readFile 作为 loadGSplatData 等价路径
 */
import { useState, useCallback, useRef } from 'react';
import {
  readFile,
  getInputFormat,
  UrlReadFileSystem,
  MemoryReadFileSystem,
  readPly,
  readSog,
  type DataTable,
} from '@playcanvas/splat-transform';
import type { TwinModelSource, SplatLoadResult } from '../types/twin.types';
import { dataTableToPlyBuffer } from '../utils/splatDataAdapter';

interface LoadState {
  loading: Set<string>;
  errors: Map<string, string>;
  results: Map<string, SplatLoadResult & { plyBuffer: ArrayBuffer }>;
}

const makeInitialState = (): LoadState => ({
  loading: new Set(),
  errors: new Map(),
  results: new Map(),
});

export function useSplatLoader() {
  const [state, setState] = useState<LoadState>(makeInitialState);
  const stateRef = useRef<LoadState>(state);
  stateRef.current = state;
  const abortMap = useRef<Map<string, AbortController>>(new Map());

  const setLoading = useCallback((id: string, loading: boolean) => {
    setState(prev => {
      const next = new Set(prev.loading);
      if (loading) next.add(id);
      else next.delete(id);
      return { ...prev, loading: next };
    });
  }, []);

  const setError = useCallback((id: string, error: string | null) => {
    setState(prev => {
      const next = new Map(prev.errors);
      if (error) next.set(id, error);
      else next.delete(id);
      return { ...prev, errors: next };
    });
  }, []);

  const setResult = useCallback((id: string, result: (SplatLoadResult & { plyBuffer: ArrayBuffer }) | null) => {
    setState(prev => {
      const next = new Map(prev.results);
      if (result) next.set(id, result);
      else next.delete(id);
      return { ...prev, results: next };
    });
  }, []);

  const cancel = useCallback((id?: string) => {
    if (id) {
      const ctrl = abortMap.current.get(id);
      if (ctrl) {
        ctrl.abort();
        abortMap.current.delete(id);
      }
    } else {
      abortMap.current.forEach(ctrl => ctrl.abort());
      abortMap.current.clear();
    }
  }, []);

  /**
   * 加载单个模型：先 fetch 元数据/文件，再用 splat-transform 解析。
   * 注意：依赖全部收敛到 ref/state updater callbacks，保证引用稳定，
   * 避免调用方 useEffect 因 loadModel 引用变化而反复触发/abort。
   */
  const loadModel = useCallback(async (model: TwinModelSource): Promise<ArrayBuffer | null> => {
    const { id, url, format } = model;
    if (stateRef.current.results.has(id)) return stateRef.current.results.get(id)!.plyBuffer;

    cancel(id);
    const ctrl = new AbortController();
    abortMap.current.set(id, ctrl);

    setLoading(id, true);
    setError(id, null);

    try {
      // 1. 拿到文件 buffer（SOG 需要 meta.json + .webp，所以用 fileSystem 抽象）
      let dataTable: DataTable;

      if (format === 'sog') {
        const baseUrl = url.replace(/\/[^/]*$/, '/');
        const fs = new UrlReadFileSystem(baseUrl);
        dataTable = await readSog(fs, 'meta.json');
      } else if (format === 'ply') {
        const response = await fetch(url, { signal: ctrl.signal });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const bytes = new Uint8Array(await response.arrayBuffer());
        const fs = new MemoryReadFileSystem();
        fs.set('model.ply', bytes);
        const source = await fs.createSource('model.ply');
        dataTable = await readPly(source);
      } else {
        const baseUrl = url.replace(/\/[^/]*$/, '/');
        const fs = new UrlReadFileSystem(baseUrl);
        const tables = await readFile({
          filename: url.split('/').pop() || `model.${format}`,
          inputFormat: getInputFormat(format),
          options: {
            iterations: 10,
            lodSelect: [],
            unbundled: false,
            lodChunkCount: 512,
            lodChunkExtent: 16,
          },
          params: [],
          fileSystem: fs,
        });
        dataTable = tables[0];
      }

      if (!dataTable) throw new Error('splat-transform 解析结果为空');

      // 2. 转成 PLY buffer 供 PlayCanvas 加载
      const plyBuffer = await dataTableToPlyBuffer(dataTable);
      const byteSize = plyBuffer.byteLength;

      setResult(id, { dataTable, format, byteSize, plyBuffer });
      setLoading(id, false);
      abortMap.current.delete(id);
      return plyBuffer;
    } catch (err) {
      // 主动 abort 不算错误，避免清理时把正常请求报成失败
      if (err instanceof DOMException && err.name === 'AbortError') {
        setLoading(id, false);
        abortMap.current.delete(id);
        return null;
      }
      const message = err instanceof Error ? err.message : String(err);
      setError(id, message);
      setLoading(id, false);
      abortMap.current.delete(id);
      return null;
    }
  }, [cancel, setLoading, setError, setResult]);

  return {
    loadingIds: Array.from(state.loading),
    errors: state.errors,
    results: state.results,
    loadModel,
    cancel,
  };
}
