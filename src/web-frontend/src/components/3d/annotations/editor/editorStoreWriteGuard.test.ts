/**
 * 写入闸门单元测试（本轮"操控/对接不协调"审计第 9、12 项）
 *
 * 为什么用单元测试而不是再来一条浏览器套件：
 *   这两条要证的是"什么时候允许对后端发起整表替换"，与画面无关。
 *   走 UI 得连切两个模型（每次加载 ~18 s）还容易被 HMR 打断；
 *   这里把适配器换成计数器，判定完全确定，而且能同时当正反对照用。
 *
 * 环境是 node（vitest.config.ts 里 environment:'node'），所以先补两个最小全局：
 *   localStorage 提供令牌（否则 save 走"本地草稿"分支，永远测不到写）；
 *   fetch 兜住元数据镜像与审计埋点。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';

const storeCalls: Array<{ model: string; n: number }> = [];
const realGlobal = globalThis as any;
let savedLocalStorage: unknown;
let savedFetch: unknown;

beforeAll(() => {
  savedLocalStorage = realGlobal.localStorage;
  savedFetch = realGlobal.fetch;
  const bag: Record<string, string> = { access_token: 'unit-test-token', token: 'unit-test-token' };
  realGlobal.localStorage = {
    getItem: (k: string) => bag[k] ?? null,
    setItem: (k: string, v: string) => { bag[k] = v; },
    removeItem: (k: string) => { delete bag[k]; },
  };
  realGlobal.fetch = async () => ({ ok: true, status: 200, json: async () => ({ data: [] }) });
});

afterAll(() => {
  realGlobal.localStorage = savedLocalStorage;
  realGlobal.fetch = savedFetch;
});

const { createEditorStore } = await import('./editorStore');
const { setAnnotationApiAdapter, defaultAnnotationApiAdapter } = await import('../api/annotationAdapter');

const stubToast = { error() {}, success() {}, info() {}, warning() {} } as any;

function useCountingAdapter(listImpl: () => Promise<Record<string, any>[]>) {
  setAnnotationApiAdapter({
    ...defaultAnnotationApiAdapter,
    listAnnotations: listImpl,
    async saveAnnotations(modelId: string, items: Record<string, any>[]) {
      storeCalls.push({ model: modelId, n: items.length });
      return { items };
    },
  });
}

const mk = () => createEditorStore({
  isZh: false, toast: stubToast, editable: true, presetAnnotationsJson: '', defaultModelId: undefined,
});

const A = { id: 'model-A', name: 'A' } as any;
const B = { id: 'model-B', name: 'B' } as any;
const ann = (id: string) => ({ id, type: 'pin', title: id, position: [0, 0, 0] }) as any;

beforeEach(() => {
  storeCalls.length = 0;
});

describe('editorStore · 整表写入闸门', () => {
  it('切模型不再无谓整表写回（内容没变就不 flush）', async () => {
    useCountingAdapter(async () => []);
    const store = mk();
    store.setState({ currentModel: A, annotations: [ann('a1')] });
    await store.getState().save();
    expect(storeCalls.map((c) => c.model)).toEqual(['model-A']);   // 这一次是用户明确保存

    await store.getState().setCurrentModel(B);
    expect(storeCalls.length).toBe(1);   // 只是切一下模型，不该再写一次 A
  });

  it('正反对照：切模型前确实改过内容时，仍然要 flush（闸门不能把保护逻辑关掉）', async () => {
    useCountingAdapter(async () => []);
    const store = mk();
    store.setState({ currentModel: A, annotations: [ann('a1')] });
    await store.getState().save();
    expect(storeCalls.length).toBe(1);

    store.getState().setAnnotations([ann('a1'), ann('a2')]);   // 真实改动
    await store.getState().setCurrentModel(B);
    expect(storeCalls.length).toBe(2);
    expect(storeCalls[1]).toEqual({ model: 'model-A', n: 2 });
  });

  it('读取失败 = 状态未知：_annLoadFailed 置位，且此时保存被拒绝（否则整表替换会删掉远端数据）', async () => {
    useCountingAdapter(async () => { throw new Error('HTTP 500'); });
    const seen: string[] = [];
    const store = createEditorStore({
      isZh: true,
      toast: { error: (m: string) => seen.push(m), success() {}, info() {}, warning() {} } as any,
      editable: true, presetAnnotationsJson: '', defaultModelId: undefined,
    });
    store.setState({ currentModel: A });
    await store.getState().loadAnnotations();
    expect(store.getState()._annLoadFailed).toBe(true);
    expect(seen.join(' ')).toContain('读取失败');

    const nBefore = storeCalls.length;
    await store.getState().save();
    expect(storeCalls.length).toBe(nBefore);   // ★ 一条写都不许发出去
  });

  it('读成功后闸门自动解除：同样的保存照常落库', async () => {
    useCountingAdapter(async () => [{ id: 'srv-1', title: 'server row' }]);
    const store = mk();
    store.setState({ currentModel: A });
    await store.getState().loadAnnotations();
    expect(store.getState()._annLoadFailed).toBe(false);
    expect(store.getState().annotations.map((a) => a.id)).toEqual(['srv-1']);

    await store.getState().save();
    expect(storeCalls).toEqual([{ model: 'model-A', n: 1 }]);
  });
});
