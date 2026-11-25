// @vitest-environment jsdom
import { App } from 'antd';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { DevKnowledgePage } from './DevKnowledgePage';
import { FeatureClosureBadge } from './FeatureClosure';
import { ItemDetailDrawer } from './ItemDetailDrawer';
import { devKnowledgeApi } from './api';
import type { DevItem, FeatureStatus, FeatureSyncResult, Project, Relation, Stats, Tag } from './types';

vi.mock('./api', () => ({ devKnowledgeApi: {
  projects: vi.fn(), tags: vi.fn(), items: vi.fn(), item: vi.fn(), stats: vi.fn(), addRelation: vi.fn(),
  createProject: vi.fn(), createTag: vi.fn(), createItem: vi.fn(), addAttempt: vi.fn(), updateItem: vi.fn(),
  features: vi.fn(), syncFeatures: vi.fn(),
} }));

const project: Project = {
  id: 'p-1', key: 'orbit', name: '录制与生成高斯', description: '闭环验收',
  status: 'active', created_at: '2026-11-25', updated_at: '2026-11-25',
};
const tag: Tag = { id: 't-1', name: '4DGS', color: 'purple' };
const item: DevItem = {
  id: 'i-1', public_id: 'KB-0001', number: 1, project_id: 'p-1',
  title: '4D 有效运动时长门禁', summary: '运动不足不得进入训练', kind: 'standard', priority: 'P0', stage: 'scope',
  owner: 'tester', due_date: '2026-11-30', context: '保证训练素材有效', acceptance_criteria: '有效运动不少于 2 秒',
  failure_facts: '静止片段被误收', root_cause: '只按总时长判断', decision: '新增有效运动门禁', consequences: '部分素材被拒',
  verification_plan: '正反对照', prevention_rule: '每次训练前检查有效运动', prevention_check: 'T1 门禁', reuse_count: 0,
  version: 1, completion: 33, created_by: 'tester', created_at: '2026-11-25', updated_at: '2026-11-25',
  tags: [tag], attempts: [], evidence: [], relations: [], comments: [], activities: [],
};
const stats: Stats = { total: 1, by_stage: { scope: 1, decision: 0, verify: 0, reuse: 0 }, evidence: 0, passed_evidence: 0 };
const feature: FeatureStatus = {
  key: 'orbit-capture', title: '环绕录制', summary: '录制闭环', project_key: 'orbit-gaussian', project_name: '录制与生成高斯系列',
  project_id: project.id, route: '/admin/media/orbit-capture', manifest_version: '2026-11-25.1', required_assets: ['frontend', 'backend_api', 'data_model', 'test', 'doc', 'repo'],
  missing_assets: [], assets_linked: true, assets: ['frontend', 'backend_api', 'data_model', 'test', 'doc', 'repo'].map((kind) => ({
    key: kind, title: kind, asset_kind: kind, target_type: kind === 'repo' ? 'repo' : kind === 'doc' ? 'doc' : 'code', path: '', url: '', symbol: '', required: true, linked: true,
  })), item_id: item.id, public_id: item.public_id, stage: item.stage, completion: item.completion, version: 1,
};
const syncResult: FeatureSyncResult = { created: 1, updated: 0, unchanged: 0, relations_added: 11, features: [feature] };
const renderPage = (entry = '/admin/dev-knowledge') => render(<MemoryRouter initialEntries={[entry]}><App><DevKnowledgePage /></App></MemoryRouter>);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('matchMedia', vi.fn().mockImplementation(() => ({
    matches: false, addListener: vi.fn(), removeListener: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const getComputedStyle = window.getComputedStyle.bind(window);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => getComputedStyle(element));
  vi.mocked(devKnowledgeApi.projects).mockResolvedValue({ projects: [project] });
  vi.mocked(devKnowledgeApi.tags).mockResolvedValue({ tags: [tag] });
  vi.mocked(devKnowledgeApi.items).mockResolvedValue({ items: [item] });
  vi.mocked(devKnowledgeApi.item).mockResolvedValue(item);
  vi.mocked(devKnowledgeApi.addRelation).mockResolvedValue({ id: 'r-1' });
  vi.mocked(devKnowledgeApi.stats).mockResolvedValue(stats);
  vi.mocked(devKnowledgeApi.features).mockResolvedValue({ features: [feature] });
  vi.mocked(devKnowledgeApi.syncFeatures).mockResolvedValue(syncResult);
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('开发经验看板', () => {
  it('从真实 API 合约渲染项目、标签、阶段与卡片，并可切换列表', async () => {
    renderPage();
    expect(await screen.findByText('4D 有效运动时长门禁')).toBeTruthy();
    expect(screen.getByText('录制与生成高斯')).toBeTruthy();
    expect(screen.getAllByText('立项与范围')).toHaveLength(1);
    expect(document.querySelector('.devkb-stage-summary')).toBeNull();
    expect(document.querySelector('.devkb-head')).toBeNull();
    expect(document.querySelectorAll('.devkb-toolbar')).toHaveLength(1);
    expect(screen.queryByText('开发经验与规范')).toBeNull();
    expect(screen.getByRole('button', { name: '新建闭环项目' }).querySelector('[data-devkb-icon="project"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: '新建经验任务' }).querySelector('[data-devkb-icon="task"]')).toBeTruthy();
    for (const name of ['新建闭环项目', '新建经验任务', '看板', '列表', '刷新']) {
      expect(screen.getByRole(name === '看板' || name === '列表' ? 'radio' : 'button', { name }).textContent).toBe('');
    }
    expect(devKnowledgeApi.stats).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('radio', { name: /列表/ }));
    await waitFor(() => expect(screen.getByRole('table')).toBeTruthy());
    expect(devKnowledgeApi.items).toHaveBeenCalledWith(expect.objectContaining({ project_id: 'p-1', tag_id: '' }));
  });

  it('新建项目入口打开完整项目表单', async () => {
    renderPage();
    await screen.findByText('4D 有效运动时长门禁');
    fireEvent.click(screen.getByRole('button', { name: /新建闭环项目/ }));
    expect(await screen.findByLabelText('项目名称')).toBeTruthy();
    expect(screen.getByLabelText('项目标识')).toBeTruthy();
  });

  it('当前项目可以添加标签', async () => {
    renderPage();
    await screen.findByText('4D 有效运动时长门禁');
    fireEvent.click(screen.getByRole('button', { name: /添加标签/ }));
    expect(await screen.findByLabelText('标签名称')).toBeTruthy();
    expect(screen.getByLabelText('标签颜色')).toBeTruthy();
  });

  it('新建经验任务强制绑定背景、验收口径和当前项目标签', async () => {
    renderPage();
    await screen.findByText('4D 有效运动时长门禁');
    fireEvent.click(screen.getByRole('button', { name: /新建经验任务/ }));
    expect(await screen.findByLabelText('标题')).toBeTruthy();
    expect(screen.getByLabelText('背景与目标')).toBeTruthy();
    expect(screen.getByLabelText('验收口径')).toBeTruthy();
    expect(screen.getByLabelText('项目标签')).toBeTruthy();
  });

  it('关联另一条经验时显示 KB 编号并排除自身', async () => {
    vi.mocked(devKnowledgeApi.items).mockResolvedValue({ items: [item, { ...item, id: 'i-2', public_id: 'KB-0002', title: '已知位姿直训经验' }] });
    renderPage();
    fireEvent.click(await screen.findByText('4D 有效运动时长门禁'));
    fireEvent.click(await screen.findByRole('button', { name: /关联官方开源、代码/ }));
    const assetType = screen.getByLabelText('资产类型').closest('.ant-form-item')!.querySelector('.ant-select-selector')!;
    fireEvent.mouseDown(assetType);
    fireEvent.click(await screen.findByText('另一条经验'));
    await waitFor(() => expect(devKnowledgeApi.items).toHaveBeenCalledWith({ project_id: 'p-1', page_size: 200 }));
    const target = screen.getByLabelText('关联经验').closest('.ant-form-item')!.querySelector('.ant-select-selector')!;
    fireEvent.mouseDown(target);
    expect(await screen.findByText('KB-0002 · 已知位姿直训经验')).toBeTruthy();
    expect(screen.queryByText('KB-0001 · 4D 有效运动时长门禁')).toBeNull();
  });

  it('所有新建弹窗空提交都只显示校验错误，不产生未处理 rejection', async () => {
    renderPage();
    await screen.findByText('4D 有效运动时长门禁');
    const unhandled: string[] = [];
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(String(event.reason));
    window.addEventListener('unhandledrejection', onUnhandled);
    for (const [button, ok, error] of [
      ['新建闭环项目', '创建项目', '请输入至少 2 个字的项目名称'],
      ['添加标签', '添加标签', '请输入标签名称'],
      ['新建经验任务', '创建并打开', '请输入至少 2 个字的标题'],
    ]) {
      fireEvent.click(screen.getByRole('button', { name: new RegExp(button) }));
      const dialog = (await screen.findByRole('dialog')).closest('.ant-modal')! as HTMLElement;
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: ok })); });
      expect(await within(dialog).findByText(error)).toBeTruthy();
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    }
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    window.removeEventListener('unhandledrejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(devKnowledgeApi.createProject).not.toHaveBeenCalled();
    expect(devKnowledgeApi.createTag).not.toHaveBeenCalled();
    expect(devKnowledgeApi.createItem).not.toHaveBeenCalled();
  });

  it('试错弹窗空提交不产生未处理 rejection', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('4D 有效运动时长门禁'));
    fireEvent.click(await screen.findByRole('button', { name: /追加试错/ }));
    const dialog = (await screen.findByText('记录一次试错')).closest('.ant-modal')! as HTMLElement;
    const unhandled: string[] = [];
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(String(event.reason));
    window.addEventListener('unhandledrejection', onUnhandled);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '保存试错' })); });
    expect(await within(dialog).findByText('请记录具体尝试')).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    window.removeEventListener('unhandledrejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(devKnowledgeApi.addAttempt).not.toHaveBeenCalled();
  });

  it('抽屉保存空字段只显示校验错误，不进入更新 API', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('4D 有效运动时长门禁'));
    const context = (await screen.findByLabelText('背景与目标')) as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(context), 'value')!.set!.call(context, '');
      context.dispatchEvent(new Event('input', { bubbles: true }));
    });
    const unhandled: string[] = [];
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(String(event.reason));
    window.addEventListener('unhandledrejection', onUnhandled);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /保存闭环内容/ })); });
    expect(await screen.findByText('进入试错阶段前必填')).toBeTruthy();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    window.removeEventListener('unhandledrejection', onUnhandled);
    expect(unhandled).toEqual([]);
    expect(devKnowledgeApi.updateItem).not.toHaveBeenCalled();
  });

  it('代码关联保存结构化路径与行号，不把代码路径伪装成链接', async () => {
    renderPage();
    fireEvent.click(await screen.findByText('4D 有效运动时长门禁'));
    fireEvent.click(await screen.findByRole('button', { name: /关联官方开源、代码/ }));
    const dialog = (await screen.findByText('关联技术资产')).closest('.ant-modal')! as HTMLElement;
    expect(document.querySelectorAll('#title')).toHaveLength(1);
    expect(document.querySelectorAll('#relation_title')).toHaveLength(1);
    const assetType = screen.getByLabelText('资产类型').closest('.ant-form-item')!.querySelector('.ant-select-selector')!;
    fireEvent.mouseDown(assetType);
    fireEvent.click(await screen.findByText('代码路径'));
    expect(screen.queryByLabelText('链接（代码路径可留空）')).toBeTruthy();
    const unhandled: string[] = [];
    const onUnhandled = (event: PromiseRejectionEvent) => unhandled.push(String(event.reason));
    window.addEventListener('unhandledrejection', onUnhandled);
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '建立关联' })); });
    expect(await within(dialog).findByText('请输入资产名称')).toBeTruthy();
    expect(devKnowledgeApi.addRelation).not.toHaveBeenCalled();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    window.removeEventListener('unhandledrejection', onUnhandled);
    expect(unhandled).toEqual([]);
    const setInput = (label: string, value: string) => {
      const input = screen.getByLabelText(label) as HTMLInputElement;
      act(() => {
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value')!.set!.call(input, value);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      });
    };
    setInput('资产名称', '看板页面');
    setInput('仓库内代码路径', 'src/admin/DevKnowledgePage.tsx');
    setInput('行号 / 范围（可选）', '222-360');
    expect((screen.getByLabelText('资产名称') as HTMLInputElement).value).toBe('看板页面');
    expect((screen.getByLabelText('仓库内代码路径') as HTMLInputElement).value).toBe('src/admin/DevKnowledgePage.tsx');
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '建立关联' })); });
    expect([...dialog.querySelectorAll('.ant-form-item-explain-error')].map((node) => node.textContent)).toEqual([]);
    await waitFor(() => expect(devKnowledgeApi.addRelation).toHaveBeenCalledWith('i-1', expect.objectContaining({
      target_type: 'code', url: 'src/admin/DevKnowledgePage.tsx',
      metadata: { path: 'src/admin/DevKnowledgePage.tsx', lines: '222-360' },
    })));
  });

  it('自动清单的代码路径只显示结构化位置，外部仓库仍可点击', async () => {
    const codeRelation: Relation = {
      id: 'r-code', title: '录制主页面', relation_type: 'implements', target_type: 'code',
      url: 'src/admin/OrbitCapturePage.tsx', metadata: { path: 'src/admin/OrbitCapturePage.tsx', symbol: 'OrbitCapturePage' },
      created_at: '2026-11-25',
    };
    const repoRelation: Relation = {
      id: 'r-repo', title: '官方仓库', relation_type: 'uses_plugin', target_type: 'repo',
      url: 'https://github.com/sparkjsdev/spark', metadata: {}, created_at: '2026-11-25',
    };
    vi.mocked(devKnowledgeApi.item).mockResolvedValue({ ...item, relations: [codeRelation, repoRelation] });
    render(<MemoryRouter><App><ItemDetailDrawer itemId="i-1" open onClose={() => {}} onChanged={() => {}} onDeleted={() => {}} /></App></MemoryRouter>);
    expect(await screen.findByText('录制主页面')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'src/admin/OrbitCapturePage.tsx' })).toBeNull();
    expect(screen.getByText(/代码位置：src\/admin\/OrbitCapturePage\.tsx/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'https://github.com/sparkjsdev/spark' }).getAttribute('href')).toBe('https://github.com/sparkjsdev/spark');
  });

  it('功能清单展示真实入口和六类资产，并可按功能同步自动建任务', async () => {
    const pending = { ...feature, item_id: null, public_id: null, stage: null, missing_assets: ['frontend'], assets_linked: false };
    vi.mocked(devKnowledgeApi.features).mockResolvedValue({ features: [pending] });
    renderPage('/admin/dev-knowledge?feature=orbit-capture');
    const dialog = (await screen.findByRole('dialog')).closest('.ant-modal')! as HTMLElement;
    expect(await within(dialog).findByText('/admin/media/orbit-capture')).toBeTruthy();
    expect(within(dialog).getByText('缺 frontend')).toBeTruthy();
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: /同步所选/ })); });
    await waitFor(() => expect(devKnowledgeApi.syncFeatures).toHaveBeenCalledWith(['orbit-capture']));
    await waitFor(() => expect(devKnowledgeApi.items).toHaveBeenCalledWith(expect.objectContaining({ feature_key: 'orbit-capture' })));
    expect(await screen.findByLabelText('背景与目标')).toBeTruthy();
  });

  it('功能与经验深链接直接打开对应闭环内容', async () => {
    renderPage('/admin/dev-knowledge?feature=orbit-capture&item=i-1');
    expect(await screen.findByLabelText('背景与目标')).toBeTruthy();
    await waitFor(() => expect(devKnowledgeApi.items).toHaveBeenCalledWith(expect.objectContaining({ feature_key: 'orbit-capture' })));
    expect(screen.queryByText('功能闭环接入')).toBeNull();
  });

  it('仅带 item 参数的通用深链接也能直接打开详情', async () => {
    renderPage('/admin/dev-knowledge?item=i-1');
    expect(await screen.findByLabelText('背景与目标')).toBeTruthy();
    await waitFor(() => expect(devKnowledgeApi.item).toHaveBeenCalledWith('i-1'));
    expect(screen.queryByText('功能闭环接入')).toBeNull();
  });

  it('功能闭环可直达项目全部历史经验，不再只显示自动任务', async () => {
    vi.mocked(devKnowledgeApi.item).mockResolvedValue({ ...item, feature_key: 'orbit-capture' });
    renderPage('/admin/dev-knowledge?feature=orbit-capture&item=i-1');
    const historyLink = await screen.findByRole('link', { name: '查看项目全部历史经验' });
    expect(historyLink.getAttribute('href')).toBe('/admin/dev-knowledge?project=p-1');
    fireEvent.click(historyLink);
    await waitFor(() => expect(devKnowledgeApi.items).toHaveBeenCalledWith(expect.objectContaining({
      project_id: 'p-1', feature_key: '', tag_id: '',
    })));
    await waitFor(() => expect(screen.queryByLabelText('背景与目标')).toBeNull());
  });

  it('业务页徽标双向跳转到对应功能闭环', async () => {
    render(<MemoryRouter><App><FeatureClosureBadge featureKey="orbit-capture" /></App></MemoryRouter>);
    const link = await screen.findByRole('link', { name: '环绕录制开发闭环' });
    expect(link.getAttribute('href')).toBe('/admin/dev-knowledge?feature=orbit-capture&item=i-1');
    expect(link.textContent).toContain('KB-0001');
  });

  it('已验证决策修订必须填写原因并随保存请求提交', async () => {
    const verified = { ...item, stage: 'verify' as const };
    const revised = { ...verified, decision: '采用新门禁', version: 2 };
    vi.mocked(devKnowledgeApi.item).mockResolvedValue(verified);
    vi.mocked(devKnowledgeApi.updateItem).mockResolvedValue(revised);
    render(<MemoryRouter><App><ItemDetailDrawer itemId="i-1" open onClose={vi.fn()} onChanged={vi.fn()} onDeleted={vi.fn()} /></App></MemoryRouter>);
    const decision = await screen.findByLabelText('最终技术决策') as HTMLTextAreaElement;
    act(() => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(decision), 'value')!.set!.call(decision, '采用新门禁');
      decision.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /保存闭环内容/ })); });
    const dialog = (await screen.findByText('修订已验证决策')).closest('.ant-modal')! as HTMLElement;
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '确认修订' })); });
    expect(devKnowledgeApi.updateItem).not.toHaveBeenCalled();
    fireEvent.change(within(dialog).getByPlaceholderText('说明新证据、影响范围与为什么必须修订'), { target: { value: '新增回归证据推翻旧口径' } });
    await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: '确认修订' })); });
    await waitFor(() => expect(devKnowledgeApi.updateItem).toHaveBeenCalledWith('i-1', expect.objectContaining({
      decision: '采用新门禁', change_note: '新增回归证据推翻旧口径', expected_version: 1,
    })));
  });
});
