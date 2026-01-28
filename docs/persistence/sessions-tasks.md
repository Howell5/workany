# 会话与任务

WorkAny 使用会话 (Session) 和任务 (Task) 两级结构来组织用户的工作。

## 数据模型

```
┌─────────────────────────────────────────────────────────────────┐
│                      Session (会话)                              │
│  id: "sess_abc123"                                              │
│  prompt: "帮我写一个爬虫项目"                                     │
│  task_count: 3                                                  │
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │ Task 1                                                   │   │
│  │ id: "1705123456789"                                      │   │
│  │ prompt: "帮我写一个爬虫项目"                              │   │
│  │ status: "completed"                                      │   │
│  │                                                          │   │
│  │ Messages:                                                │   │
│  │   [user] 帮我写一个爬虫项目                               │   │
│  │   [plan] {...}                                           │   │
│  │   [text] 好的，我来帮你创建...                            │   │
│  │   [tool_use] Write: crawler.py                           │   │
│  │   [tool_result] 文件创建成功                              │   │
│  │   ...                                                    │   │
│  └─────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │ Task 2                                                   │   │
│  │ id: "1705123556789"                                      │   │
│  │ prompt: "添加代理支持"                                    │   │
│  │ status: "completed"                                      │   │
│  │ ...                                                      │   │
│  └─────────────────────────────────────────────────────────┘   │
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │ Task 3                                                   │   │
│  │ id: "1705123656789"                                      │   │
│  │ prompt: "修复 bug"                                       │   │
│  │ status: "running"                                        │   │
│  │ ...                                                      │   │
│  └─────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

## 会话 (Session)

### 概念

一个会话代表用户的一个工作上下文，通常围绕一个主题或项目。会话内可以有多个相关的任务。

### 数据结构

```typescript
interface Session {
  id: string;           // 唯一标识
  prompt: string;       // 首个任务的 prompt (作为会话标题)
  task_count: number;   // 任务数量
  created_at: string;
  updated_at: string;
}
```

### 会话文件夹

每个会话对应一个文件夹，用于存储工作文件：

```
~/.workany/sessions/
├── sess_abc123/           # 会话文件夹
│   ├── crawler.py         # Agent 创建的文件
│   ├── config.json
│   ├── output/
│   │   └── data.csv
│   └── attachments/       # 用户上传的附件
│       └── img_001.png
│
├── sess_def456/
│   └── ...
```

### 会话管理

```typescript
// 创建会话
export function generateSessionId(): string {
  return `sess_${nanoid(12)}`;
}

// 创建会话文件夹
export async function createSessionFolder(sessionId: string): Promise<string> {
  const appDir = await getAppDataDir();
  const sessionFolder = `${appDir}/sessions/${sessionId}`;
  await fs.mkdir(sessionFolder, { recursive: true });
  return sessionFolder;
}
```

## 任务 (Task)

### 概念

一个任务代表用户的一次请求和 Agent 的响应。每个任务有独立的消息历史、生成文件和执行状态。

### 数据结构

```typescript
interface Task {
  id: string;              // 唯一标识 (通常是时间戳)
  session_id?: string;     // 所属会话
  task_index?: number;     // 会话内序号
  prompt: string;          // 用户输入
  status: TaskStatus;      // 执行状态
  cost?: number;           // API 费用
  duration?: number;       // 执行时长 (ms)
  favorite?: boolean;      // 是否收藏
  created_at: string;
  updated_at: string;
}

type TaskStatus = 'running' | 'completed' | 'error' | 'stopped';
```

### 任务状态流转

```
┌─────────────────────────────────────────────────────────────────┐
│                      Task Status 流转                            │
│                                                                  │
│  创建任务                                                        │
│      │                                                           │
│      ▼                                                           │
│  ┌─────────┐                                                    │
│  │ running │◄─────────────────────────────────────┐             │
│  └─────────┘                                      │             │
│      │                                            │             │
│      ├──────────────┬─────────────┬──────────────┤             │
│      │              │             │              │             │
│      ▼              ▼             ▼              │             │
│  ┌─────────┐  ┌─────────┐  ┌─────────┐         │             │
│  │completed│  │  error  │  │ stopped │         │             │
│  └─────────┘  └─────────┘  └─────────┘         │             │
│      │              │             │              │             │
│      └──────────────┴─────────────┴──────────────┘             │
│                          │                                      │
│                    继续对话                                      │
└─────────────────────────────────────────────────────────────────┘
```

### 任务操作

```typescript
// src/shared/db/database.ts

// 创建任务
export async function createTask(task: {
  id: string;
  session_id?: string;
  task_index?: number;
  prompt: string;
}): Promise<void> {
  const db = await getDatabase();
  await db.execute(
    `INSERT INTO tasks (id, session_id, task_index, prompt, status)
     VALUES ($1, $2, $3, $4, 'running')`,
    [task.id, task.session_id, task.task_index, task.prompt]
  );
}

// 从消息更新任务状态
export async function updateTaskFromMessage(
  taskId: string,
  messageType: string,
  subtype?: string,
  cost?: number,
  duration?: number
): Promise<void> {
  const db = await getDatabase();

  // 如果是 result 消息，更新费用和时长
  if (messageType === 'result' && (cost !== undefined || duration !== undefined)) {
    const updates: string[] = [];
    const values: (string | number)[] = [taskId];

    if (cost !== undefined) {
      updates.push(`cost = $${values.length + 1}`);
      values.push(cost);
    }
    if (duration !== undefined) {
      updates.push(`duration = $${values.length + 1}`);
      values.push(duration);
    }

    // 根据 subtype 更新状态
    if (subtype === 'success') {
      updates.push(`status = 'completed'`);
    } else if (subtype === 'error') {
      updates.push(`status = 'error'`);
    }

    if (updates.length > 0) {
      await db.execute(
        `UPDATE tasks SET ${updates.join(', ')}, updated_at = datetime('now')
         WHERE id = $1`,
        values
      );
    }
  }
}
```

## 消息 (Message)

### 数据结构

```typescript
interface Message {
  id: number;              // 自增 ID
  task_id: string;         // 所属任务
  type: MessageType;       // 消息类型
  content?: string;        // 文本内容
  tool_name?: string;      // 工具名称
  tool_input?: string;     // 工具输入 (JSON)
  tool_output?: string;    // 工具输出
  tool_use_id?: string;    // 工具调用 ID
  subtype?: string;        // 子类型
  error_message?: string;  // 错误信息
  attachments?: string;    // 附件引用 (JSON)
  created_at: string;
}

type MessageType =
  | 'user'        // 用户消息
  | 'text'        // AI 文本
  | 'tool_use'    // 工具调用
  | 'tool_result' // 工具结果
  | 'plan'        // 执行计划
  | 'result'      // 执行结果
  | 'error';      // 错误
```

### 消息与 UI 映射

| 消息类型 | UI 展示 |
|----------|---------|
| `user` | 用户消息气泡 |
| `text` | AI 回复文本 |
| `tool_use` | 工具调用卡片 (折叠) |
| `tool_result` | 工具结果 (嵌套在 tool_use 下) |
| `plan` | 计划审批卡片 |
| `result` | 费用/时长信息 |
| `error` | 错误提示 |

## 文件 (File)

### 数据结构

```typescript
interface File {
  id: number;
  task_id: string;         // 所属任务
  name: string;            // 文件名
  type: FileType;          // 文件类型
  path: string;            // 文件路径
  preview?: string;        // 预览内容
  thumbnail?: string;      // 缩略图
  is_favorite: boolean;    // 是否收藏
  created_at: string;
}

type FileType =
  | 'code'          // 代码文件
  | 'document'      // 文档
  | 'image'         // 图片
  | 'presentation'  // 演示文稿
  | 'spreadsheet'   // 电子表格
  | 'text'          // 文本
  | 'website';      // 网页
```

### 文件检测

Agent 执行过程中，系统自动检测生成的文件：

```typescript
// src/shared/hooks/useAgent.ts:539-700
async function extractAndSaveFiles(
  taskId: string,
  toolName: string,
  toolInput: Record<string, unknown> | undefined,
  toolOutput: string | undefined
): Promise<void> {
  // Write 工具 - 创建新文件
  if (toolName === 'Write' && toolInput?.file_path) {
    const filePath = String(toolInput.file_path);
    await createFile({
      task_id: taskId,
      name: filePath.split('/').pop() || filePath,
      type: getFileTypeFromPath(filePath),
      path: filePath,
      preview: String(toolInput.content).slice(0, 500),
    });
  }

  // Edit 工具 - 修改文件
  if (toolName === 'Edit' && toolInput?.file_path) {
    // ...
  }

  // Bash 工具 - 检测输出中的文件路径
  if (toolName === 'Bash' && toolOutput) {
    const filePatterns = [
      /saved?\s+(?:to\s+)?["']?([^\s"']+\.(?:pptx|xlsx|pdf))["']?/i,
      // ...
    ];
    // 匹配并保存
  }
}
```

## 查询示例

```typescript
// 获取会话列表 (按更新时间倒序)
async function getSessions(): Promise<Session[]> {
  const db = await getDatabase();
  return db.select(`
    SELECT * FROM sessions
    ORDER BY updated_at DESC
    LIMIT 50
  `);
}

// 获取会话的任务列表
async function getTasksBySession(sessionId: string): Promise<Task[]> {
  const db = await getDatabase();
  return db.select(`
    SELECT * FROM tasks
    WHERE session_id = $1
    ORDER BY task_index ASC
  `, [sessionId]);
}

// 获取任务的所有文件
async function getFilesByTask(taskId: string): Promise<File[]> {
  const db = await getDatabase();
  return db.select(`
    SELECT * FROM files
    WHERE task_id = $1
    ORDER BY created_at ASC
  `, [taskId]);
}

// 搜索任务
async function searchTasks(query: string): Promise<Task[]> {
  const db = await getDatabase();
  return db.select(`
    SELECT * FROM tasks
    WHERE prompt LIKE $1
    ORDER BY created_at DESC
    LIMIT 20
  `, [`%${query}%`]);
}
```

## 总结

WorkAny 的数据模型设计：

1. **会话**：组织相关任务，提供工作上下文
2. **任务**：记录单次请求和响应
3. **消息**：保存完整的交互历史
4. **文件**：跟踪生成的产物

这种设计支持：

- 历史回溯：查看任何任务的完整对话
- 断点续做：从任何任务继续对话
- 文件管理：浏览所有生成的文件
- 搜索查找：按内容搜索历史任务
