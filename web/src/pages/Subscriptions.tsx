import React, { useEffect, useState } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Modal,
  Form,
  Input,
  Message,
  Popconfirm,
  Tag,
  Switch,
  Select,
} from '@arco-design/web-react';
import { IconPlus, IconPlayArrow, IconEdit, IconDelete, IconFile } from '@arco-design/web-react/icon';
import { subscriptionApi } from '@/api/subscription';
import type { CreateSubscription } from '@/api/subscription';
import type { Subscription } from '@/types';
import MobileRecordCard from '@/components/MobileRecordCard';

const FormItem = Form.Item;

const Subscriptions: React.FC = () => {
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [loading, setLoading] = useState(false);
  const [visible, setVisible] = useState(false);
  const [logVisible, setLogVisible] = useState(false);
  const [logContent, setLogContent] = useState('');
  const [editingSubscription, setEditingSubscription] = useState<Subscription | null>(null);
  const [form] = Form.useForm<CreateSubscription>();
  const [isMobile, setIsMobile] = useState(() => window.innerWidth <= 768);

  useEffect(() => {
    loadSubscriptions(true);
    const interval = setInterval(() => {
      loadSubscriptions(false);
    }, 5000);
    return () => clearInterval(interval);
  }, []);

  useEffect(() => {
    const handler = () => setIsMobile(window.innerWidth <= 768);
    window.addEventListener('resize', handler);
    return () => window.removeEventListener('resize', handler);
  }, []);

  const loadSubscriptions = async (showLoading: boolean = true) => {
    if (showLoading) {
      setLoading(true);
    }
    try {
      const res = await subscriptionApi.list();
      setSubscriptions(res);
    } catch (error: any) {
      Message.error(error.response?.data?.error || '加载失败');
    } finally {
      if (showLoading) {
        setLoading(false);
      }
    }
  };

  const handleAdd = () => {
    setEditingSubscription(null);
    form.resetFields();
    form.setFieldsValue({
      subscription_type: 'git',
      branch: 'main',
      git_auth_method: 'none',
      schedule: '0 0 * * *',
      enabled: true,
      auto_resolve_dependencies: false,
    });
    setVisible(true);
  };

  const handleEdit = (record: Subscription) => {
    setEditingSubscription(record);
    form.resetFields();
    form.setFieldsValue({
      name: record.name,
      url: record.url,
      subscription_type: record.subscription_type || 'git',
      branch: record.branch,
      save_path: record.save_path ?? '',
      git_auth_method: record.git_auth_method ?? 'none',
      git_username: record.git_username ?? '',
      auto_resolve_dependencies: record.auto_resolve_dependencies || false,
      schedule: record.schedule,
      enabled: record.enabled,
    });
    setVisible(true);
  };

  const clearGitSecret = () => form.setFieldValue('git_secret', '');

  const handleSubmit = async () => {
    try {
      const { git_auth_method, git_username, git_secret, ...values } = await form.validate();
      const method = git_auth_method ?? 'none';
      const payload = values.subscription_type === 'git' ? {
        ...values,
        git_auth_method: method,
        ...(method === 'password' || method === 'token' ? { git_username: git_username ?? '' } : {}),
        ...(method !== 'none' && git_secret?.trim() ? { git_secret } : {}),
      } : values;
      if (editingSubscription) {
        await subscriptionApi.update(editingSubscription.id, payload);
        Message.success('更新成功');
      } else {
        await subscriptionApi.create(payload);
        Message.success('创建成功');
      }
      clearGitSecret();
      setVisible(false);
      loadSubscriptions(false);
    } catch (error: any) {
      Message.error(error.response?.data?.error || '操作失败');
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await subscriptionApi.delete(id);
      Message.success('删除成功');
      loadSubscriptions(false);
    } catch (error: any) {
      Message.error(error.response?.data?.error || '删除失败');
    }
  };

  const handleRun = async (id: number) => {
    try {
      await subscriptionApi.run(id);
      Message.success('已开始拉取，请稍后查看状态');
      // 开始轮询状态
      const pollInterval = setInterval(async () => {
        const subs = await subscriptionApi.list();
        const sub = subs.find((s: any) => s.id === id);
        if (sub && sub.last_run_status !== 'running') {
          clearInterval(pollInterval);
          loadSubscriptions(false);
          if (sub.last_run_status === 'success') {
            Message.success('拉取成功');
          } else if (sub.last_run_status === 'failed') {
            Message.error('拉取失败，请查看日志');
          }
        }
      }, 2000);
      // 30秒后停止轮询
      setTimeout(() => clearInterval(pollInterval), 30000);
    } catch (error: any) {
      Message.error(error.response?.data?.error || '启动失败');
    }
  };

  const handleToggleEnabled = async (id: number, enabled: boolean) => {
    try {
      await subscriptionApi.update(id, { enabled });
      Message.success(enabled ? '已启用' : '已禁用');
      loadSubscriptions(false);
    } catch (error: any) {
      Message.error(error.response?.data?.error || '操作失败');
    }
  };

  const handleViewLog = (record: Subscription) => {
    setLogContent(record.last_run_log || '暂无日志');
    setLogVisible(true);
  };

  const getStatusTag = (status?: string) => {
    if (!status) return <Tag color="gray">未运行</Tag>;
    if (status === 'success') return <Tag color="green">成功</Tag>;
    if (status === 'failed') return <Tag color="red">失败</Tag>;
    if (status === 'running') return <Tag color="blue">运行中</Tag>;
    return <Tag color="gray">{status}</Tag>;
  };

  const renderMobileCard = (record: Subscription) => (
    <MobileRecordCard
      key={record.id}
      eyebrow={record.subscription_type === 'single_file' ? '单文件订阅' : 'Git 仓库订阅'}
      title={record.name}
      status={<Space size={6}><Switch size="small" checked={record.enabled} onChange={(checked) => handleToggleEnabled(record.id, checked)} />{getStatusTag(record.last_run_status)}</Space>}
      fields={[
        { label: '地址', value: <span>{record.url}</span>, tooltip: record.url, wide: true },
        { label: '保存路径', value: record.save_path || '-', tooltip: record.save_path || '-' },
        { label: '分支', value: record.subscription_type === 'single_file' ? '-' : record.branch || '-' },
        { label: '定时规则', value: <code>{record.schedule}</code> },
        { label: '最后运行时间', value: record.last_run_time ? new Date(record.last_run_time).toLocaleString('zh-CN') : '-', tooltip: record.last_run_time ? new Date(record.last_run_time).toLocaleString('zh-CN') : '-' },
      ]}
      actions={(
        <>
          <Button type="text" size="small" icon={<IconPlayArrow />} onClick={() => handleRun(record.id)} title="立即运行">运行</Button>
          <Button type="text" size="small" icon={<IconFile />} onClick={() => handleViewLog(record)} disabled={!record.last_run_log} title="查看日志">日志</Button>
          <Button type="text" size="small" icon={<IconEdit />} onClick={() => handleEdit(record)} title="编辑">编辑</Button>
          <Popconfirm title="确定删除此订阅吗？" onOk={() => handleDelete(record.id)}>
            <Button type="text" size="small" status="danger" icon={<IconDelete />} title="删除">删除</Button>
          </Popconfirm>
        </>
      )}
    />
  );

  const columns = [
    {
      title: '名称',
      dataIndex: 'name',
      width: 150,
    },
    {
      title: '类型',
      dataIndex: 'subscription_type',
      width: 110,
      render: (type: string) => type === 'single_file' ? '单文件' : 'Git仓库',
    },
    {
      title: '地址',
      dataIndex: 'url',
      width: 300,
      ellipsis: true,
    },
    {
      title: '保存路径',
      dataIndex: 'save_path',
      width: 180,
      ellipsis: true,
      render: (path: string) => path || '-',
    },
    {
      title: '分支',
      dataIndex: 'branch',
      width: 100,
      render: (branch: string, record: Subscription) => record.subscription_type === 'single_file' ? '-' : branch,
    },
    {
      title: '定时规则',
      dataIndex: 'schedule',
      width: 150,
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: 80,
      render: (enabled: boolean, record: Subscription) => (
        <Switch
          checked={enabled}
          onChange={(checked) => handleToggleEnabled(record.id, checked)}
        />
      ),
    },
    {
      title: '最后运行',
      dataIndex: 'last_run_status',
      width: 100,
      render: (status: string) => getStatusTag(status),
    },
    {
      title: '最后运行时间',
      dataIndex: 'last_run_time',
      width: 180,
      render: (time: string) => time ? new Date(time).toLocaleString('zh-CN') : '-',
    },
    {
      title: '操作',
      width: 200,
      render: (_: any, record: Subscription) => (
        <Space>
          <Button
            type="text"
            size="mini"
            icon={<IconPlayArrow />}
            onClick={() => handleRun(record.id)}
            title="立即运行"
          />
          <Button
            type="text"
            size="mini"
            icon={<IconFile />}
            onClick={() => handleViewLog(record)}
            disabled={!record.last_run_log}
            title="查看日志"
          />
          <Button
            type="text"
            size="mini"
            icon={<IconEdit />}
            onClick={() => handleEdit(record)}
            title="编辑"
          />
          <Popconfirm
            title="确定删除此订阅吗？"
            onOk={() => handleDelete(record.id)}
          >
            <Button
              type="text"
              size="mini"
              status="danger"
              icon={<IconDelete />}
              title="删除"
            />
          </Popconfirm>
        </Space>
      ),
    },
  ];

  return (
    <>
      <Card
        title="订阅管理"
        extra={
          <Button type="primary" icon={<IconPlus />} onClick={handleAdd}>
            添加订阅
          </Button>
        }
      >
        {isMobile ? (
          <div className="mobile-record-list">
            {loading ? (
              <div className="mobile-record-list__loading">加载中...</div>
            ) : subscriptions.length > 0 ? (
              subscriptions.map(renderMobileCard)
            ) : (
              <div className="mobile-record-list__empty">暂无订阅</div>
            )}
          </div>
        ) : (
          <Table
            columns={columns}
            data={subscriptions}
            loading={loading}
            pagination={{ pageSize: 10 }}
            rowKey="id"
          />
        )}
      </Card>

      <Modal
        title={editingSubscription ? '编辑订阅' : '添加订阅'}
        visible={visible}
        onOk={handleSubmit}
        onCancel={() => {
          clearGitSecret();
          setVisible(false);
        }}
        autoFocus={false}
        style={{ width: '90%', maxWidth: 600 }}
      >
        <Form form={form} layout="vertical">
          <FormItem label="订阅名称" field="name" rules={[{ required: true, message: '请输入订阅名称' }]}>
            <Input placeholder="例如: 京东脚本库" />
          </FormItem>
          <FormItem label="类型" field="subscription_type" rules={[{ required: true, message: '请选择订阅类型' }]}>
            <Select onChange={clearGitSecret}>
              <Select.Option value="git">Git仓库</Select.Option>
              <Select.Option value="single_file">单文件</Select.Option>
            </Select>
          </FormItem>
          <FormItem label="地址" field="url" rules={[{ required: true, message: '请输入地址' }]}>
            <Input placeholder="Git仓库地址或单文件URL" />
          </FormItem>
          <FormItem shouldUpdate noStyle>
            {(values: Partial<CreateSubscription>) => {
              if (values.subscription_type === 'single_file') {
                return (
                  <FormItem label="保存路径（可选）" field="save_path" extra="留空时自动使用订阅地址中的文件名">
                    <Input placeholder="留空自动使用地址中的文件名，例如：example.py" />
                  </FormItem>
                );
              }

              const method = values.git_auth_method ?? 'none';
              const canKeepSecret = editingSubscription?.subscription_type === 'git'
                && editingSubscription.git_auth_method === method
                && editingSubscription.url.trim() === values.url?.trim();
              const secretLabel = method === 'ssh' ? 'SSH 私钥' : method === 'token' ? '访问 Token' : '密码';
              const secretPlaceholder = canKeepSecret ? '留空保留已保存的凭据' : `请输入${secretLabel}`;

              return (
                <>
                  <FormItem label="分支" field="branch" rules={[{ required: true, message: '请输入分支名' }]}>
                    <Input placeholder="main" />
                  </FormItem>
                  <FormItem label="认证方式" field="git_auth_method">
                    <Select onChange={clearGitSecret}>
                      <Select.Option value="none">无需认证</Select.Option>
                      <Select.Option value="password">用户名与密码</Select.Option>
                      <Select.Option value="token">Token</Select.Option>
                      <Select.Option value="ssh">SSH 私钥</Select.Option>
                    </Select>
                  </FormItem>
                  {(method === 'password' || method === 'token') && (
                    <FormItem
                      label={method === 'token' ? '用户名（可选）' : '用户名'}
                      field="git_username"
                      rules={method === 'password' ? [{ required: true, message: '请输入用户名' }] : []}
                      extra={method === 'token' ? '默认使用 oauth2；若 Git 服务要求特定用户名，请在此填写' : undefined}
                    >
                      <Input autoComplete="off" />
                    </FormItem>
                  )}
                  {method !== 'none' && (
                    <FormItem
                      key={method}
                      label={secretLabel}
                      field="git_secret"
                      rules={canKeepSecret ? [] : [{ required: true, message: `请输入${secretLabel}` }]}
                      extra={method === 'ssh'
                        ? '请粘贴无口令的部署私钥。首次连接会自动记录主机密钥，密钥变更时拒绝拉取'
                        : '支持 HTTP 和 HTTPS；HTTP 不加密凭据。请勿将凭据填在仓库地址中'}
                    >
                      {method === 'ssh' ? (
                        <Input.TextArea placeholder={secretPlaceholder} autoSize={{ minRows: 4, maxRows: 8 }} autoComplete="off" spellCheck={false} />
                      ) : (
                        <Input.Password placeholder={secretPlaceholder} autoComplete="new-password" />
                      )}
                    </FormItem>
                  )}
                  <FormItem label="自动解析依赖" field="auto_resolve_dependencies" triggerPropName="checked" extra="拉取后解析 package.json 或 requirements.txt，并自动添加不存在的依赖">
                    <Switch />
                  </FormItem>
                </>
              );
            }}
          </FormItem>
          <FormItem label="定时规则" field="schedule" rules={[{ required: true, message: '请输入定时规则' }]}>
            <Input placeholder="0 0 * * * (每天0点)" />
          </FormItem>
          <FormItem label="启用" field="enabled" triggerPropName="checked">
            <Switch />
          </FormItem>
        </Form>
      </Modal>

      <Modal
        title="运行日志"
        visible={logVisible}
        onCancel={() => setLogVisible(false)}
        footer={null}
        style={{ width: '90%', maxWidth: 800 }}
      >
        <pre style={{
          background: '#1e1e1e',
          color: '#d4d4d4',
          padding: 16,
          borderRadius: 4,
          maxHeight: 500,
          overflow: 'auto',
          fontSize: 12,
          lineHeight: 1.5,
        }}>
          {logContent}
        </pre>
      </Modal>
    </>
  );
};

export default Subscriptions;
