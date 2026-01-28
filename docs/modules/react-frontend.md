# React 前端

React 层负责用户界面渲染、状态管理和与 API 的通信。

## 目录结构

```
src/
├── app/                      # 应用入口
│   ├── App.tsx              # 根组件
│   ├── router.tsx           # 路由配置
│   └── pages/               # 页面组件
│       ├── Home.tsx         # 首页
│       ├── TaskDetail.tsx   # 任务详情
│       ├── Library.tsx      # 文件库
│       └── Setup.tsx        # 设置页
│
├── components/               # UI 组件
│   ├── home/                # 首页组件
│   │   ├── AgentMessages.tsx    # 消息列表
│   │   └── TaskInput.tsx        # 任务输入框
│   ├── task/                # 任务相关组件
│   │   ├── PlanApproval.tsx     # 计划审批
│   │   ├── ToolExecution.tsx    # 工具执行展示
│   │   ├── QuestionInput.tsx    # 问题输入
│   │   └── TaskSidebar.tsx      # 任务侧边栏
│   ├── artifacts/           # 预览组件
│   │   ├── CodePreview.tsx
│   │   ├── ImagePreview.tsx
│   │   ├── PdfPreview.tsx
│   │   └── ...
│   ├── settings/            # 设置组件
│   └── ui/                  # 基础 UI 组件 (shadcn)
│
└── shared/                   # 共享逻辑
    ├── hooks/               # 自定义 Hooks
    │   ├── useAgent.ts      # Agent 交互
    │   ├── useProviders.ts  # Provider 管理
    │   └── useVitePreview.ts
    ├── db/                  # 数据库操作
    │   ├── database.ts      # DB 连接
    │   ├── settings.ts      # 设置管理
    │   └── types.ts         # 类型定义
    ├── lib/                 # 工具函数
    │   ├── api/            # API 客户端
    │   ├── attachments.ts  # 附件处理
    │   ├── session.ts      # 会话管理
    │   └── utils.ts
    └── providers/          # Context Providers
        ├── LanguageProvider.tsx
        └── ThemeProvider.tsx
```

## 核心 Hook: useAgent

`useAgent` 是前端最重要的 Hook，管理所有 Agent 交互逻辑。

### 状态定义

```typescript
// src/shared/hooks/useAgent.ts:759-795
export function useAgent(): UseAgentReturn {
  // 消息和执行状态
  const [messages, setMessages] = useState<AgentMessage[]>([]);
  const [isRunning, setIsRunning] = useState(false);

  // 任务和会话
  const [taskId, setTaskId] = useState<string | null>(null);
  const [initialPrompt, setInitialPrompt] = useState<string>('');
  const [sessionFolder, setSessionFolder] = useState<string | null>(null);

  // 两阶段执行状态
  const [phase, setPhase] = useState<AgentPhase>('idle');
  const [plan, setPlan] = useState<TaskPlan | null>(null);

  // 交互状态
  const [pendingPermission, setPendingPermission] = useState<PermissionRequest | null>(null);
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);

  // Refs (避免闭包陷阱)
  const sessionIdRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const activeTaskIdRef = useRef<string | null>(null);
  // ...
}
```

### 返回值接口

```typescript
// src/shared/hooks/useAgent.ts:361-403
export interface UseAgentReturn {
  // 状态
  messages: AgentMessage[];
  isRunning: boolean;
  taskId: string | null;
  sessionId: string | null;
  phase: AgentPhase;
  plan: TaskPlan | null;
  sessionFolder: string | null;
  taskFolder: string | null;
  filesVersion: number;
  pendingPermission: PermissionRequest | null;
  pendingQuestion: PendingQuestion | null;

  // 动作
  runAgent: (prompt: string, ...) => Promise<string>;
  approvePlan: () => Promise<void>;
  rejectPlan: () => void;
  continueConversation: (reply: string, ...) => Promise<void>;
  stopAgent: () => Promise<void>;
  clearMessages: () => void;
  loadTask: (taskId: string) => Promise<Task | null>;
  loadMessages: (taskId: string) => Promise<void>;
  respondToPermission: (...) => Promise<void>;
  respondToQuestion: (...) => Promise<void>;
  setSessionInfo: (...) => void;

  // 后台任务
  backgroundTasks: BackgroundTask[];
  runningBackgroundTaskCount: number;
}
```

### 核心方法: runAgent

启动任务，进入规划阶段：

```typescript
// src/shared/hooks/useAgent.ts:1382-1706 (简化)
const runAgent = useCallback(async (
  prompt: string,
  existingTaskId?: string,
  sessionInfo?: SessionInfo,
  attachments?: MessageAttachment[]
): Promise<string> => {
  // 1. 如果有正在运行的任务，移到后台
  if (isRunning && abortControllerRef.current && taskId) {
    addBackgroundTask({
      taskId,
      sessionId: sessionIdRef.current || '',
      abortController: abortControllerRef.current,
      isRunning: true,
      prompt: initialPrompt,
    });
  }

  // 2. 初始化新任务
  setIsRunning(true);
  setPhase('planning');
  setPlan(null);

  // 3. 创建/复用任务 ID
  const currentTaskId = existingTaskId || Date.now().toString();
  setTaskId(currentTaskId);
  activeTaskIdRef.current = currentTaskId;

  // 4. 保存到数据库
  await createTask({ id: currentTaskId, prompt, ... });

  // 5. 准备请求配置
  const modelConfig = getModelConfig();  // 从设置读取
  const sandboxConfig = getSandboxConfig();

  // 6. 如果有图片，使用直接执行模式
  if (hasImages) {
    setPhase('executing');
    const response = await fetch('/agent', { ... });
    await processStream(response, currentTaskId, abortController);
    return currentTaskId;
  }

  // 7. 否则进入规划阶段
  const response = await fetch('/agent/plan', {
    method: 'POST',
    body: JSON.stringify({ prompt, modelConfig }),
  });

  // 8. 处理 SSE 流
  const reader = response.body?.getReader();
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    // 解析消息
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        const data = JSON.parse(line.slice(6));

        if (data.type === 'plan' && data.plan) {
          // 收到计划，等待用户批准
          setPlan(data.plan);
          setPhase('awaiting_approval');
        } else if (data.type === 'direct_answer') {
          // 简单问题，直接返回答案
          setMessages(prev => [...prev, { type: 'text', content: data.content }]);
          setPhase('idle');
        }
      }
    }
  }

  return currentTaskId;
}, [...]);
```

### 核心方法: approvePlan

批准计划，进入执行阶段：

```typescript
// src/shared/hooks/useAgent.ts:1709-1882 (简化)
const approvePlan = useCallback(async (): Promise<void> => {
  if (!plan || !taskId || phase !== 'awaiting_approval') return;

  // 1. 切换到执行阶段
  setIsRunning(true);
  setPhase('executing');

  // 2. 初始化计划步骤状态
  const updatedPlan = {
    ...plan,
    steps: plan.steps.map(s => ({ ...s, status: 'pending' })),
  };
  setPlan(updatedPlan);

  // 3. 保存计划到数据库
  await createMessage({
    task_id: taskId,
    type: 'plan',
    content: JSON.stringify(plan),
  });

  // 4. 发起执行请求
  const response = await fetch('/agent/execute', {
    method: 'POST',
    body: JSON.stringify({
      planId: plan.id,
      prompt: initialPrompt,
      workDir: sessionFolder,
      taskId,
      modelConfig: getModelConfig(),
      sandboxConfig: getSandboxConfig(),
    }),
  });

  // 5. 处理执行流
  await processStream(response, taskId, abortController);

  // 6. 完成后更新状态
  setIsRunning(false);
  setPhase('idle');
}, [plan, taskId, phase, ...]);
```

## 消息类型

```typescript
// src/shared/hooks/useAgent.ts:295-327
export interface AgentMessage {
  type:
    | 'text'          // 文本消息
    | 'tool_use'      // 工具调用
    | 'tool_result'   // 工具结果
    | 'result'        // 执行结果
    | 'error'         // 错误
    | 'session'       // 会话信息
    | 'done'          // 完成
    | 'user'          // 用户消息
    | 'plan'          // 执行计划
    | 'direct_answer';// 直接回答

  content?: string;
  name?: string;       // tool name
  id?: string;         // tool_use id
  input?: unknown;     // tool input
  output?: string;     // tool_result output
  toolUseId?: string;
  plan?: TaskPlan;
  cost?: number;
  duration?: number;
  sessionId?: string;
  attachments?: MessageAttachment[];
}
```

## 后台任务支持

用户切换任务时，正在运行的任务会移到后台继续执行：

```typescript
// src/shared/hooks/useAgent.ts:807-837
const loadTask = useCallback(async (id: string): Promise<Task | null> => {
  // 如果有正在运行的任务，移到后台
  if (abortControllerRef.current && currentTaskId && currentIsRunning) {
    console.log('[useAgent] Moving task to background:', currentTaskId);
    addBackgroundTask({
      taskId: currentTaskId,
      sessionId: sessionIdRef.current || '',
      abortController: abortControllerRef.current,
      isRunning: true,
      prompt: currentPrompt,
    });

    // 清理引用但不 abort - 任务继续在后台运行
    abortControllerRef.current = null;
    sessionIdRef.current = null;
  }

  // 加载新任务...
}, []);
```

恢复后台任务：

```typescript
// src/shared/hooks/useAgent.ts:883-1030
const loadMessages = useCallback(async (id: string): Promise<void> => {
  const backgroundTask = getBackgroundTask(id);

  if (backgroundTask && backgroundTask.isRunning) {
    // 恢复后台任务
    abortControllerRef.current = backgroundTask.abortController;
    sessionIdRef.current = backgroundTask.sessionId;

    if (!abortControllerRef.current.signal.aborted) {
      setIsRunning(true);
      setPhase('executing');
      removeBackgroundTask(id);

      // 启动轮询刷新消息
      refreshIntervalRef.current = setInterval(async () => {
        const dbMessages = await getMessagesByTaskId(id);
        setMessages(agentMessages);
      }, 1000);
    }
  }
}, []);
```

## 组件层级

```
App
├── Router
│   ├── Home
│   │   ├── TaskInput (输入框 + 附件)
│   │   └── AgentMessages (消息列表)
│   │       ├── UserMessage
│   │       ├── TextMessage
│   │       ├── ToolUseMessage
│   │       │   └── ToolExecution (工具执行详情)
│   │       ├── PlanMessage
│   │       │   └── PlanApproval (计划审批 UI)
│   │       └── ErrorMessage
│   │
│   ├── TaskDetail
│   │   ├── TaskSidebar (任务列表)
│   │   ├── AgentMessages
│   │   └── WorkingFiles (文件列表)
│   │       └── ArtifactPreview (文件预览)
│   │
│   └── Settings
│       ├── ProviderSettings (API 配置)
│       ├── SandboxSettings (沙箱配置)
│       └── GeneralSettings (通用设置)
```

## 下一步

- [Hono API 服务](/modules/hono-api) - API 层实现
- [Agent 抽象层](/agent/abstraction) - Agent 系统设计
