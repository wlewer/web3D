/**
 * 模型格式转换工具
 * 支持 .splat ↔ .ply, .ply/obj/fbx ↔ .glb 等格式互转
 */
import React, { useState, useEffect, useCallback } from 'react';
import {
  Card, Upload, Button, Select, Radio, Space, Table, Tag, Progress,
  message, Typography, Empty, Tooltip, Row, Col, Divider, Alert, Modal, List,
} from 'antd';
import {
  InboxOutlined, SwapOutlined, DownloadOutlined,
  CheckCircleOutlined, CloseCircleOutlined, LoadingOutlined,
  ClockCircleOutlined, FileTextOutlined, DeleteOutlined,
  DatabaseOutlined, PlusOutlined,
} from '@ant-design/icons';
import { axiosInstance } from '@/admin/core/providers';

const { Title, Text } = Typography;
const { Dragger } = Upload;
const { Option } = Select;

// 格式选项
const FORMAT_OPTIONS = [
  { value: 'ply', label: 'PLY', desc: '标准点云格式', color: '#52c41a' },
  { value: 'glb', label: 'GLB', desc: 'GLTF 二进制格式', color: '#1677ff' },
  { value: 'gltf', label: 'GLTF', desc: 'GLTF JSON格式', color: '#722ed1' },
  { value: 'obj', label: 'OBJ', desc: 'Wavefront 格式', color: '#fa8c16' },
  { value: 'sog', label: 'SOG', desc: 'SuperSplat 优化格式（支持 LOD 流式）', color: '#eb2f96' },
  { value: 'compressed.ply', label: 'C-PLY', desc: '压缩点云格式', color: '#13c2c2' },
];

// 质量等级
const QUALITY_OPTIONS = [
  { value: 'standard', label: '标准', desc: '平衡质量和大小' },
  { value: 'high', label: '高质量', desc: '保留更多细节' },
  { value: 'ultra', label: '极致', desc: '最大精度' },
];

interface ConvertRecord {
  id: string;
  fileName: string;
  sourceFormat: string;
  targetFormat: string;
  fileSize: string;
  status: 'pending' | 'converting' | 'completed' | 'failed';
  progress: number;
  message: string;
  outputPath?: string;
  createdAt: string;
}

const ModelConvertPage: React.FC = () => {
  const [sourceFormat, setSourceFormat] = useState('ply');
  const [targetFormat, setTargetFormat] = useState('glb');
  const [quality, setQuality] = useState('standard');
  const [fileList, setFileList] = useState<any[]>([]);
  const [records, setRecords] = useState<ConvertRecord[]>([]);
  const [libraryModalOpen, setLibraryModalOpen] = useState(false);
  const [libraryModels, setLibraryModels] = useState<any[]>([]);
  const [libraryLoading, setLibraryLoading] = useState(false);
  const [selectedLibraryModels, setSelectedLibraryModels] = useState<string[]>([]);

  // 格式兼容检查
  const formatCompatible = sourceFormat !== targetFormat;

  // 加载模型库列表
  const fetchLibraryModels = useCallback(async () => {
    setLibraryLoading(true);
    try {
      const res = await axiosInstance.get('/models', { params: { page: 1, pageSize: 200 } });
      const body = res.data as any;
      setLibraryModels(body.data || []);
    } catch {
      message.error('加载模型列表失败');
    } finally {
      setLibraryLoading(false);
    }
  }, []);

  // 上传配置
  const uploadProps = {
    name: 'file',
    multiple: true,
    accept: '.ply,.glb,.gltf,.obj,.fbx,.splat,.spz',
    fileList,
    beforeUpload: (file: File) => {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const supported = ['ply', 'glb', 'gltf', 'obj', 'fbx', 'splat', 'spz'];
      if (!supported.includes(ext)) {
        message.error(`不支持 ${ext} 格式`);
        return Upload.LIST_IGNORE;
      }
      setFileList(prev => [...prev, file as any]);
      return false;
    },
    onRemove: (file: any) => {
      setFileList(prev => prev.filter(f => f.uid !== file.uid));
    },
  };

  // 提交单个转换任务
  const submitConvert = async (file: File, ext: string): Promise<ConvertRecord> => {
    const record: ConvertRecord = {
      id: Date.now().toString() + Math.random().toString(36).slice(2),
      fileName: file.name,
      sourceFormat: ext,
      targetFormat,
      fileSize: (file.size / 1024 / 1024).toFixed(1) + 'MB',
      status: 'converting',
      progress: 30,
      message: '正在转换...',
      createdAt: new Date().toLocaleString('zh-CN'),
    };

    try {
      const formData = new FormData();
      formData.append('file', file as any);
      formData.append('target_format', targetFormat);
      formData.append('quality', quality);
      const res = await axiosInstance.post('/settings/model-convert/upload', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      return { ...record, status: 'completed', progress: 100, message: '转换完成', outputPath: res.data.output_path };
    } catch (err: any) {
      return { ...record, status: 'failed', progress: 0, message: err?.response?.data?.detail || '转换失败' };
    }
  };

  // 提交模型库转换任务
  const submitLibraryConvert = async (model: any) => {
    const ext = `.${model.format}`;
    const record: ConvertRecord = {
      id: Date.now().toString() + Math.random().toString(36).slice(2),
      fileName: model.name,
      sourceFormat: model.format,
      targetFormat,
      fileSize: model.file_size ? (model.file_size / 1024 / 1024).toFixed(1) + 'MB' : '-',
      status: 'converting',
      progress: 30,
      message: '正在转换...',
      createdAt: new Date().toLocaleString('zh-CN'),
    };

    try {
      const formData = new FormData();
      formData.append('model_id', model.id);
      formData.append('target_format', targetFormat);
      const res = await axiosInstance.post('/settings/model-convert/from-library', formData);
      return { ...record, status: 'completed', progress: 100, message: '转换完成', outputPath: res.data.output_path };
    } catch (err: any) {
      return { ...record, status: 'failed', progress: 0, message: err?.response?.data?.detail || '转换失败' };
    }
  };

  // 开始转换（上传文件）
  const handleConvert = async () => {
    if (fileList.length === 0) { message.warning('请先上传文件'); return; }
    if (!formatCompatible) { message.warning('源格式和目标格式相同'); return; }

    const newRecords: ConvertRecord[] = [];
    for (const file of fileList) {
      const ext = file.name.split('.').pop()?.toLowerCase() || '';
      const r = await submitConvert(file, ext);
      newRecords.push(r);
    }
    setRecords(prev => [...newRecords, ...prev]);
    setFileList([]);
    const success = newRecords.filter(r => r.status === 'completed').length;
    message.success(`${success}/${newRecords.length} 转换成功`);
  };

  // 开始转换（模型库）
  const handleLibraryConvert = async () => {
    if (selectedLibraryModels.length === 0) { message.warning('请选择模型'); return; }
    if (!formatCompatible) { message.warning('源格式和目标格式相同'); return; }

    setLibraryModalOpen(false);
    const newRecords: ConvertRecord[] = [];
    for (const modelId of selectedLibraryModels) {
      const model = libraryModels.find((m: any) => m.id === modelId);
      if (!model) continue;
      const r = await submitLibraryConvert(model);
      newRecords.push(r);
    }
    setRecords(prev => [...newRecords, ...prev]);
    setSelectedLibraryModels([]);
    const success = newRecords.filter(r => r.status === 'completed').length;
    message.success(`${success}/${newRecords.length} 转换成功`);
  };

  // 状态配置
  const statusConfig: Record<string, { color: string; icon: React.ReactNode; label: string }> = {
    pending: { color: 'default', icon: <ClockCircleOutlined />, label: '等待中' },
    converting: { color: 'processing', icon: <LoadingOutlined />, label: '转换中' },
    completed: { color: 'success', icon: <CheckCircleOutlined />, label: '已完成' },
    failed: { color: 'error', icon: <CloseCircleOutlined />, label: '失败' },
  };

  // 表格列
  const columns = [
    {
      title: '文件名', dataIndex: 'fileName', key: 'fileName', width: 200, ellipsis: true,
      render: (text: string) => (
        <Space size={4}>
          <FileTextOutlined />
          <Text ellipsis style={{ maxWidth: 160 }}>{text}</Text>
        </Space>
      ),
    },
    {
      title: '格式', key: 'format', width: 120,
      render: (_: any, r: ConvertRecord) => (
        <Space size={4}>
          <Tag color="blue">{r.sourceFormat.toUpperCase()}</Tag>
          <SwapOutlined style={{ fontSize: 12, color: '#999' }} />
          <Tag color="green">{r.targetFormat.toUpperCase()}</Tag>
        </Space>
      ),
    },
    { title: '大小', dataIndex: 'fileSize', key: 'fileSize', width: 80 },
    {
      title: '状态', dataIndex: 'status', key: 'status', width: 100,
      render: (status: string, record: ConvertRecord) => (
        record.status === 'converting' ? (
          <Space size={4}>
            <Progress type="circle" percent={record.progress} size={20} />
            <Text style={{ fontSize: 12 }}>{record.progress}%</Text>
          </Space>
        ) : (
          <Tag color={statusConfig[status]?.color}>
            {statusConfig[status]?.icon} {statusConfig[status]?.label}
          </Tag>
        )
      ),
    },
    {
      title: '信息', dataIndex: 'message', key: 'message', width: 200, ellipsis: true,
    },
    {
      title: '时间', dataIndex: 'createdAt', key: 'createdAt', width: 140,
    },
    {
      title: '操作', key: 'actions', width: 120, fixed: 'right' as const,
      render: (_: any, record: ConvertRecord) => (
        <Space size="small">
          {record.status === 'completed' && (
            <Tooltip title="下载转换结果">
              <Button type="link" size="small" icon={<DownloadOutlined />} />
            </Tooltip>
          )}
          <Tooltip title="删除记录">
            <Button type="link" size="small" icon={<DeleteOutlined />} danger
              onClick={() => setRecords(prev => prev.filter(r => r.id !== record.id))} />
          </Tooltip>
        </Space>
      ),
    },
  ];

  return (
    <div style={{ padding: '0 0 24px 0' }}>
      {/* 标题 */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
        <Title level={5} style={{ margin: 0 }}>
          <SwapOutlined /> 模型格式转换
        </Title>
        <Text type="secondary">支持 .splat ↔ .ply ↔ .glb ↔ .obj 等格式互转</Text>
      </div>

      {/* 上传 + 设置区域 */}
      <Row gutter={16}>
        <Col span={14}>
          <Card size="small" title={<Space><InboxOutlined />上传文件</Space>} style={{ marginBottom: 16 }}>
            <Dragger {...uploadProps}>
              <p className="ant-upload-drag-icon"><InboxOutlined /></p>
              <p className="ant-upload-text">拖拽文件到此处，或点击选择文件</p>
              <p className="ant-upload-hint">支持格式: .ply .glb .gltf .obj .fbx .splat .spz</p>
            </Dragger>
            <Divider style={{ margin: '12px 0', fontSize: 12 }}>或</Divider>
            <Button
              icon={<DatabaseOutlined />}
              onClick={() => { setLibraryModalOpen(true); fetchLibraryModels(); }}
              block
            >
              从模型库选择
            </Button>
          </Card>
        </Col>
        <Col span={10}>
          <Card size="small" title={<Space><SwapOutlined />转换设置</Space>} style={{ marginBottom: 16 }}>
            <Space direction="vertical" style={{ width: '100%' }} size="middle">
              <div>
                <Text type="secondary" style={{ fontSize: 12, marginBottom: 4, display: 'block' }}>目标格式</Text>
                <Select value={targetFormat} onChange={setTargetFormat} style={{ width: '100%' }}>
                  {FORMAT_OPTIONS.filter(f => f.value !== sourceFormat).map(f => (
                    <Option key={f.value} value={f.value}>{f.label} — {f.desc}</Option>
                  ))}
                </Select>
              </div>
              <div>
                <Text type="secondary" style={{ fontSize: 12, marginBottom: 4, display: 'block' }}>转换质量</Text>
                <Radio.Group value={quality} onChange={e => setQuality(e.target.value)}>
                  {QUALITY_OPTIONS.map(q => (
                    <Radio.Button key={q.value} value={q.value}>{q.label}</Radio.Button>
                  ))}
                </Radio.Group>
              </div>
              <Divider style={{ margin: '8px 0' }} />
              <Button
                type="primary"
                icon={<SwapOutlined />}
                onClick={handleConvert}
                disabled={!formatCompatible || fileList.length === 0}
                block
                size="large"
              >
                开始转换 ({fileList.length} 个文件)
              </Button>
              {!formatCompatible && fileList.length > 0 && (
                <Alert type="warning" showIcon message="源格式和目标格式相同，请选择不同的格式" style={{ fontSize: 12 }} />
              )}
            </Space>
          </Card>
        </Col>
      </Row>

      {/* 从模型库选择弹窗 */}
      <Modal
        title={<Space><DatabaseOutlined />从模型库选择模型</Space>}
        open={libraryModalOpen}
        onCancel={() => { setLibraryModalOpen(false); setSelectedLibraryModels([]); }}
        onOk={handleLibraryConvert}
        okText={`转换所选 (${selectedLibraryModels.length}个)`}
        width={600}
        confirmLoading={false}
      >
        <List
          loading={libraryLoading}
          dataSource={libraryModels}
          rowKey="id"
          style={{ maxHeight: 400, overflow: 'auto' }}
          renderItem={(item: any) => {
            const isSelected = selectedLibraryModels.includes(item.id);
            const ext = `.${item.format}`;
            const canConvert = SUPPORTED_CONVERSIONS[`${ext}->.${targetFormat}` as any] ||
              FORMAT_OPTIONS.some(f => f.value === targetFormat && f.value !== item.format);
            return (
              <List.Item
                onClick={() => {
                  if (!canConvert) { message.warning(`不支持 ${ext} → .${targetFormat} 转换`); return; }
                  setSelectedLibraryModels(prev =>
                    isSelected ? prev.filter(id => id !== item.id) : [...prev, item.id]
                  );
                }}
                style={{ cursor: canConvert ? 'pointer' : 'not-allowed', opacity: canConvert ? 1 : 0.5 }}
                extra={
                  <Tag color={isSelected ? 'green' : 'default'}>{isSelected ? '已选' : '选择'}</Tag>
                }
              >
                <List.Item.Meta
                  avatar={<FileTextOutlined style={{ fontSize: 24, color: '#1677ff' }} />}
                  title={item.display_name || item.name}
                  description={
                    <Space size="small">
                      <Tag>{item.format?.toUpperCase()}</Tag>
                      <Text type="secondary" style={{ fontSize: 12 }}>
                        {item.file_size ? `${(item.file_size / 1024 / 1024).toFixed(1)}MB` : '-'}
                      </Text>
                      {!canConvert && <Text type="warning" style={{ fontSize: 11 }}>无法转换为 {targetFormat.toUpperCase()}</Text>}
                    </Space>
                  }
                />
              </List.Item>
            );
          }}
          locale={{ emptyText: <Empty description="模型库暂无数据" /> }}
        />
      </Modal>

      {/* 转换历史 */}
      <Card size="small" title="转换记录">
        <Table
          columns={columns}
          dataSource={records}
          rowKey="id"
          size="small"
          scroll={{ x: 900 }}
          pagination={records.length > 10 ? { pageSize: 10, showSizeChanger: true } : false}
          locale={{ emptyText: <Empty description="暂无转换记录，上传文件开始转换" /> }}
        />
      </Card>
    </div>
  );
};

export default ModelConvertPage;
