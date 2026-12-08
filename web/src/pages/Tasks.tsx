import React, { useEffect, useState, useRef } from 'react';
import {
  Card,
  Table,
  Button,
  Space,
  Modal,
  Form,
  Input,
  InputNumber,
  Switch,
  Message,
  Popconfirm,
  Tag,
  Select,
  Tabs,
  Grid,
  Divider,
  Spin,
  Dropdown,
  Menu,
  Typography,
  Radio,
  Checkbox,
} from '@arco-design/web-react';
import { IconPlus, IconPlayArrow, IconEdit, IconDelete, IconInfoCircle, IconStop, IconFile, IconMore, IconLink, IconPoweroff, IconNotification, IconCopy } from '@arco-design/web-react/icon';
import { taskApi } from '@/api/task';
import { logApi } from '@/api/log';
import { notificationApi } from '@/api/notification';
import axios from 'axios';
import type { Task, TaskNotificationConfig, ChannelConfig } from '@/types';
import { copyTextToClipboard } from '@/utils/clipboard';
import MobileRecordCard from '@/components/MobileRecordCard';

const FormItem = Form.Item;
const { Option } = Select;
const { Row, Col } = Grid;
const TabPane = Tabs.TabPane;

const parseDotEnvToJson = (dotenv: string): string => {
  const result: Record<string, string> = {};
  for (const line of dotenv.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.substring(0, eqIdx).trim();
    let value = trimmed.substring(eqIdx + 1);
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) result[key] = value;
  }
  return Object.keys(result).length > 0 ? JSON.stringify(result, null, 2) : '';
};

const jsonToDotEnv = (json: string): string => {
  if (!json || !json.trim()) return '';
  try {
    const obj = JSON.parse(json);
    return Object.entries(obj)
      .map(([k, v]) => `${k}=${v}`)
      .join('\n');
  } catch {
    return json;
  }
};

type StartupSupplementCronSummary =
  | { status: 'valid'; occurrenceCount: number }
  | { status: 'invalid' }
  | { status: 'none' };

const parseCronField = (
  field: string, min: number, max: number, names?: Record<string, number>, isWeekday = false,
): Set<number> | null => {
  const values = new Set<number>();
  const ordinal = (value: string) => names?.[value] ?? (/^\d+$/.test(value) ? Number(value) : NaN);
  for (const rawPart of field.toUpperCase().split(',')) {
    const [base, rawStep, extraStep] = rawPart.split('/');
    const step = rawStep === undefined ? 1 : /^\d+$/.test(rawStep) ? Number(rawStep) : NaN;
    if (extraStep !== undefined || !Number.isInteger(step) || step < 1 || step > 0xffff_ffff) return null;

    let start = min;
    let end = max;
    if (base !== '*' && !(isWeekday && base === '?')) {
      const [rawStart, rawEnd, extraBound] = base.split('-');
      if (extraBound !== undefined) return null;
      start = ordinal(rawStart);
      end = rawEnd === undefined ? (rawStep === undefined ? start : max) : ordinal(rawEnd);
    }

    if (!Number.isInteger(start) || !Number.isInteger(end) || start < min || end > max || start > end) return null;
    if (isWeekday && end === 7) values.add(0);
    for (let value = start; value <= end; value += step) values.add(isWeekday ? value % 7 : value);
  }
  return values;
};

const getStartupSupplementCronSummary = (cron: unknown): StartupSupplementCronSummary => {
  const expressions = Array.isArray(cron) ? cron : [cron];
  if (expressions.length === 0 || expressions.some(value => typeof value !== 'string' || !value.trim())) {
    return { status: 'invalid' };
  }

  const monthNames = { JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6, JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
  const dayNames = {
    SUN: 0, SUNDAY: 0, MON: 1, MONDAY: 1, TUE: 2, TUES: 2, TUESDAY: 2, WED: 3, WEDNESDAY: 3,
    THU: 4, THURS: 4, THURSDAY: 4, FRI: 5, FRIDAY: 5, SAT: 6, SATURDAY: 6,
  };
  const today = new Date();
  let occurrenceCount = 0;

  for (const expression of expressions as string[]) {
    const fields = expression.trim().split(/\s+/);
    if (fields.length !== 5 && fields.length !== 6) return { status: 'invalid' };
    const [secondField, minuteField, hourField, dayOfMonthField, monthField, dayOfWeekField] = fields.length === 5
      ? ['0', ...fields]
      : fields;
    const seconds = parseCronField(secondField, 0, 59);
    const minutes = parseCronField(minuteField, 0, 59);
    const hours = parseCronField(hourField, 0, 23);
    const daysOfMonth = parseCronField(dayOfMonthField.replace(/\?/g, '*'), 1, 31);
    const months = parseCronField(monthField, 1, 12, monthNames);
    const daysOfWeek = parseCronField(dayOfWeekField, 0, 7, dayNames, true);
    if (!seconds || !minutes || !hours || !daysOfMonth || !months || !daysOfWeek) return { status: 'invalid' };

    if (!months.has(today.getMonth() + 1) || !daysOfMonth.has(today.getDate()) || !daysOfWeek.has(today.getDay())) continue;

    occurrenceCount += hours.size * minutes.size * seconds.size;
    if (occurrenceCount > 1) return { status: 'valid', occurrenceCount };
  }

  return occurrenceCount === 0
    ? { status: 'none' }
    : { status: 'valid', occurrenceCount };
};

const Tasks: React.FC = () => {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [runningTasks, setRunningTasks] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(false);
  const [visible, setVisible] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [form] = Form.useForm();
  const [isMobile, setIsMobile] = useState(window.innerWidth < 768);
  const [mobilePage, setMobilePage] = useState(1);
  const mobilePageSize = 10;
  const [taskEnvFormat, setTaskEnvFormat] = useState<'json' | 'dotenv'>('json');

  // 分组相关状态
  const [groups, setGroups] = useState<any[]>([]);
  const [activeTab, setActiveTab] = useState<string>('all');
  const [searchInput, setSearchInput] = useState<string>('');
  const [searchKeyword, setSearchKeyword] = useState<string>('');
  const [groupManageVisible, setGroupManageVisible] = useState(false);
  const [groupModalVisible, setGroupModalVisible] = useState(false);
  const [editingGroup, setEditingGroup] = useState<any>(null);
  const [groupForm] = Form.useForm();

  // 日志相关状态
  const [logVisible, setLogVisible] = useState(false);
  const [logContent, setLogContent] = useState('');
  const [logLoading, setLogLoading] = useState(false);
  const [isLiveLog, setIsLiveLog] = useState(false);
  const [currentViewTask, setCurrentViewTask] = useState<Task | null>(null);
  const [elapsedTime, setElapsedTime] = useState<number>(0);
  const eventSourceRef = useRef<EventSource | null>(null);
  const runningTasksEventSourceRef = useRef<EventSource | null>(null);
  const timerRef = useRef<number | null>(null);

  // Webhook相关状态
  const [webhookVisible, setWebhookVisible] = useState(false);
  const [webhookToken, setWebhookToken] = useState<string>('');
  const [currentWebhookTaskId, setCurrentWebhookTaskId] = useState<number | null>(null);

  // 任务通知配置相关状态
  const [taskNotifEnabled, setTaskNotifEnabled] = useState(false);
  const [taskNotifOnSuccess, setTaskNotifOnSuccess] = useState<boolean>(false);
  const [taskNotifOnFailure, setTaskNotifOnFailure] = useState<boolean>(true);
  const [taskNotifOnKilled, setTaskNotifOnKilled] = useState<boolean>(true);
  const [taskNotifChannelIds, setTaskNotifChannelIds] = useState<string[]>([]);
  const [globalChannels, setGlobalChannels] = useState<ChannelConfig[]>([]);

  useEffect(() => {
    loadGroups();
    loadWebhookToken();

    // 使用SSE订阅运行中的任务
    const token = localStorage.getItem('token');
    const url = `/api/tasks/running/stream${token ? `?token=${token}` : ''}`;

    const connectRunningTasksSSE = () => {
      const eventSource = new EventSource(url);
      runningTasksEventSourceRef.current = eventSource;

      eventSource.onopen = () => {
        console.log('运行任务SSE连接已建立');
      };

      eventSource.onmessage = (event) => {
        try {
          const update = JSON.parse(event.data);
          console.log('收到运行中任务更新:', update);

          // 更新运行中任务列表
          setRunningTasks(new Set<number>(update.running_ids));

          // 如果任务开始，立即更新执行时间为当前时间（不显示耗时）
          if (update.change_type === 'started' && update.changed_task_id) {
            setTasks(prevTasks =>
              prevTasks.map(t =>
                t.id === update.changed_task_id
                  ? { ...t, last_run_at: new Date().toISOString(), last_run_duration: undefined }
                  : t
              )
            );
          }

          // 如果任务结束且包含任务数据，直接更新本地状态
          if (update.change_type === 'finished' && update.task_data) {
            setTasks(prevTasks =>
              prevTasks.map(t => t.id === update.changed_task_id ? update.task_data : t)
            );
          }
        } catch (error) {
          console.error('解析运行任务数据失败:', error);
        }
      };

      eventSource.onerror = (error) => {
        console.error('运行任务SSE错误:', error);
        eventSource.close();
        // 3秒后重连
        setTimeout(connectRunningTasksSSE, 3000);
      };
    };

    connectRunningTasksSSE();

    // 监听窗口大小变化
    const handleResize = () => {
      setIsMobile(window.innerWidth < 768);
    };
    window.addEventListener('resize', handleResize);

    return () => {
      window.removeEventListener('resize', handleResize);
      // 清理SSE连接
      if (eventSourceRef.current) {
        eventSourceRef.current.close();
      }
      if (runningTasksEventSourceRef.current) {
        runningTasksEventSourceRef.current.close();
      }
      // 清理计时器
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    loadTasks();
  }, [activeTab, searchKeyword]);

  useEffect(() => {
    setMobilePage(1);
  }, [activeTab, searchKeyword]);

  const loadGroups = async () => {
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get('/api/task-groups', {
        headers: { Authorization: `Bearer ${token}` },
      });
      setGroups(res.data);
    } catch (error) {
      console.error('Failed to load groups:', error);
    }
  };

  const loadTasks = async () => {
    setLoading(true);
    try {
      const search = searchKeyword.trim() || undefined;
      if (activeTab === 'all') {
        const res: any = await taskApi.list(search ? { search } : undefined);
        setTasks(res);
      } else {
        const groupId = parseInt(activeTab);
        const token = localStorage.getItem('token');
        const res = await axios.get(`/api/task-groups/${groupId}/tasks`, {
          headers: { Authorization: `Bearer ${token}` },
          params: search ? { search } : undefined,
        });
        setTasks(res.data);
      }
    } finally {
      setLoading(false);
    }
  };

  const loadWebhookToken = async () => {
    try {
      const token = localStorage.getItem('token');
      const res = await axios.get('/api/system/webhook-config', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.data.configured && res.data.token) {
        setWebhookToken(res.data.token);
      }
    } catch (error) {
      console.error('Failed to load webhook token:', error);
    }
  };

  const loadGlobalChannels = async () => {
    try {
      const config = await notificationApi.getConfig();
      setGlobalChannels(config.channels || []);
    } catch (error) {
      console.error('Failed to load notification channels:', error);
    }
  };

  const resetNotifState = (notifJson?: string | null) => {
    if (notifJson) {
      try {
        const notif: TaskNotificationConfig = JSON.parse(notifJson);
        setTaskNotifEnabled(notif.enabled);
        setTaskNotifOnSuccess(notif.on_success ?? false);
        setTaskNotifOnFailure(notif.on_failure ?? true);
        setTaskNotifOnKilled(notif.on_killed ?? true);
        setTaskNotifChannelIds(notif.channel_ids ?? []);
        return;
      } catch { /* fallthrough */ }
    }
    setTaskNotifEnabled(false);
    setTaskNotifOnSuccess(false);
    setTaskNotifOnFailure(true);
    setTaskNotifOnKilled(true);
    setTaskNotifChannelIds([]);
  };

  const showWebhookUrl = (taskId: number) => {
    setCurrentWebhookTaskId(taskId);
    setWebhookVisible(true);
  };

  const copyWebhookUrl = async () => {
    if (currentWebhookTaskId) {
      const url = `${window.location.origin}/api/webhook/tasks/${currentWebhookTaskId}/trigger`;
      try {
        await copyTextToClipboard(url);
        Message.success('Webhook URL已复制到剪贴板');
      } catch {
        Message.error('复制失败');
      }
    }
  };

  const handleEditGroup = (group: any) => {
    setEditingGroup(group);
    groupForm.setFieldsValue(group);
    setGroupModalVisible(true);
  };

  const handleSubmitGroup = async () => {
    try {
      const values = await groupForm.validate();
      const token = localStorage.getItem('token');

      if (editingGroup) {
        await axios.put(`/api/task-groups/${editingGroup.id}`, values, {
          headers: { Authorization: `Bearer ${token}` },
        });
        Message.success('更新成功');
      } else {
        await axios.post('/api/task-groups', values, {
          headers: { Authorization: `Bearer ${token}` },
        });
        Message.success('创建成功');
      }
      setGroupModalVisible(false);
      loadGroups();
    } catch (error: any) {
      Message.error(error.response?.data?.error || '操作失败');
    }
  };

  const handleDeleteGroup = async (id: number) => {
    try {
      const token = localStorage.getItem('token');
      await axios.delete(`/api/task-groups/${id}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      Message.success('删除成功');
      if (activeTab === id.toString()) {
        setActiveTab('all');
      }
      loadGroups();
    } catch (error: any) {
      Message.error(error.response?.data?.error || '删除失败');
    }
  };

  const handleAdd = () => {
    setEditingTask(null);
    form.resetFields();
    form.setFieldsValue({
      type: 'cron',
      enabled: true,
      cron: ['*/5 * * * *'],
      timeout: 0,
      startup_supplement_enabled: false,
    });
    setTaskEnvFormat('json');
    resetNotifState(null);
    loadGlobalChannels();
    setVisible(true);
  };

  const handleEdit = (task: Task) => {
    setEditingTask(task);
    const formData = {
      ...task,
      cron: Array.isArray(task.cron) ? task.cron : [task.cron],
      startup_supplement_enabled: task.startup_supplement_enabled ?? false,
    };
    form.setFieldsValue(formData);
    setTaskEnvFormat('json');
    resetNotifState(task.notification);
    loadGlobalChannels();
    setVisible(true);
  };

  const handleClone = (task: Task) => {
    setEditingTask(null);
    form.resetFields();
    form.setFieldsValue({
      name: `${task.name} 克隆任务`,
      type: task.type,
      group_id: task.group_id,
      cron: Array.isArray(task.cron) ? task.cron : [task.cron],
      command: task.command,
      enabled: task.enabled,
      working_dir: task.working_dir,
      timeout: task.timeout,
      startup_supplement_enabled: task.startup_supplement_enabled ?? false,
      pre_command: task.pre_command,
      post_command: task.post_command,
      env: task.env,
    });
    setTaskEnvFormat('json');
    resetNotifState(task.notification);
    loadGlobalChannels();
    setVisible(true);
  };

  const handleSubmit = async () => {
    try {
      const values = await form.validate();

      if (values.type !== 'cron') {
        values.cron = ['0 0 * * *'];
        values.startup_supplement_enabled = false;
      }

      if (values.env && taskEnvFormat === 'dotenv') {
        values.env = parseDotEnvToJson(values.env);
      }

      // 构造任务级通知配置 JSON
      const notifConfig: TaskNotificationConfig = taskNotifEnabled
        ? {
            enabled: true,
            on_success: taskNotifOnSuccess,
            on_failure: taskNotifOnFailure,
            on_killed: taskNotifOnKilled,
            channel_ids: taskNotifChannelIds.length > 0 ? taskNotifChannelIds : undefined,
          }
        : { enabled: false };
      values.notification = JSON.stringify(notifConfig);

      if (editingTask) {
        const updated = await taskApi.update(editingTask.id, values);
        Message.success('更新成功');
        setTasks(prev => prev.map(t => t.id === editingTask.id ? updated : t));
      } else {
        const created = await taskApi.create(values);
        Message.success('创建成功');
        setTasks(prev => [...prev, created]);
      }
      setVisible(false);
    } catch (error: any) {
      Message.error(error.response?.data?.error || '操作失败');
    }
  };

  const handleDelete = async (id: number) => {
    try {
      await taskApi.delete(id);
      Message.success('删除成功');
      setTasks(prev => prev.filter(t => t.id !== id));
    } catch (error: any) {
      Message.error(error.response?.data?.error || '删除失败');
    }
  };

  const handleToggleEnabled = async (id: number, enabled: boolean) => {
    try {
      const updated = await taskApi.toggleEnabled(id, enabled);
      Message.success(enabled ? '任务已启用' : '任务已禁用');
      setTasks(prev => prev.map(t => t.id === id ? updated : t));
    } catch (error: any) {
      Message.error(error.response?.data?.error || '操作失败');
    }
  };

  const handleRun = async (id: number) => {
    try {
      await taskApi.run(id);
      Message.success('任务已开始执行');
      // SSE会自动更新运行状态和任务数据，无需手动刷新
    } catch (error: any) {
      Message.error(error.response?.data?.error || '执行失败');
    }
  };

  const handleKill = async (id: number) => {
    try {
      await taskApi.kill(id);
      Message.success('任务已终止');
      // SSE会自动更新运行状态和任务数据
    } catch (error: any) {
      Message.error(error.response?.data?.error || '终止失败');
    }
  };

  const handleViewLog = async (task: Task) => {
    setLogVisible(true);
    setLogContent('');
    setLogLoading(true);
    setCurrentViewTask(task);

    // 清除之前的计时器
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }

    // 直接使用当前的 runningTasks 状态判断
    const isRunning = runningTasks.has(task.id);
    console.log('查看日志 - 任务ID:', task.id, '是否运行中:', isRunning);

    if (isRunning) {
        // 实时日志 - 使用SSE
        setIsLiveLog(true);

        // 先获取最近的执行记录
        try {
          const executions: any = await taskApi.listExecutions();
          console.log('执行记录列表:', executions);

          // 找到该任务的执行记录（ExecutionInfo没有status字段，直接找task_id匹配的）
          const currentExecution = executions.find((e: any) => e.task_id === task.id);

          console.log('当前执行记录:', currentExecution);

          if (currentExecution) {
            // 启动实时耗时计时器 - 使用执行记录的开始时间
            const startTimestamp = new Date(currentExecution.started_at).getTime();
            setElapsedTime(Date.now() - startTimestamp);

            timerRef.current = setInterval(() => {
              setElapsedTime(Date.now() - startTimestamp);
            }, 100);

            // 连接SSE获取实时日志
            const token = localStorage.getItem('token');
            const url = `/api/executions/${currentExecution.execution_id}/logs${token ? `?token=${token}` : ''}`;

            console.log('连接SSE:', url);
            setLogContent('[正在连接日志流...]\n');

            const eventSource = new EventSource(url);
            eventSourceRef.current = eventSource;

            // 设置连接超时
            const connectTimeout = setTimeout(() => {
              if (eventSource.readyState === EventSource.CONNECTING) {
                console.warn('SSE连接超时');
                setLogContent(prev => prev + '[连接超时，请检查网络或任务状态]\n');
              }
            }, 5000);

            eventSource.onopen = () => {
              clearTimeout(connectTimeout);
              setLogLoading(false);
              console.log('SSE连接已建立');
              setLogContent(prev => prev.replace('[正在连接日志流...]\n', '[日志流已连接]\n'));
            };

            eventSource.onmessage = (event) => {
              setLogLoading(false);
              console.log('收到日志:', event.data);
              setLogContent(prev => prev + event.data + '\n');
            };

            eventSource.onerror = (error) => {
              clearTimeout(connectTimeout);
              console.error('SSE错误:', error);
              eventSource.close();
              setIsLiveLog(false);
              setLogLoading(false);

              // 停止计时器
              if (timerRef.current) {
                clearInterval(timerRef.current);
                timerRef.current = null;
              }

              // 不要覆盖已有的日志内容
              setLogContent(prev => prev ? prev + '\n[日志流已结束]' : '日志流连接失败');
            };
          } else {
            setLogLoading(false);
            setLogContent('未找到运行中的执行记录');
          }
        } catch (error) {
          console.error('获取执行记录失败:', error);
          setLogLoading(false);
          setLogContent('获取执行记录失败');
        }
      } else {
        // 历史日志 - 直接获取最后一次执行的日志详情
        setIsLiveLog(false);

        try {
          const logDetail = await logApi.getLatestByTask(task.id);
          setLogLoading(false);
          const startTime = new Date(logDetail.created_at).toLocaleString('zh-CN');
          setLogContent(`[任务开始时间: ${startTime}]\n${logDetail.output || '无日志输出'}`);
        } catch (error: any) {
          setLogLoading(false);
          if (error.response?.status === 404) {
            setLogContent('暂无执行日志');
          } else {
            setLogContent('获取日志失败: ' + (error.message || '未知错误'));
          }
        }
      }
  };

  const handleCloseLog = () => {
    setLogVisible(false);
    setLogContent('');
    setIsLiveLog(false);
    setCurrentViewTask(null);
    setElapsedTime(0);

    // 关闭SSE连接
    if (eventSourceRef.current) {
      eventSourceRef.current.close();
      eventSourceRef.current = null;
    }

    // 清除计时器
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  const getTaskTypeTag = (type: string) => {
    const typeMap: Record<string, { color: string; text: string }> = {
      cron: { color: 'blue', text: '定时任务' },
      manual: { color: 'orange', text: '手动任务' },
      startup: { color: 'green', text: '开机任务' },
    };
    const config = typeMap[type] || { color: 'gray', text: type };
    return <Tag color={config.color}>{config.text}</Tag>;
  };

  const renderMobileCard = (record: Task) => {
    const isRunning = runningTasks.has(record.id);
    const cronValue = record.type === 'cron'
      ? (Array.isArray(record.cron) ? record.cron.join(' · ') : record.cron)
      : '非定时任务';
    return (
      <MobileRecordCard
        key={record.id}
        eyebrow={cronValue}
        title={record.name}
        status={(
          <Space size={4}>
            <Tag color={record.enabled ? 'green' : 'gray'}>{record.enabled ? '启用' : '禁用'}</Tag>
            {isRunning && <Tag color="blue">运行中</Tag>}
          </Space>
        )}
        fields={[
          { label: '类型', value: getTaskTypeTag(record.type) },
          { label: '最后执行', value: record.last_run_at ? new Date(record.last_run_at).toLocaleString('zh-CN') : '-', wide: true },
          { label: '下次执行', value: record.next_run_at ? new Date(record.next_run_at).toLocaleString('zh-CN') : '-', wide: true },
          { label: '命令', value: <code>{record.command}</code>, tooltip: record.command, wide: true },
        ]}
        actions={(
          <>
            {isRunning ? (
              <Popconfirm title="确定终止此任务吗？" onOk={() => handleKill(record.id)}>
                <Button type="text" size="small" status="warning" icon={<IconStop />}>终止</Button>
              </Popconfirm>
            ) : (
              <Button type="text" size="small" icon={<IconPlayArrow />} onClick={() => handleRun(record.id)}>执行</Button>
            )}
            <Button type="text" size="small" icon={<IconFile />} onClick={() => handleViewLog(record)}>日志</Button>
            <Dropdown droplist={(
              <Menu>
                <Menu.Item key="edit" onClick={() => handleEdit(record)} disabled={isRunning}><Space><IconEdit />编辑</Space></Menu.Item>
                <Menu.Item key="clone" onClick={() => handleClone(record)}><Space><IconCopy />克隆</Space></Menu.Item>
                <Menu.Item key="toggle" onClick={() => handleToggleEnabled(record.id, !record.enabled)} disabled={isRunning}><Space><IconPoweroff />{record.enabled ? '禁用' : '启用'}</Space></Menu.Item>
                {webhookToken && <Menu.Item key="webhook" onClick={() => showWebhookUrl(record.id)}><Space><IconLink />Webhook</Space></Menu.Item>}
                <Menu.Item key="delete" onClick={() => Modal.confirm({ title: '确定删除此任务吗？', onOk: () => handleDelete(record.id) })} disabled={isRunning}><Space><IconDelete />删除</Space></Menu.Item>
              </Menu>
            )} position="bl">
              <Button type="text" size="small" icon={<IconMore />} />
            </Dropdown>
          </>
        )}
      />
    );
  };

  const columns = [
    {
      title: '任务名称',
      dataIndex: 'name',
      width: isMobile ? 100 : 200,
      render: (name: string) => <span>{name}</span>,
    },
    {
      title: '类型',
      dataIndex: 'type',
      width: isMobile ? 70 : 120,
      render: (type: string) => getTaskTypeTag(type),
    },
    {
      title: 'Cron表达式',
      dataIndex: 'cron',
      width: isMobile ? 120 : 200,
      render: (cron: string | string[], record: Task) => {
        if (record.type !== 'cron') return '-';
        const cronArray = Array.isArray(cron) ? cron : [cron];
        return (
          <div style={{ fontSize: isMobile ? '10px' : '12px' }}>
            {cronArray.map((c, idx) => (
              <code key={idx} style={{ display: 'block', marginBottom: idx < cronArray.length - 1 ? '4px' : 0 }}>
                {c}
              </code>
            ))}
          </div>
        );
      },
    },
    {
      title: '命令',
      dataIndex: 'command',
      width: isMobile ? 120 : 250,
      ellipsis: true,
      render: (command: string) => (
        <span style={{ fontFamily: 'monospace', fontSize: isMobile ? '10px' : '12px' }}>{command}</span>
      ),
    },
    {
      title: '状态',
      dataIndex: 'enabled',
      width: isMobile ? 70 : 100,
      render: (enabled: boolean, record: Task) => {
        const isRunning = runningTasks.has(record.id);
        return (
          <Space direction="vertical" size="small">
            <Tag color={enabled ? 'green' : 'gray'}>
              {enabled ? '启用' : '禁用'}
            </Tag>
            {isRunning && (
              <Tag color="blue" icon={<IconPlayArrow />}>
                {!isMobile && '运行中'}
              </Tag>
            )}
          </Space>
        );
      },
    },
    {
      title: '最后执行',
      dataIndex: 'last_run_at',
      width: isMobile ? 130 : 180,
      render: (time: string, record: Task) => {
        if (!time) return '-';
        const duration = record.last_run_duration
          ? ` (${record.last_run_duration}ms)`
          : '';
        return (
          <div>
            <div style={{ fontSize: isMobile ? '11px' : '14px' }}>
              {new Date(time).toLocaleString('zh-CN')}
            </div>
            {duration && !isMobile && (
              <div style={{ fontSize: 12, color: 'var(--color-text-3)' }}>
                {duration}
              </div>
            )}
          </div>
        );
      },
    },
    {
      title: '下次执行',
      dataIndex: 'next_run_at',
      width: isMobile ? 130 : 180,
      render: (time: string) =>
        time ? (
          <span style={{ fontSize: isMobile ? '11px' : '14px' }}>
            {new Date(time).toLocaleString('zh-CN')}
          </span>
        ) : '-',
    },
    {
      title: '操作',
      width: isMobile ? 100 : 180,
      fixed: 'right' as const,
      render: (_: any, record: Task) => {
        const isRunning = runningTasks.has(record.id);

        const droplist = (
          <Menu>
            <Menu.Item key="edit" onClick={() => handleEdit(record)} disabled={isRunning}>
              <Space>
                <IconEdit />
                编辑
              </Space>
            </Menu.Item>
            <Menu.Item key="clone" onClick={() => handleClone(record)}>
              <Space>
                <IconCopy />
                克隆
              </Space>
            </Menu.Item>
            <Menu.Item
              key="toggle"
              onClick={() => handleToggleEnabled(record.id, !record.enabled)}
              disabled={isRunning}
            >
              <Space>
                <IconPoweroff />
                {record.enabled ? '禁用' : '启用'}
              </Space>
            </Menu.Item>
            {webhookToken && (
              <Menu.Item key="webhook" onClick={() => showWebhookUrl(record.id)}>
                <Space>
                  <IconLink />
                  Webhook
                </Space>
              </Menu.Item>
            )}
            <Menu.Item key="delete" onClick={() => {
              Modal.confirm({
                title: '确定删除此任务吗？',
                onOk: () => handleDelete(record.id),
              });
            }} disabled={isRunning}>
              <Space>
                <IconDelete />
                删除
              </Space>
            </Menu.Item>
          </Menu>
        );

        return (
          <Space size={4}>
            {isRunning ? (
              <Popconfirm
                title="确定终止此任务吗？"
                onOk={() => handleKill(record.id)}
              >
                <Button
                  type="text"
                  size="mini"
                  status="warning"
                  icon={<IconStop />}
                >
                  {!isMobile && '终止'}
                </Button>
              </Popconfirm>
            ) : (
              <Button
                type="text"
                size="mini"
                icon={<IconPlayArrow />}
                onClick={() => handleRun(record.id)}
              >
                {!isMobile && '执行'}
              </Button>
            )}
            <Button
              type="text"
              size="mini"
              icon={<IconFile />}
              onClick={() => handleViewLog(record)}
            >
              {!isMobile && '日志'}
            </Button>
            <Dropdown droplist={droplist} position="bl">
              <Button type="text" size="mini" icon={<IconMore />} />
            </Dropdown>
          </Space>
        );
      },
    },
  ];

  const renderTabContent = () => {
  const mobilePageCount = Math.max(1, Math.ceil(tasks.length / mobilePageSize));
  const mobileTasks = tasks.slice((mobilePage - 1) * mobilePageSize, mobilePage * mobilePageSize);

    return (
      <div>
        <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ color: '#86909c' }}>共 {tasks.length} 个任务</span>
          <Button type="primary" icon={<IconPlus />} onClick={handleAdd}>新建任务</Button>
        </div>
        {isMobile ? (
          <div className="mobile-record-list">
            {loading ? (
              <div className="mobile-record-list__loading">加载中...</div>
            ) : tasks.length > 0 ? (
              mobileTasks.map(renderMobileCard)
            ) : (
              <div className="mobile-record-list__empty">暂无任务</div>
            )}
            {!loading && tasks.length > mobilePageSize && (
              <div className="mobile-record-list__pagination">
                <Button
                  size="small"
                  disabled={mobilePage <= 1}
                  onClick={() => setMobilePage((page) => Math.max(1, page - 1))}
                >
                  上一页
                </Button>
                <span>第 {mobilePage} / {mobilePageCount} 页</span>
                <Button
                  size="small"
                  disabled={mobilePage >= mobilePageCount}
                  onClick={() => setMobilePage((page) => Math.min(mobilePageCount, page + 1))}
                >
                  下一页
                </Button>
              </div>
            )}
          </div>
        ) : (
          <Table
            columns={columns}
            data={tasks}
            loading={loading}
            pagination={{ pageSize: 10 }}
            scroll={{ x: 1410 }}
            rowKey="id"
            rowClassName={(record: Task) => (!record.enabled ? 'task-row-disabled' : '')}
          />
        )}
      </div>
    );
  };

  return (
    <>
      <Card title="任务管理">
        <div style={{ marginBottom: 16, display: 'flex', justifyContent: 'flex-end', alignItems: 'center' }}>
          <Input.Search
            allowClear
            placeholder="搜索任务名称或命令，回车搜索"
            value={searchInput}
            onChange={(v) => {
              setSearchInput(v);
              if (v === '' && searchKeyword !== '') {
                setSearchKeyword('');
              }
            }}
            onSearch={(v) => setSearchKeyword(v.trim())}
            style={{ width: isMobile ? 200 : 280 }}
          />
        </div>
        <Tabs
          activeTab={activeTab}
          onChange={setActiveTab}
          type="card"
          extra={
            <Button size="mini" onClick={() => setGroupManageVisible(true)}>
              管理分组
            </Button>
          }
        >
          <TabPane key="all" title="全部任务">
            {renderTabContent()}
          </TabPane>
          {groups.map(group => (
            <TabPane
              key={group.id.toString()}
              title={group.name}
            >
              {renderTabContent()}
            </TabPane>
          ))}
        </Tabs>

      <Modal
        title={editingTask ? '编辑任务' : '新建任务'}
        visible={visible}
        onOk={handleSubmit}
        onCancel={() => setVisible(false)}
        autoFocus={false}
        style={{ width: '90%', maxWidth: 800 }}
      >
        <Form form={form} layout="vertical">
          <Tabs defaultActiveTab="basic">
            <TabPane key="basic" title="基础配置">
              <Row gutter={16}>
                <Col span={12}>
                  <FormItem label="任务名称" field="name" rules={[{ required: true, message: '请输入任务名称' }]}>
                    <Input placeholder="请输入任务名称" />
                  </FormItem>
                </Col>
                <Col span={12}>
                  <FormItem label="任务类型" field="type" rules={[{ required: true }]}>
                    <Select placeholder="请选择任务类型">
                      <Option value="cron">定时任务</Option>
                      <Option value="manual">手动任务</Option>
                      <Option value="startup">开机任务</Option>
                    </Select>
                  </FormItem>
                </Col>
              </Row>

              <Row gutter={16}>
                <Col span={12}>
                  <FormItem label="任务分组" field="group_id">
                    <Select placeholder="请选择分组（可选）" allowClear>
                      {groups.map(group => (
                        <Option key={group.id} value={group.id}>{group.name}</Option>
                      ))}
                    </Select>
                  </FormItem>
                </Col>
              </Row>

              <Form.Item noStyle shouldUpdate>
                {(values) => {
                  const taskType = values.type;
                  return taskType === 'cron' ? (
                    <FormItem
                      label="Cron表达式"
                      field="cron"
                      rules={[
                        {
                          required: true,
                          type: 'array',
                          minLength: 1,
                          message: '请至少添加一个Cron表达式'
                        }
                      ]}
                      extra={
                        <Space size="mini" style={{ fontSize: 12, color: 'var(--color-text-3)' }}>
                          <IconInfoCircle />
                          <span>支持5字段（分 时 日 月 周）或6字段（秒 分 时 日 月 周），例如: */5 * * * * 或 0 */5 * * * *</span>
                        </Space>
                      }
                    >
                      <Form.List field="cron">
                        {(fields, { add, remove }) => (
                          <div>
                            {fields.map((field, index) => (
                              <div key={field.key} style={{ marginBottom: 8 }}>
                                <Space style={{ width: '100%', alignItems: 'flex-start' }}>
                                  <FormItem
                                    field={field.field}
                                    rules={[{ required: true, message: '请输入Cron表达式' }]}
                                    style={{ marginBottom: 0, flex: 1 }}
                                  >
                                    <Input
                                      placeholder="例如: */5 * * * * 或 0 */5 * * * *"
                                      style={{ width: '100%' }}
                                    />
                                  </FormItem>
                                  {fields.length > 1 && (
                                    <Button
                                      type="text"
                                      status="danger"
                                      icon={<IconDelete />}
                                      onClick={() => remove(index)}
                                    />
                                  )}
                                </Space>
                              </div>
                            ))}
                            <Button
                              type="dashed"
                              icon={<IconPlus />}
                              onClick={() => add()}
                              style={{ width: '100%' }}
                            >
                              添加Cron表达式
                            </Button>
                          </div>
                        )}
                      </Form.List>
                    </FormItem>
                  ) : null;
                }}
              </Form.Item>

              <FormItem label="执行命令" field="command" rules={[{ required: true, message: '请输入执行命令' }]}>
                <Input.TextArea
                  placeholder="例如: python3 scripts/test.py&#10;或: node scripts/app.js&#10;或: bash scripts/backup.sh"
                  autoSize={{ minRows: 1, maxRows: 5 }}
                  style={{ fontFamily: 'monospace' }}
                />
              </FormItem>

              <FormItem label="启用" field="enabled" triggerPropName="checked">
                <Switch />
              </FormItem>
            </TabPane>

            <TabPane key="advanced" title="高级配置">
              <FormItem
                label="工作目录"
                field="working_dir"
                extra="命令执行的工作目录。留空则自动根据脚本路径判断；相对路径以scripts目录为基准；支持绝对路径"
              >
                <Input
                  placeholder="例如: git/my-repo 或 /absolute/path"
                  style={{ fontFamily: 'monospace' }}
                />
              </FormItem>

              <FormItem
                label="执行超时"
                field="timeout"
                extra="任务执行的最长时间（秒）。超时后将强制终止任务。设为 0 表示不限制超时"
              >
                <InputNumber
                  min={0}
                  precision={0}
                  placeholder="0"
                  suffix="秒"
                  style={{ width: 200 }}
                />
              </FormItem>

              <Form.Item noStyle shouldUpdate={(prev, next) =>
                prev.type !== next.type ||
                prev.cron !== next.cron ||
                prev.startup_supplement_enabled !== next.startup_supplement_enabled
              }>
                {(values) => {
                  if (values.type !== 'cron') return null;
                  const summary = getStartupSupplementCronSummary(values.cron);
                  const showWarning = values.startup_supplement_enabled && (
                    summary.status === 'invalid' ||
                    (summary.status === 'valid' && summary.occurrenceCount > 1)
                  );
                  return (
                    <>
                      <FormItem
                        label="启动时补充执行"
                        field="startup_supplement_enabled"
                        triggerPropName="checked"
                        extra="启动并完成依赖安装后，若今天的定时点已过去且任务今天尚未执行，则补执行一次。"
                      >
                        <Switch />
                      </FormItem>
                      {showWarning ? (
                        <div style={{
                          marginTop: -8,
                          marginBottom: 16,
                          padding: '8px 12px',
                          color: '#d48806',
                          background: '#fffbe6',
                          border: '1px solid #ffe58f',
                          borderRadius: 4,
                          lineHeight: 1.6,
                        }}>
                          ⚠️ {summary.status === 'invalid'
                            ? '当前 Cron 表达式无法解析，启动时补充执行不会生效。'
                            : '当前 Cron 表达式今天包含多个执行时段，启动时补充执行仅支持每天执行一次的任务。'}
                        </div>
                      ) : null}
                    </>
                  );
                }}
              </Form.Item>

              <FormItem
                label="前置命令"
                field="pre_command"
                extra="在主命令执行前运行，可用于环境准备"
              >
                <Input.TextArea
                  placeholder="例如: cd /path/to/dir"
                  autoSize={{ minRows: 1, maxRows: 5 }}
                  style={{ fontFamily: 'monospace' }}
                />
              </FormItem>

              <FormItem
                label="后置命令"
                field="post_command"
                extra="在主命令执行后运行，可用于清理工作"
              >
                <Input.TextArea
                  placeholder="例如: rm -f /tmp/*.tmp"
                  autoSize={{ minRows: 1, maxRows: 5 }}
                  style={{ fontFamily: 'monospace' }}
                />
              </FormItem>

              <Divider />

              <FormItem
                label={
                  <Space>
                    <span>环境变量</span>
                    <Radio.Group
                      type="button"
                      size="small"
                      value={taskEnvFormat}
                      onChange={(val) => {
                        const current = form.getFieldValue('env') || '';
                        if (val === 'dotenv') {
                          form.setFieldValue('env', jsonToDotEnv(current));
                        } else {
                          form.setFieldValue('env', parseDotEnvToJson(current));
                        }
                        setTaskEnvFormat(val);
                      }}
                    >
                      <Radio value="json">JSON</Radio>
                      <Radio value="dotenv">.env</Radio>
                    </Radio.Group>
                  </Space>
                }
                field="env"
                extra={
                  taskEnvFormat === 'json'
                    ? 'JSON 格式，例如: {"API_KEY": "xxx", "DEBUG": "true"}'
                    : '.env 格式，每行一个变量，支持 # 注释行'
                }
              >
                <Input.TextArea
                  placeholder={
                    taskEnvFormat === 'json'
                      ? '{"KEY": "value"}'
                      : 'API_KEY=your_api_key\nDB_HOST=localhost\n# 注释行'
                  }
                  rows={4}
                  style={{ fontFamily: 'monospace' }}
                />
              </FormItem>
            </TabPane>

            <TabPane key="notification" title={
              <Space size={4}>
                <IconNotification />
                <span>通知配置</span>
              </Space>
            }>
              <div style={{ marginBottom: 16 }}>
                <Space align="center">
                  <span style={{ fontWeight: 500 }}>覆盖全局通知配置</span>
                  <Switch
                    checked={taskNotifEnabled}
                    onChange={(v) => setTaskNotifEnabled(v)}
                  />
                </Space>
                {!taskNotifEnabled && (
                  <p style={{ color: 'var(--color-text-3)', marginTop: 8, marginBottom: 0, fontSize: 13 }}>
                    当前使用「通知管理」中的全局配置，启用后可为本任务单独设置触发条件与生效渠道。
                  </p>
                )}
              </div>

              {taskNotifEnabled && (
                <>
                  <Divider style={{ margin: '0 0 16px' }} />

                  <div style={{ marginBottom: 16 }}>
                    <div style={{ fontWeight: 500, marginBottom: 8 }}>触发条件</div>
                    <div style={{ color: 'var(--color-text-3)', fontSize: 12, marginBottom: 10 }}>
                      勾选的事件将触发通知，覆盖全局设置。
                    </div>
                    <Space size="large">
                      <Checkbox
                        checked={taskNotifOnSuccess}
                        onChange={(v) => setTaskNotifOnSuccess(v)}
                      >
                        ✅ 执行成功时
                      </Checkbox>
                      <Checkbox
                        checked={taskNotifOnFailure}
                        onChange={(v) => setTaskNotifOnFailure(v)}
                      >
                        ❌ 执行失败时
                      </Checkbox>
                      <Checkbox
                        checked={taskNotifOnKilled}
                        onChange={(v) => setTaskNotifOnKilled(v)}
                      >
                        ⚠️ 被终止时
                      </Checkbox>
                    </Space>
                  </div>

                  <Divider style={{ margin: '0 0 16px' }} />

                  <div>
                    <div style={{ fontWeight: 500, marginBottom: 8 }}>生效渠道</div>
                    <div style={{ color: 'var(--color-text-3)', fontSize: 12, marginBottom: 10 }}>
                      从全局已配置渠道中选择本任务使用的渠道。留空则使用全局所有已启用渠道。
                    </div>
                    {globalChannels.length > 0 ? (
                      <Select
                        mode="multiple"
                        value={taskNotifChannelIds}
                        onChange={(v) => setTaskNotifChannelIds(v)}
                        placeholder="留空使用全部已启用渠道"
                        style={{ width: '100%' }}
                        allowClear
                      >
                        {globalChannels.map(ch => (
                          <Select.Option key={ch.id} value={ch.id}>
                            <Space size={6}>
                              <Tag
                                size="small"
                                color={ch.enabled ? 'arcoblue' : 'gray'}
                                style={{ margin: 0 }}
                              >
                                {ch.type}
                              </Tag>
                              <span>{ch.name || ch.type}</span>
                              {!ch.enabled && (
                                <span style={{ color: 'var(--color-text-3)', fontSize: 11 }}>(已全局禁用)</span>
                              )}
                            </Space>
                          </Select.Option>
                        ))}
                      </Select>
                    ) : (
                      <span style={{ color: 'var(--color-text-3)', fontSize: 13 }}>
                        暂未配置通知渠道，请前往「通知管理」添加渠道后再使用此功能。
                      </span>
                    )}
                  </div>
                </>
              )}
            </TabPane>
          </Tabs>
        </Form>
      </Modal>

      {/* 日志查看弹窗 */}
      <Modal
        title={
          <Space>
            <span>执行日志</span>
            {isLiveLog && <Tag color="blue">实时</Tag>}
          </Space>
        }
        visible={logVisible}
        onCancel={handleCloseLog}
        footer={null}
        style={{ width: '90%', maxWidth: 1000 }}
      >
        <Spin loading={logLoading} style={{ width: '100%' }}>
          <div
            style={{
              background: '#1e1e1e',
              color: '#d4d4d4',
              padding: '16px',
              borderRadius: '4px',
              fontFamily: 'Consolas, Monaco, "Courier New", monospace',
              fontSize: '13px',
              lineHeight: '1.6',
              maxHeight: '500px',
              overflowY: 'auto',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-all',
            }}
          >
            {logContent || '暂无日志'}
          </div>
          {currentViewTask && runningTasks.has(currentViewTask.id) && (
            <div
              style={{
                marginTop: '12px',
                padding: '8px 12px',
                background: '#f0f9ff',
                border: '1px solid #bae7ff',
                borderRadius: '4px',
                display: 'flex',
                alignItems: 'center',
                gap: '8px',
              }}
            >
              <span style={{ color: '#1890ff', fontWeight: 500 }}>
                实时耗时: {elapsedTime}ms ({(elapsedTime / 1000).toFixed(2)}s)
              </span>
              <IconPlayArrow style={{ color: '#1890ff', fontSize: '16px', animation: 'spin 1s linear infinite' }} />
            </div>
          )}
        </Spin>
      </Modal>

      <style>{`
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
        .task-row-disabled td {
          background-color: #f0f0f0 !important;
          color: rgba(0, 0, 0, 0.45) !important;
        }
      `}</style>

      <Modal
        title="分组管理"
        visible={groupManageVisible}
        onCancel={() => setGroupManageVisible(false)}
        footer={null}
        style={{ width: '90%', maxWidth: 600 }}
      >
        <div style={{ marginBottom: 16 }}>
          <Button type="primary" icon={<IconPlus />} onClick={() => {
            setEditingGroup(null);
            groupForm.resetFields();
            setGroupModalVisible(true);
          }}>
            新建分组
          </Button>
        </div>
        {isMobile ? (
          <div className="mobile-record-list">
            {groups.length > 0 ? groups.map((record: any) => (
              <MobileRecordCard
                key={record.id}
                eyebrow={record.created_at ? new Date(record.created_at).toLocaleString('zh-CN') : '任务分组'}
                title={record.name}
                fields={[{ label: '描述', value: record.description || '-' }]}
                actions={(
                  <>
                    <Button type="text" size="small" icon={<IconEdit />} onClick={() => handleEditGroup(record)}>编辑</Button>
                    <Popconfirm title="确定删除此分组吗？" onOk={() => handleDeleteGroup(record.id)}>
                      <Button type="text" size="small" status="danger" icon={<IconDelete />}>删除</Button>
                    </Popconfirm>
                  </>
                )}
              />
            )) : <div className="mobile-record-list__empty">暂无分组</div>}
          </div>
        ) : (
        <Table
          columns={[
            {
              title: '分组名称',
              dataIndex: 'name',
            },
            {
              title: '描述',
              dataIndex: 'description',
            },
            {
              title: '创建时间',
              dataIndex: 'created_at',
              render: (time: string) => new Date(time).toLocaleString('zh-CN'),
            },
            {
              title: '操作',
              width: 120,
              render: (_: any, record: any) => (
                <Space size="mini">
                  <Button
                    type="text"
                    size="mini"
                    icon={<IconEdit />}
                    onClick={() => handleEditGroup(record)}
                  />
                  <Popconfirm
                    title="确定删除此分组吗？"
                    onOk={() => handleDeleteGroup(record.id)}
                  >
                    <Button
                      type="text"
                      size="mini"
                      status="danger"
                      icon={<IconDelete />}
                    />
                  </Popconfirm>
                </Space>
              ),
            },
          ]}
          data={groups}
          pagination={false}
          rowKey="id"
        />
        )}
      </Modal>

      <Modal
        title={editingGroup ? '编辑分组' : '新建分组'}
        visible={groupModalVisible}
        onOk={handleSubmitGroup}
        onCancel={() => setGroupModalVisible(false)}
        autoFocus={false}
        style={{ width: '90%', maxWidth: 500 }}
      >
        <Form form={groupForm} layout="vertical">
          <FormItem label="分组名称" field="name" rules={[{ required: true, message: '请输入分组名称' }]}>
            <Input placeholder="请输入分组名称" />
          </FormItem>
          <FormItem label="分组描述" field="description">
            <Input.TextArea placeholder="请输入分组描述" rows={3} />
          </FormItem>
        </Form>
      </Modal>

      <Modal
        title="Webhook URL"
        visible={webhookVisible}
        onCancel={() => setWebhookVisible(false)}
        footer={
          <Space>
            <Button onClick={() => setWebhookVisible(false)}>关闭</Button>
            <Button type="primary" onClick={copyWebhookUrl}>复制URL</Button>
          </Space>
        }
        style={{ width: '90%', maxWidth: 600 }}
      >
        <Space direction="vertical" style={{ width: '100%' }} size="large">
          <div>
            <Typography.Text bold>Webhook URL:</Typography.Text>
            <Input.TextArea
              value={currentWebhookTaskId ? `${window.location.origin}/api/webhook/tasks/${currentWebhookTaskId}/trigger` : ''}
              readOnly
              autoSize={{ minRows: 2, maxRows: 4 }}
              style={{ marginTop: 8 }}
            />
          </div>
          <div>
            <Typography.Text bold>使用方法:</Typography.Text>
            <Typography.Paragraph style={{ marginTop: 8 }}>
              使用POST请求调用此URL，需要在请求头中添加：
              <pre style={{ background: 'var(--color-fill-2)', padding: '8px', borderRadius: '4px', marginTop: 8 }}>
                Authorization: Bearer {webhookToken}
              </pre>
            </Typography.Paragraph>
          </div>
          <div>
            <Typography.Text bold>示例:</Typography.Text>
            <pre style={{ background: 'var(--color-fill-2)', padding: '12px', borderRadius: '4px', marginTop: 8, overflow: 'auto' }}>
{`curl -X POST \\
  ${currentWebhookTaskId ? `${window.location.origin}/api/webhook/tasks/${currentWebhookTaskId}/trigger` : ''} \\
  -H "Authorization: Bearer ${webhookToken}"`}
            </pre>
          </div>
        </Space>
      </Modal>
    </Card>
    </>
  );
};

export default Tasks;
