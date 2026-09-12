/**
 * 场景会话 Hook（列表 / 切换 / 新建 / 删除 / 发布 / 重载）
 * =====================================================
 * 与「文档编辑」分离：store 只管当前文档的编辑动作，本 Hook 管**文档的存续**。
 * 这样 store 不必膨胀，两边各自可测。
 *
 * 所有破坏性动作（切换/新建/删除/发布）前**必先 flush**：
 * 否则正在防抖窗口里的编辑会被丢弃（用户视角 = 内容凭空回退，最招骂的一类 bug）。
 *
 * @date 2026-09-11
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { loadLocalDoc, sceneApi, type PublishResult, type SceneSummary } from '../api';
import { createEmptyScene, type SceneDocument } from '../types';

export interface SceneSessionDeps {
  sceneId: string | null;
  /**
   * 把文档灌入编辑器（内部会 skipNext 跳过紧随的自动保存）。
   * @param serverBacked 是否来自服务端。**本地草稿必须传 false**，
   *        否则编辑器会拿一个不存在的 id 去 PUT（404），并把草稿误标成已同步。
   */
  hydrate: (doc: SceneDocument, version?: number, serverBacked?: boolean) => void;
  /** 立即落盘当前文档 */
  flush: () => Promise<void>;
  /** 校正 CAS 基线 */
  setVersion: (version?: number) => void;
  /** 标记服务端已最新 */
  markClean: () => void;
  /** 静默改文档（发布成功后同步 status/version，不新增历史） */
  patchDoc: (updater: (doc: SceneDocument) => SceneDocument) => void;
  skipNext: () => void;
}

export interface SceneSessionApi {
  scenes: SceneSummary[];
  loading: boolean;
  /** 引导性提示（离线降级、加载失败等），非阻断 */
  notice: string | null;
  setNotice: (text: string | null) => void;
  switchScene: (id: string) => Promise<void>;
  newScene: (name?: string) => Promise<void>;
  deleteScene: (id: string) => Promise<void>;
  publish: () => Promise<PublishResult>;
  /** 丢弃本地改动，重新载入服务端版本（乐观锁冲突后使用） */
  reload: () => Promise<void>;
  /** 刷新场景列表（返回最新列表，失败时给空数组） */
  refreshList: () => Promise<SceneSummary[]>;
}

export function useSceneSession(deps: SceneSessionDeps): SceneSessionApi {
  const depsRef = useRef(deps);
  depsRef.current = deps;

  const [scenes, setScenes] = useState<SceneSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  /**
   * ★ bootstrap 并发守卫（必需）。React StrictMode 下 effect 会执行两次，
   *   若两次都走到「列表为空 → 新建」，就会在同一秒创建两个空场景（已实测复现：
   *   库里出现两条同秒的「未命名展厅」）。用 ref 拦住第二次进入。
   *   注意：**不能在 effect 清理函数里重置**，否则守卫失效——只在流程结束时解锁。
   */
  const bootingRef = useRef(false);

  const refreshList = useCallback(async () => {
    try {
      const list = await sceneApi.listScenes();
      setScenes(list);
      return list;
    } catch {
      return [] as SceneSummary[];
    }
  }, []);

  /** 载入指定场景；返回是否成功 */
  const loadScene = useCallback(async (id: string) => {
    const doc = await sceneApi.fetchScene(id);
    if (!doc?.id) return false;
    depsRef.current.hydrate(doc, doc.version);
    return true;
  }, []);

  /** 首屏：取最近场景；一个都没有则新建；后端不可达则回落本地草稿 */
  const bootstrap = useCallback(async () => {
    if (bootingRef.current) return; // 见 bootingRef 注释：拦住 StrictMode 第二次执行
    bootingRef.current = true;
    setLoading(true);
    setNotice(null);
    try {
      const list = await refreshList();
      if (list.length > 0 && (await loadScene(list[0].id))) {
        return;
      }
      const created = await sceneApi.createScene('未命名展厅');
      if (created?.id) {
        depsRef.current.hydrate(created, created.version);
        await refreshList();
        return;
      }
    } catch (err: any) {
      const offline = !err?.response;
      setNotice(
        offline
          ? '后端不可达，已切到浏览器本地暂存（编辑内容不会丢；连接恢复后重新载入即可同步）'
          : `场景加载失败：${err?.message || '未知错误'}`,
      );
      const local = loadLocalDoc();
      if (local) {
        depsRef.current.hydrate(local, undefined, false);
        return;
      }
    } finally {
      setLoading(false);
      bootingRef.current = false;
    }
    // 既无服务端场景也无本地草稿 → 空白起步（serverBacked=false，编辑会存本地）
    depsRef.current.hydrate(createEmptyScene(), undefined, false);
  }, [refreshList, loadScene]);

  useEffect(() => {
    void bootstrap();
    // 仅首屏执行一次：deps 全为稳定引用
  }, [bootstrap]);

  const switchScene = useCallback(async (id: string) => {
    if (!id || id === depsRef.current.sceneId) return;
    await depsRef.current.flush();
    setLoading(true);
    try {
      if (!(await loadScene(id))) setNotice('场景不存在或无权访问');
    } catch (err: any) {
      setNotice(`切换场景失败：${err?.message || '未知错误'}`);
    } finally {
      setLoading(false);
    }
  }, [loadScene]);

  const newScene = useCallback(async (name = '未命名展厅') => {
    await depsRef.current.flush();
    setLoading(true);
    try {
      const created = await sceneApi.createScene(name);
      if (created?.id) {
        depsRef.current.hydrate(created, created.version);
        await refreshList();
      }
    } catch (err: any) {
      setNotice(`新建场景失败：${err?.message || '未知错误'}`);
    } finally {
      setLoading(false);
    }
  }, [refreshList]);

  const deleteScene = useCallback(async (id: string) => {
    try {
      await sceneApi.deleteScene(id);
      const list = await refreshList();
      if (id !== depsRef.current.sceneId) return;
      // 删的正是当前场景 → 顺位载入下一个；一个不剩则新建
      if (list.length > 0 && (await loadScene(list[0].id))) return;
      const created = await sceneApi.createScene('未命名展厅');
      if (created?.id) {
        depsRef.current.hydrate(created, created.version);
        await refreshList();
      }
    } catch (err: any) {
      setNotice(`删除失败：${err?.message || '未知错误'}`);
    }
  }, [refreshList, loadScene]);

  const publish = useCallback(async (): Promise<PublishResult> => {
    const id = depsRef.current.sceneId;
    if (!id) return { ok: false, message: '当前是本地草稿（未连接服务端），无法发布' };
    await depsRef.current.flush(); // 服务端必须等于前端最新态，否则发布的是旧版本
    const res = await sceneApi.publishScene(id);
    if (res.ok) {
      // ★ 发布会使服务端 version+1，必须校正 CAS 基线，否则下一次保存必 409
      try {
        const fresh = await sceneApi.fetchScene(id);
        if (fresh) {
          depsRef.current.setVersion(fresh.version);
          depsRef.current.skipNext();
          depsRef.current.patchDoc((d) => ({ ...d, status: 'published', version: fresh.version }));
        }
      } catch {
        /* 基线校正失败不阻断发布结果 */
      }
      depsRef.current.markClean();
      await refreshList();
    }
    return res;
  }, [refreshList]);

  const reload = useCallback(async () => {
    const id = depsRef.current.sceneId;
    if (!id) return;
    setLoading(true);
    try {
      await loadScene(id);
    } catch (err: any) {
      setNotice(`重新载入失败：${err?.message || '未知错误'}`);
    } finally {
      setLoading(false);
    }
  }, [loadScene]);

  return {
    scenes, loading, notice, setNotice,
    switchScene, newScene, deleteScene, publish, reload, refreshList,
  };
}
