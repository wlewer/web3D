/**
 * ComposerToolbar —— 编排器顶栏
 * ============================
 * 左侧：场景身份（名称 / 状态 / 切换 / 新建 / 删除）
 * 右侧：编辑动作（撤销 / 重做 / 清空）+ 交付动作（发布 / 查看清单）+ **保存态**
 *
 * 保存态是运营最关心的信息（"我改的存上了吗"），故做成常驻徽标而非 toast：
 *   saving → 保存中 / saved → 已保存+时刻 / offline → 本地暂存（橙色警示）
 *   conflict → 版本冲突（必须让用户显式选择「载入服务端」）/ error → 失败可重试
 *
 * @date 2026-09-11
 */
import { Button, Input, Modal, Popover, Select, Space, Tag, Tooltip, Typography, message } from 'antd';
import {
  BgColorsOutlined,
  CloudUploadOutlined,
  CodeOutlined,
  DeleteOutlined,
  EyeOutlined,
  InfoCircleOutlined,
  PlusOutlined,
  RedoOutlined,
  ReloadOutlined,
  SaveOutlined,
  UndoOutlined,
} from '@ant-design/icons';
import { useComposer } from '../store';
import type { SaveState } from '../hooks/useAutoSave';

const SAVE_META: Record<SaveState, { color: string; text: string; tip: string }> = {
  idle: { color: 'default', text: '就绪', tip: '尚未产生改动' },
  saving: { color: 'processing', text: '保存中…', tip: '正在写入服务端' },
  saved: { color: 'success', text: '已自动保存', tip: '改动已同步到服务端' },
  offline: { color: 'warning', text: '已存本地', tip: '后端不可达，已暂存浏览器本地（恢复网络后自动同步）' },
  conflict: { color: 'error', text: '版本冲突', tip: '他人已更新该场景，需重新载入后继续' },
  error: { color: 'error', text: '保存失败', tip: '写入失败，请重试或检查后端' },
};

function SaveBadge() {
  const { saveState, saveMessage, savedAt, dirty, saveNow, reload } = useComposer();
  const meta = SAVE_META[saveState];
  const stamp = savedAt ? savedAt.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : '';

  // ★ 自动保存态：不再用"未同步"报警——编辑后 900ms 无操作即自动保存
  //   dirty 只在防抖窗口内短暂为 true，用户不需要为此手动操作
  const isAutoSaving = dirty && saveState !== 'saving';

  return (
    <Space size={4}>
      <Tooltip title={saveMessage || (isAutoSaving ? '编辑后自动保存（稍等片刻即可）' : meta.tip)}>
        <Tag color={isAutoSaving ? 'default' : meta.color} style={{ marginInlineEnd: 0 }}>
          {isAutoSaving ? `已修改${stamp ? `（${stamp}）` : ''}` : saveState === 'saved' && stamp ? `${meta.text} ${stamp}` : meta.text}
        </Tag>
      </Tooltip>
      {saveState === 'conflict' ? (
        <Button size="small" danger onClick={() => void reload()}>
          载入服务端版本
        </Button>
      ) : (
        <Tooltip title="立即保存（不必等自动保存，发布前建议点一下确保最新）">
          <Button
            size="small"
            icon={<SaveOutlined />}
            loading={saveState === 'saving'}
            onClick={() => void saveNow()}
          />
        </Tooltip>
      )}
    </Space>
  );
}

export function ComposerToolbar({ onOpenManifest }: { onOpenManifest: () => void }) {
  const {
    doc, canUndo, canRedo, undo, redo, renameScene, resetScene,
    scenes, sceneId, switchScene, newScene, deleteScene, publish,
  } = useComposer();

  const handlePublish = () => {
    Modal.confirm({
      title: '发布当前场景？',
      content: '将生成 Manifest v3 快照，前台展厅立即读取该版本。未落编号热点的商品会被拦截。',
      okText: '发布',
      cancelText: '取消',
      onOk: async () => {
        const res = await publish();
        if (res.ok) {
          message.success(`已发布（编号热点 ${res.hotspotCount ?? 0} 个）`);
        } else {
          message.error(res.problems?.join('；') || res.message);
        }
      },
    });
  };

  return (
    <header className="sc-topbar">
      <Space size={8} wrap className="sc-topbar__left">
        <span className="sc-topbar__brand">
          <BgColorsOutlined style={{ fontSize: 18, color: '#667eea' }} />
          <Typography.Text strong>展厅场景编排</Typography.Text>
        </span>

        <Select
          size="small"
          style={{ minWidth: 150 }}
          value={sceneId ?? undefined}
          placeholder={sceneId ? undefined : '本地草稿（未连接服务端）'}
          onChange={(v) => void switchScene(v)}
          options={scenes.map((s) => ({
            value: s.id,
            label: `${s.name}（${s.hotspotCount}/${s.instanceCount}）`,
          }))}
        />

        <Input
          size="small"
          value={doc.name}
          onChange={(e) => renameScene(e.target.value)}
          style={{ width: 130 }}
          placeholder="场景名"
        />
        <Tag color={doc.status === 'published' ? 'green' : 'default'}>
          {doc.status === 'published' ? '已发布' : '草稿'}
        </Tag>
        <Tag color="blue">实例 {doc.instances.length}</Tag>
        <Tag color={doc.instances.filter((i) => i.hotspot).length === doc.instances.length && doc.instances.length > 0 ? 'green' : 'orange'}>
          热点 {doc.instances.filter((i) => i.hotspot).length}/{doc.instances.length}
        </Tag>
      </Space>

      <Space size={6} wrap>
        <Tooltip title="新建场景">
          <Button size="small" icon={<PlusOutlined />} onClick={() => void newScene()} />
        </Tooltip>
        <Tooltip title="删除当前场景（软删，可在库中恢复）">
          <Button
            size="small"
            danger
            icon={<DeleteOutlined />}
            disabled={!sceneId}
            onClick={() =>
              Modal.confirm({
                title: `删除场景「${doc.name}」？`,
                content: '场景会从列表移除（服务端软删，数据仍保留）。此操作不可用撤销恢复。',
                okText: '删除',
                okButtonProps: { danger: true },
                cancelText: '取消',
                onOk: async () => {
                  if (sceneId) await deleteScene(sceneId);
                  message.success('已删除');
                },
              })
            }
          />
        </Tooltip>

        <Tooltip title="撤销（Ctrl+Z）">
          <Button size="small" icon={<UndoOutlined />} disabled={!canUndo} onClick={undo} />
        </Tooltip>
        <Tooltip title="重做">
          <Button size="small" icon={<RedoOutlined />} disabled={!canRedo} onClick={redo} />
        </Tooltip>
        <Tooltip title="清空场景内容（保留场景本身，可撤销）">
          <Button
            size="small"
            icon={<ReloadOutlined />}
            onClick={() =>
              Modal.confirm({
                title: '清空当前场景内容？',
                content: '空间底模、全部实例与热点都会清空（可用撤销恢复）。',
                okText: '清空',
                okButtonProps: { danger: true },
                cancelText: '取消',
                onOk: () => resetScene(),
              })
            }
          />
        </Tooltip>

        <Button size="small" icon={<CodeOutlined />} onClick={onOpenManifest}>
          清单
        </Button>
        <Popover
          placement="bottomRight"
          title="编排产出 = SceneManifest v3（3D 锚定）"
          content={
            <div style={{ maxWidth: 320, fontSize: 12 }}>
              热点存<b>实例局部坐标</b>，摆放怎么改都自动跟随；前台三栏展厅是这份清单的纯消费端。
              编辑<b>自动保存</b>到服务端 <Typography.Text code>scenes / scene_instances / scene_annotations</Typography.Text>
              ；后端不可达时自动降级为浏览器本地暂存，内容不丢。
            </div>
          }
        >
          <Button size="small" icon={<InfoCircleOutlined />} />
        </Popover>
        <Tooltip title={sceneId ? '在新标签页打开前台三栏展厅（仅已发布场景可匿名访问）' : '先保存场景后再预览'}>
          <Button
            size="small"
            icon={<EyeOutlined />}
            disabled={!sceneId}
            onClick={() => window.open(`/showroom?scene=${encodeURIComponent(sceneId!)}`, '_blank')}
          >
            前台预览
          </Button>
        </Tooltip>
        <Tooltip title="生成发布快照，前台展厅读取该版本">
          <Button size="small" type="primary" icon={<CloudUploadOutlined />} onClick={handlePublish}>
            发布
          </Button>
        </Tooltip>

        <SaveBadge />
      </Space>
    </header>
  );
}
