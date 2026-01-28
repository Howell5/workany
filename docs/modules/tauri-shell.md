# Tauri 桌面壳

Tauri 层是 WorkAny 的桌面容器，负责应用生命周期管理、系统能力提供和数据持久化。

## 核心职责

```
┌─────────────────────────────────────────────────────────────┐
│                    Tauri Desktop Shell                       │
│                                                              │
│  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────┐ │
│  │   生命周期管理   │  │   系统能力      │  │   数据持久化 │ │
│  │                 │  │                 │  │             │ │
│  │ • 应用启动      │  │ • 文件系统      │  │ • SQLite    │ │
│  │ • Sidecar 管理  │  │ • Shell 执行    │  │ • 数据迁移  │ │
│  │ • 退出清理      │  │ • 打开文件/URL  │  │ • 设置存储  │ │
│  └─────────────────┘  └─────────────────┘  └─────────────┘ │
└─────────────────────────────────────────────────────────────┘
```

## 应用启动流程

### 1. 插件初始化

应用启动时，首先初始化 Tauri 插件：

```rust
// src-tauri/src/lib.rs:188-196
let mut builder = tauri::Builder::default()
    .plugin(tauri_plugin_opener::init())  // 打开文件/URL
    .plugin(tauri_plugin_fs::init())      // 文件系统访问
    .plugin(tauri_plugin_shell::init())   // Shell 执行
    .plugin(
        tauri_plugin_sql::Builder::default()
            .add_migrations("sqlite:workany.db", migrations)
            .build(),
    );
```

### 2. 数据库迁移

SQLite 数据库在启动时自动迁移：

```rust
// src-tauri/src/lib.rs:73-182
let migrations = vec![
    Migration {
        version: 1,
        description: "create_tasks_and_messages_tables",
        sql: r#"
            CREATE TABLE IF NOT EXISTS tasks (
                id TEXT PRIMARY KEY NOT NULL,
                prompt TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'running',
                cost REAL,
                duration INTEGER,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                task_id TEXT NOT NULL,
                type TEXT NOT NULL,
                content TEXT,
                tool_name TEXT,
                tool_input TEXT,
                subtype TEXT,
                error_message TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                FOREIGN KEY (task_id) REFERENCES tasks(id) ON DELETE CASCADE
            );
        "#,
        kind: MigrationKind::Up,
    },
    // ... 更多迁移 (版本 2-7)
];
```

### 3. API Sidecar 启动 (生产模式)

在生产模式下，Tauri 会自动启动 API Sidecar：

```rust
// src-tauri/src/lib.rs:209-251
#[cfg(not(debug_assertions))]
{
    const API_PORT: u16 = 2620;

    // 先清理可能存在的旧进程
    kill_existing_api_process(API_PORT);

    // 启动 Sidecar
    let sidecar_command = app.shell().sidecar("workany-api")
        .unwrap()
        .env("PORT", API_PORT.to_string())
        .env("NODE_ENV", "production");

    let (mut rx, child) = sidecar_command.spawn()
        .expect("Failed to spawn API sidecar");

    // 保存子进程句柄用于退出清理
    if let Some(state) = app.try_state::<ApiSidecar>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = Some(child);
        }
    }

    // 异步监听 Sidecar 输出
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(line) => {
                    println!("[API] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Stderr(line) => {
                    eprintln!("[API Error] {}", String::from_utf8_lossy(&line));
                }
                CommandEvent::Terminated(status) => {
                    println!("[API] Process terminated: {:?}", status);
                    break;
                }
                _ => {}
            }
        }
    });
}
```

## 数据库 Schema

WorkAny 使用 SQLite 存储所有本地数据：

```mermaid
erDiagram
    sessions ||--o{ tasks : contains
    tasks ||--o{ messages : contains
    tasks ||--o{ files : generates

    sessions {
        TEXT id PK
        TEXT prompt
        INTEGER task_count
        TEXT created_at
        TEXT updated_at
    }

    tasks {
        TEXT id PK
        TEXT session_id FK
        INTEGER task_index
        TEXT prompt
        TEXT status
        REAL cost
        INTEGER duration
        INTEGER favorite
        TEXT created_at
        TEXT updated_at
    }

    messages {
        INTEGER id PK
        TEXT task_id FK
        TEXT type
        TEXT content
        TEXT tool_name
        TEXT tool_input
        TEXT tool_output
        TEXT tool_use_id
        TEXT subtype
        TEXT error_message
        TEXT attachments
        TEXT created_at
    }

    files {
        INTEGER id PK
        TEXT task_id FK
        TEXT name
        TEXT type
        TEXT path
        TEXT preview
        TEXT thumbnail
        INTEGER is_favorite
        TEXT created_at
    }

    settings {
        TEXT key PK
        TEXT value
        TEXT updated_at
    }
```

### 表结构说明

| 表名 | 用途 | 关键字段 |
|------|------|---------|
| `sessions` | 会话管理 | 一个会话可包含多个任务 |
| `tasks` | 任务记录 | prompt, status, cost, duration |
| `messages` | 消息历史 | type, tool_name, tool_input/output |
| `files` | 生成文件 | name, type, path, preview |
| `settings` | 应用设置 | key-value 存储 |

## 应用退出清理

退出时清理 Sidecar 进程：

```rust
// src-tauri/src/lib.rs:265-286
.run(|app_handle, event| {
    if let tauri::RunEvent::Exit = event {
        #[cfg(not(debug_assertions))]
        {
            println!("[App] Cleaning up API sidecar...");

            // 通过保存的句柄 kill 进程
            if let Some(state) = app_handle.try_state::<ApiSidecar>() {
                if let Ok(mut guard) = state.0.lock() {
                    if let Some(child) = guard.take() {
                        println!("[App] Killing API sidecar process...");
                        let _ = child.kill();
                    }
                }
            }

            // 兜底: 通过端口 kill
            kill_existing_api_process(2620);
        }
    }
});
```

## 开发 vs 生产模式

| 特性 | 开发模式 | 生产模式 |
|------|---------|---------|
| API 端口 | 2026 | 2620 |
| API 启动 | 手动 `pnpm dev:api` | 自动 Sidecar |
| 热重载 | ✅ 支持 | ❌ 不支持 |
| 日志位置 | 控制台 | `~/.workany/logs/` |
| 数据目录 | 开发目录 | `~/.workany/` |

开发模式提示：

```rust
// src-tauri/src/lib.rs:253-258
#[cfg(debug_assertions)]
{
    println!("[Tauri Dev] API sidecar disabled. \
              Run `pnpm dev:api` for the API server on port 2026.");
}
```

## 跨平台端口清理

在启动前清理可能占用端口的旧进程：

```rust
// src-tauri/src/lib.rs:22-68
fn kill_existing_api_process(port: u16) {
    // macOS/Linux
    #[cfg(unix)]
    {
        if let Ok(output) = Command::new("lsof")
            .args(["-ti", &format!(":{}", port)])
            .output()
        {
            let pids = String::from_utf8_lossy(&output.stdout);
            for pid in pids.lines() {
                if let Ok(pid_num) = pid.trim().parse::<i32>() {
                    let _ = Command::new("kill")
                        .args(["-9", &pid_num.to_string()])
                        .output();
                }
            }
        }
    }

    // Windows
    #[cfg(windows)]
    {
        if let Ok(output) = Command::new("netstat")
            .args(["-ano", "-p", "TCP"])
            .output()
        {
            // 解析并 taskkill
        }
    }

    // 等待端口释放
    std::thread::sleep(std::time::Duration::from_millis(500));
}
```

## 下一步

- [React 前端](/modules/react-frontend) - 前端架构详解
- [Hono API 服务](/modules/hono-api) - API 层实现
