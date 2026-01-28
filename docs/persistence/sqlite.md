# SQLite 数据库

WorkAny 使用 SQLite 进行本地数据持久化，通过 Tauri 的 `tauri-plugin-sql` 插件提供数据库能力。

## 数据库初始化

### 插件配置

```rust
// src-tauri/src/lib.rs:188-196
let mut builder = tauri::Builder::default()
    .plugin(
        tauri_plugin_sql::Builder::default()
            .add_migrations("sqlite:workany.db", migrations)
            .build(),
    );
```

数据库文件 `workany.db` 存储在平台特定的应用数据目录：

- **macOS**: `~/Library/Application Support/com.workany.app/`
- **Windows**: `%APPDATA%/com.workany.app/`
- **Linux**: `~/.local/share/com.workany.app/`

### 数据库迁移

```rust
// src-tauri/src/lib.rs:73-182
let migrations = vec![
    // V1: 基础表
    Migration {
        version: 1,
        description: "create_tasks_and_messages_tables",
        sql: r#"
            CREATE TABLE IF NOT EXISTS tasks (...);
            CREATE TABLE IF NOT EXISTS messages (...);
        "#,
        kind: MigrationKind::Up,
    },

    // V2: 添加 tool_result 字段
    Migration {
        version: 2,
        description: "add_tool_result_fields",
        sql: r#"
            ALTER TABLE messages ADD COLUMN tool_output TEXT;
            ALTER TABLE messages ADD COLUMN tool_use_id TEXT;
        "#,
        kind: MigrationKind::Up,
    },

    // V3: 文件表
    // V4: 设置表
    // V5: 会话表
    // V6: 附件字段
    // V7: 收藏字段
    // ...
];
```

## 数据库 Schema

### tasks 表

存储任务基本信息：

```sql
CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY NOT NULL,
    session_id TEXT,           -- 关联会话
    task_index INTEGER DEFAULT 1,  -- 会话内序号
    prompt TEXT NOT NULL,      -- 用户输入
    status TEXT NOT NULL DEFAULT 'running',  -- 状态
    cost REAL,                 -- API 费用
    duration INTEGER,          -- 执行时长 (ms)
    favorite INTEGER DEFAULT 0,  -- 是否收藏
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_tasks_session_id ON tasks(session_id);
```

### messages 表

存储任务消息历史：

```sql
CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,     -- 关联任务
    type TEXT NOT NULL,        -- 消息类型
    content TEXT,              -- 文本内容
    tool_name TEXT,            -- 工具名称
    tool_input TEXT,           -- 工具输入 (JSON)
    tool_output TEXT,          -- 工具输出
    tool_use_id TEXT,          -- 工具调用 ID
    subtype TEXT,              -- 子类型
    error_message TEXT,        -- 错误信息
    attachments TEXT,          -- 附件引用 (JSON)
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_messages_task_id ON messages(task_id);
```

### sessions 表

存储会话信息：

```sql
CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY NOT NULL,
    prompt TEXT NOT NULL,      -- 首个任务的 prompt
    task_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

### files 表

存储生成的文件：

```sql
CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    task_id TEXT NOT NULL,
    name TEXT NOT NULL,        -- 文件名
    type TEXT NOT NULL,        -- 文件类型
    path TEXT NOT NULL,        -- 文件路径
    preview TEXT,              -- 预览内容
    thumbnail TEXT,            -- 缩略图
    is_favorite INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_files_task_id ON files(task_id);
```

### settings 表

存储用户设置：

```sql
CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL,       -- JSON 值
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
```

## 前端数据库操作

### 数据库连接

```typescript
// src/shared/db/database.ts
import Database from '@tauri-apps/plugin-sql';

let db: Database | null = null;

export async function getDatabase(): Promise<Database> {
  if (!db) {
    db = await Database.load('sqlite:workany.db');
  }
  return db;
}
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

// 获取任务
export async function getTask(id: string): Promise<Task | null> {
  const db = await getDatabase();
  const result = await db.select<Task[]>(
    `SELECT * FROM tasks WHERE id = $1`,
    [id]
  );
  return result[0] || null;
}

// 更新任务
export async function updateTask(
  id: string,
  updates: Partial<Task>
): Promise<void> {
  const db = await getDatabase();
  const fields = Object.keys(updates)
    .map((key, i) => `${key} = $${i + 2}`)
    .join(', ');
  await db.execute(
    `UPDATE tasks SET ${fields}, updated_at = datetime('now') WHERE id = $1`,
    [id, ...Object.values(updates)]
  );
}

// 获取所有任务
export async function getAllTasks(): Promise<Task[]> {
  const db = await getDatabase();
  return db.select<Task[]>(
    `SELECT * FROM tasks ORDER BY created_at DESC`
  );
}
```

### 消息操作

```typescript
// src/shared/db/database.ts

// 创建消息
export async function createMessage(message: {
  task_id: string;
  type: string;
  content?: string;
  tool_name?: string;
  tool_input?: string;
  tool_output?: string;
  tool_use_id?: string;
  subtype?: string;
  error_message?: string;
  attachments?: string;
}): Promise<void> {
  const db = await getDatabase();
  await db.execute(
    `INSERT INTO messages
     (task_id, type, content, tool_name, tool_input, tool_output,
      tool_use_id, subtype, error_message, attachments)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      message.task_id,
      message.type,
      message.content,
      message.tool_name,
      message.tool_input,
      message.tool_output,
      message.tool_use_id,
      message.subtype,
      message.error_message,
      message.attachments,
    ]
  );
}

// 获取任务消息
export async function getMessagesByTaskId(taskId: string): Promise<Message[]> {
  const db = await getDatabase();
  return db.select<Message[]>(
    `SELECT * FROM messages WHERE task_id = $1 ORDER BY id ASC`,
    [taskId]
  );
}
```

### 设置操作

```typescript
// src/shared/db/settings.ts

// 获取设置
export async function getSetting(key: string): Promise<string | null> {
  const db = await getDatabase();
  const result = await db.select<{ value: string }[]>(
    `SELECT value FROM settings WHERE key = $1`,
    [key]
  );
  return result[0]?.value || null;
}

// 保存设置
export async function saveSetting(key: string, value: string): Promise<void> {
  const db = await getDatabase();
  await db.execute(
    `INSERT INTO settings (key, value)
     VALUES ($1, $2)
     ON CONFLICT(key) DO UPDATE SET
       value = $2,
       updated_at = datetime('now')`,
    [key, value]
  );
}

// 获取所有设置
export async function getAllSettings(): Promise<Settings> {
  const db = await getDatabase();
  const rows = await db.select<{ key: string; value: string }[]>(
    `SELECT key, value FROM settings`
  );

  const settings: Record<string, unknown> = {};
  for (const row of rows) {
    try {
      settings[row.key] = JSON.parse(row.value);
    } catch {
      settings[row.key] = row.value;
    }
  }

  return { ...DEFAULT_SETTINGS, ...settings } as Settings;
}
```

## 数据关系

```mermaid
erDiagram
    sessions ||--o{ tasks : contains
    tasks ||--o{ messages : has
    tasks ||--o{ files : generates

    sessions {
        TEXT id PK
        TEXT prompt
        INTEGER task_count
    }

    tasks {
        TEXT id PK
        TEXT session_id FK
        TEXT prompt
        TEXT status
        REAL cost
        INTEGER duration
    }

    messages {
        INTEGER id PK
        TEXT task_id FK
        TEXT type
        TEXT content
        TEXT tool_name
    }

    files {
        INTEGER id PK
        TEXT task_id FK
        TEXT name
        TEXT path
        TEXT type
    }

    settings {
        TEXT key PK
        TEXT value
    }
```

## 下一步

- [会话与任务](/persistence/sessions-tasks) - 数据模型详解
