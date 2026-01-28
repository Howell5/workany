# 状态管理

WorkAny 前端使用 React 的内置状态管理（useState + useCallback），结合 Tauri 的 SQLite 进行持久化。

## 状态层级

```
┌─────────────────────────────────────────────────────────────────┐
│                      状态管理架构                                │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    useAgent() Hook                        │  │
│  │  • 核心状态：messages, isRunning, phase, plan             │  │
│  │  • 会话状态：taskId, sessionId, sessionFolder            │  │
│  │  • 交互状态：pendingPermission, pendingQuestion          │  │
│  │  • 后台任务：backgroundTasks                              │  │
│  └──────────────────────────────────────────────────────────┘  │
│                              │                                   │
│                              ▼                                   │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    SQLite (Tauri)                         │  │
│  │  • tasks - 任务记录                                       │  │
│  │  • messages - 消息历史                                    │  │
│  │  • files - 生成文件                                       │  │
│  │  • settings - 用户设置                                    │  │
│  └──────────────────────────────────────────────────────────┘  │
│                              │                                   │
│                              ▼                                   │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    Background Tasks                       │  │
│  │  • 内存中的 Map 存储                                      │  │
│  │  • 支持任务切换时保持运行                                  │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## useAgent 状态

### 核心状态

```typescript
// src/shared/hooks/useAgent.ts:760-777
const [messages, setMessages] = useState<AgentMessage[]>([]);
const [isRunning, setIsRunning] = useState(false);
const [taskId, setTaskId] = useState<string | null>(null);
const [initialPrompt, setInitialPrompt] = useState<string>('');

// 两阶段执行状态
const [phase, setPhase] = useState<AgentPhase>('idle');
const [plan, setPlan] = useState<TaskPlan | null>(null);

// 交互状态
const [pendingPermission, setPendingPermission] = useState<PermissionRequest | null>(null);
const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);

// 会话状态
const [currentSessionId, setCurrentSessionId] = useState<string | null>(null);
const [currentTaskIndex, setCurrentTaskIndex] = useState<number>(1);
const [sessionFolder, setSessionFolder] = useState<string | null>(null);
const [filesVersion, setFilesVersion] = useState<number>(0);
```

### 状态类型

```typescript
// 执行阶段
type AgentPhase = 'idle' | 'planning' | 'awaiting_approval' | 'executing';

// 任务计划
interface TaskPlan {
  id: string;
  goal: string;
  steps: PlanStep[];
  notes?: string;
  createdAt?: Date;
}

// 计划步骤
interface PlanStep {
  id: string;
  description: string;
  status: 'pending' | 'in_progress' | 'completed' | 'failed';
}
```

### Refs (避免闭包陷阱)

```typescript
// src/shared/hooks/useAgent.ts:776-784
const sessionIdRef = useRef<string | null>(null);
const abortControllerRef = useRef<AbortController | null>(null);
const activeTaskIdRef = useRef<string | null>(null);
const refreshIntervalRef = useRef<NodeJS.Timeout | null>(null);
const taskIdRef = useRef<string | null>(null);
const isRunningRef = useRef<boolean>(false);
const initialPromptRef = useRef<string>('');

// 保持 refs 与 state 同步
useEffect(() => { taskIdRef.current = taskId; }, [taskId]);
useEffect(() => { isRunningRef.current = isRunning; }, [isRunning]);
useEffect(() => { initialPromptRef.current = initialPrompt; }, [initialPrompt]);
```

为什么需要 refs？

在 `loadTask` 等回调中，我们需要访问**最新的**状态值，但回调可能被闭包捕获了**旧的**状态。使用 refs 可以始终获取最新值。

## 后台任务管理

### 后台任务存储

```typescript
// src/shared/lib/background-tasks.ts
interface BackgroundTask {
  taskId: string;
  sessionId: string;
  abortController: AbortController;
  isRunning: boolean;
  prompt: string;
  startedAt: Date;
}

// 内存存储
const backgroundTasks = new Map<string, BackgroundTask>();
const listeners = new Set<(tasks: BackgroundTask[]) => void>();

export function addBackgroundTask(task: Omit<BackgroundTask, 'startedAt'>): void {
  backgroundTasks.set(task.taskId, { ...task, startedAt: new Date() });
  notifyListeners();
}

export function getBackgroundTask(taskId: string): BackgroundTask | undefined {
  return backgroundTasks.get(taskId);
}

export function removeBackgroundTask(taskId: string): void {
  backgroundTasks.delete(taskId);
  notifyListeners();
}

export function subscribeToBackgroundTasks(
  listener: (tasks: BackgroundTask[]) => void
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
```

### 任务切换时移动到后台

```typescript
// src/shared/hooks/useAgent.ts:807-837
const loadTask = useCallback(async (id: string): Promise<Task | null> => {
  // 使用 refs 获取最新值
  const currentTaskId = taskIdRef.current;
  const currentIsRunning = isRunningRef.current;
  const currentPrompt = initialPromptRef.current;

  // 如果有正在运行的任务，移到后台
  if (abortControllerRef.current && currentTaskId && currentIsRunning && currentTaskId !== id) {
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

    // 清理 UI 状态
    setMessages([]);
    setPendingPermission(null);
    setPendingQuestion(null);
    setPlan(null);
  }

  // 加载新任务...
}, []);
```

### 恢复后台任务

```typescript
// src/shared/hooks/useAgent.ts:883-1030
const loadMessages = useCallback(async (id: string): Promise<void> => {
  const backgroundTask = getBackgroundTask(id);
  const isRestoringFromBackground = backgroundTask && backgroundTask.isRunning;

  if (isRestoringFromBackground) {
    console.log('[useAgent] Restoring task from background:', id);

    // 恢复控制器
    abortControllerRef.current = backgroundTask.abortController;
    sessionIdRef.current = backgroundTask.sessionId;

    // 检查是否仍在运行
    if (!abortControllerRef.current.signal.aborted) {
      setIsRunning(true);
      setPhase('executing');
      removeBackgroundTask(id);

      // 启动轮询刷新消息
      refreshIntervalRef.current = setInterval(async () => {
        const dbMessages = await getMessagesByTaskId(id);
        setMessages(convertToAgentMessages(dbMessages));

        // 检查任务状态
        const task = await getTask(id);
        if (['completed', 'error', 'stopped'].includes(task.status)) {
          clearInterval(refreshIntervalRef.current);
          setIsRunning(false);
          setPhase('idle');
        }
      }, 1000);
    } else {
      // 任务已完成
      setIsRunning(false);
      setPhase('idle');
      removeBackgroundTask(id);
    }
  }

  // 从数据库加载消息...
}, []);
```

## 设置管理

### 设置存储

```typescript
// src/shared/db/settings.ts
interface Settings {
  // 通用设置
  language: 'zh-CN' | 'en';
  theme: 'light' | 'dark' | 'system';

  // Provider 设置
  defaultProvider: string;
  defaultModel: string;
  providers: ProviderConfig[];

  // Sandbox 设置
  sandboxEnabled: boolean;
  defaultSandboxProvider: string;

  // 其他
  workDir: string;
  skillsPath: string;
}

// 内存缓存
let settingsCache: Settings | null = null;

export function getSettings(): Settings {
  if (!settingsCache) {
    settingsCache = loadSettingsFromDB();
  }
  return settingsCache;
}

export async function saveSettings(settings: Partial<Settings>): Promise<void> {
  await updateSettingsInDB(settings);
  settingsCache = { ...settingsCache, ...settings };
}
```

### 设置同步

```typescript
// 前端保存设置时同步到后端
import { syncSettings } from '@/shared/lib/api/providers';

async function onSettingsChange(newSettings: Partial<Settings>) {
  await saveSettings(newSettings);

  // 同步到 API 服务
  await syncSettings({
    sandboxProvider: newSettings.defaultSandboxProvider,
    agentProvider: newSettings.defaultProvider,
  });
}
```

## 状态流转图

```
┌───────────────────────────────────────────────────────────────┐
│                       Phase 状态流转                           │
│                                                               │
│  ┌──────┐  runAgent()  ┌──────────┐  直接回答  ┌──────┐      │
│  │ idle │─────────────►│ planning │──────────►│ idle │      │
│  └──────┘              └──────────┘           └──────┘      │
│     ▲                       │                                │
│     │                       │ 收到计划                        │
│     │                       ▼                                │
│     │               ┌────────────────┐                       │
│     │               │ awaiting_      │                       │
│     │               │ approval       │                       │
│     │               └────────────────┘                       │
│     │                    │      │                            │
│     │          批准计划  │      │ 拒绝计划                    │
│     │                    │      │                            │
│     │                    ▼      │                            │
│     │              ┌───────────┐│                            │
│     │              │ executing ││                            │
│     │              └───────────┘│                            │
│     │                    │      │                            │
│     │            done    │      │                            │
│     └────────────────────┴──────┘                            │
└───────────────────────────────────────────────────────────────┘
```

## 下一步

- [SQLite 数据库](/persistence/sqlite) - 数据持久化
- [会话与任务](/persistence/sessions-tasks) - 数据模型详解
