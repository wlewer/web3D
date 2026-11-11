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
import type { FlushOutcome } from './useAutoSave';
import { createEmptyScene, type SceneDocument } from '../types';

export interface SceneSessionDeps {
  sceneId: string | null;
  /**
   * 把文档灌入编辑器（内部会 skipNext 跳过紧随的自动保存）。
   * @param serverBacked 是否来自服务端。**本地草稿必须传 false**，
   *        否则编辑器会拿一个不存在的 id 去 PUT（404），并把草稿误标成已同步。
   */
  hydrate: (doc: SceneDocument, version?: number, serverBacked?: boolean) => void;
  /** 立即落盘当前文档（S2-1：返回落地结果，ok=false 时必须中止破坏性动作） */
  flush: () => Promise<FlushOutcome>;
  /** 校正 CAS 基线 */
  setVersion: (version?: number) => void;
  /** 标记服务端已最新 */
  markClean: () => void;
  /** 静默改文档（发布成功后同步 status/version，不新增历史） */
  patchDoc: (updater: (doc: SceneDocument) => SceneDocument) => void;
  skipNext: () => void;
  /**
   * ★ 首屏优先载入的画板 id（来自 URL `?scene=`，由接线层读取传入）。
   *   用途：刷新/分享/新标签页时恢复到用户当时所在的画板（§14.2 单一真源）。
   */
  preferredSceneId?: string | null;
}

export interface SceneSessionApi {
  scenes: SceneSummary[];
  loading: boolean;
  /** 引导性提示（离线降级、加载失败等），非阻断 */
  notice: string | null;
  setNotice: (text: string | null) => void;
  /** 切换画板；返回是否成功载入（供工作区层在失败时回滚槽位） */
  switchScene: (id: string) => Promise<boolean>;
  /** 新建画板并激活；返回新画板 id（失败 null） */
  newScene: (name?: string) => Promise<string | null>;
  /** 软删画板；preferNext = 删除激活项后优先载入的画板；返回是否删除成功 */
  deleteScene: (id: string, preferNext?: string) => Promise<boolean>;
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
  /**
   * ★ 切换乱序守卫（R1，2026-09-13）：切换请求的序号。
   *
   * 为什么必需：用户在画板标签栏连点 A→B 时，A 的响应可能**晚于** B 返回；
   * 若无守卫，A 的结果会覆盖已载入的 B —— 用户看到「点了 B 却停在 A」，
   * 更糟的是后续编辑会写进 A 的文档（逻辑不通 + 数据错位）。
   *
   * 机制：每次「发起载入」自增序号并记住自己的值，fetch 返回后比对；
   * 若期间有更新的请求（序号已变），本次结果**丢弃**（hydrate 不执行）。
   */
  const loadSeqRef = useRef(0);

  const refreshList = useCallback(async () => {
    try {
      const list = await sceneApi.listScenes();
      setScenes(list);
      return list;
    } catch {
      return [] as SceneSummary[];
    }
  }, []);

  /**
   * 载入指定场景；返回是否成功。
   * @param seq 调用方已占用的序号（switchScene 用）；不传则自增占用。
   *            fetch 返回后若序号已过期（有更新的载入请求）→ 丢弃结果并返回 false。
   */
  const loadScene = useCallback(async (id: string, seq?: number) => {
    const mySeq = seq ?? ++loadSeqRef.current;
    const doc = await sceneApi.fetchScene(id);
    if (!doc?.id) return false;
    if (mySeq !== loadSeqRef.current) {
      console.info('[scene-session] 丢弃过期的场景载入结果（已有更新的切换）:', id);
      return false;
    }
    depsRef.current.hydrate(doc, doc.version);
    return true;
  }, []);

  /** 首屏：取 URL 指定画板 → 最近场景 → 新建；后端不可达则回落本地草稿 */
  const bootstrap = useCallback(async () => {
    if (bootingRef.current) return; // 见 bootingRef 注释：拦住 StrictMode 第二次执行
    bootingRef.current = true;
    setLoading(true);
    setNotice(null);
    try {
      const list = await refreshList();
      // ★ 优先 URL 指定画板（刷新/分享恢复；失效则忽略，继续走"最近场景"）
      const preferred = depsRef.current.preferredSceneId;
      if (preferred && list.some((s) => s.id === preferred) && (await loadScene(preferred))) {
        return;
      }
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

  /**
   * 切换画板。返回是否成功载入（false = 不存在/无权/被更新的切换取代）。
   * ★ 返回值供工作区层在「关闭画板后顺位激活」失败时回滚槽位（工作区不变量兜底）。
   */
  const switchScene = useCallback(async (id: string): Promise<boolean> => {
    if (!id || id === depsRef.current.sceneId) return true; // 已是当前画板：视为成功（幂等）
    // ★ 先抢占序号：使所有在途载入立即过期（含 flush 期间并发发起的新切换）
    const seq = ++loadSeqRef.current;
    // ★ S2-1：切换会替换内存文档——上一步编辑未成功落库（冲突/错误/离线降级）就切走 = 丢数据，
    //   必须中止（旧实现 flush 只保证"发起"，失败照样切，这正是"flush 派生丢数据路径"之一）。
    const saved = await depsRef.current.flush();
    if (!saved.ok) {
      if (seq === loadSeqRef.current) setNotice(`保存未完成，已取消切换：${saved.message || '请先处理保存错误'}`);
      return false;
    }
    // flush 期间用户可能又切了别的画板 → 本请求已过期，安静退出（由新请求负责收尾）
    if (seq !== loadSeqRef.current) return false;
    setLoading(true);
    try {
      if (await loadScene(id, seq)) return true;
      if (seq === loadSeqRef.current) setNotice('场景不存在或无权访问');
      return false;
    } catch (err: any) {
      if (seq === loadSeqRef.current) setNotice(`切换场景失败：${err?.message || '未知错误'}`);
      return false;
    } finally {
      // 仅最新请求有权复位 loading（过期请求复位会让新切换的加载态提前消失）
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [loadScene]);

  /**
   * 新建画板并激活；返回新画板 id（失败返回 null）。
   * ★ 返回 id 供工作区层把新画板纳入槽位（§14.2）；旧调用点忽略返回值不受影响。
   */
  const newScene = useCallback(async (name = '未命名展厅'): Promise<string | null> => {
    // ★ S2-1：新建会 hydrate 新文档——当前画板编辑未落库就切走 = 丢数据，中止并如实提示。
    const saved = await depsRef.current.flush();
    if (!saved.ok) {
      setNotice(`保存未完成，已取消新建：${saved.message || '请先处理保存错误'}`);
      return null;
    }
    setLoading(true);
    try {
      const created = await sceneApi.createScene(name);
      if (created?.id) {
        depsRef.current.hydrate(created, created.version);
        await refreshList();
        return created.id;
      }
      return null;
    } catch (err: any) {
      setNotice(`新建场景失败：${err?.message || '未知错误'}`);
      return null;
    } finally {
      setLoading(false);
    }
  }, [refreshList]);

  /**
   * 软删画板。删除成功返回 true（失败已在内部提示，调用方据此决定是否动槽位）。
   * @param preferNext 删除的是当前激活画板时，优先载入的画板（传邻居可避免
   *        "先载列表首项、再跳回邻居"的双载入与画面闪现）。
   */
  const deleteScene = useCallback(async (id: string, preferNext?: string): Promise<boolean> => {
    try {
      await sceneApi.deleteScene(id);
      const list = await refreshList();
      if (id !== depsRef.current.sceneId) return true; // 删的不是当前画板 → 无需换画板
      // 删的正是当前场景 → 优先邻居，其次列表首项；一个不剩则新建
      if (list.length > 0) {
        const target = preferNext && list.some((s) => s.id === preferNext) ? preferNext : list[0].id;
        await loadScene(target);
        return true;
      }
      const created = await sceneApi.createScene('未命名展厅');
      if (created?.id) {
        depsRef.current.hydrate(created, created.version);
        await refreshList();
      }
      return true;
    } catch (err: any) {
      setNotice(`删除失败：${err?.message || '未知错误'}`);
      return false;
    }
  }, [refreshList, loadScene]);

  const publish = useCallback(async (): Promise<PublishResult> => {
    const id = depsRef.current.sceneId;
    if (!id) return { ok: false, message: '当前是本地草稿（未连接服务端），无法发布' };
    // ★ S2-1：服务端必须等于前端最新态，否则发布的是旧版本——未落库（冲突/错误/离线）直接中止。
    const saved = await depsRef.current.flush();
    if (!saved.ok) {
      return { ok: false, message: saved.message || `保存未完成（${saved.state}），发布已取消` };
    }
    const res = await sceneApi.publishScene(id);
    if (res.ok) {
      // ★ 发布会使服务端 version+1，必须校正 CAS 基线，否则下一次保存必 409
      try {
        const fresh = await sceneApi.fetchScene(id);
        if (fresh) {
          depsRef.current.setVersion(fresh.version);
          depsRef.current.skipNext();
          depsRef.current.patchDoc((d) => ({ ...d, status: 'published', version: fresh.version }));
        } else {
          // 代价是真实的：基线没校正 → 用户下一次保存必 409，而他会以为是"别人在改同一个场景"
          console.warn('[scene-composer] 发布后回读场景为空，CAS 基线未校正（下一次保存可能 409）', { sceneId: id });
        }
      } catch (e) {
        /* 基线校正失败不阻断发布结果 */
        console.warn('[scene-composer] 发布后 CAS 基线校正失败（发布已成功，下一次保存可能 409）', {
          sceneId: id,
          reason: (e as Error)?.message,
        });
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
