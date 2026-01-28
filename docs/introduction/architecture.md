# 整体架构

WorkAny 采用经典的**三层架构**设计，每层职责清晰，通过定义良好的接口进行通信。

## 架构概览

```
┌─────────────────────────────────────────────────────────────┐
│                    Tauri Desktop Shell                       │
│                      (src-tauri/)                            │
│   • Rust 桌面容器，跨平台支持                                  │
│   • SQLite 数据库管理                                          │
│   • API Sidecar 进程管理                                       │
└─────────────────────────────────────────────────────────────┘
                              │
                              │ WebView + IPC
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                    React Frontend                            │
│                        (src/)                                │
│   • 用户界面 & 交互                                            │
│   • 任务管理 & 会话状态                                         │
│   • SSE 流式通信客户端                                         │
└─────────────────────────────────────────────────────────────┘
                              │
                              │ HTTP + SSE
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                    Hono API Server                           │
│                      (src-api/)                              │
│   • Agent 编排 & 执行                                          │
│   • Sandbox 隔离执行                                           │
│   • Provider 管理 (Claude, Codex 等)                           │
└─────────────────────────────────────────────────────────────┘
```

## 为什么选择这种架构？

### 1. 前后端分离的好处

将 AI Agent 逻辑放在独立的后端服务中，而不是直接在前端调用：

- **安全性**：API Key 存储在后端，不暴露给前端
- **复杂性隔离**：Agent SDK、MCP 集成等复杂逻辑与 UI 解耦
- **可测试性**：后端 API 可以独立测试
- **可扩展性**：未来可以支持 Web 版本

### 2. Tauri 作为桌面壳的优势

选择 Tauri 而非 Electron：

| 对比项 | Tauri | Electron |
|--------|-------|----------|
| 包体积 | ~10MB | ~150MB |
| 内存占用 | 较低 | 较高 |
| 原生能力 | Rust 插件 | Node.js |
| 安全性 | 更严格的 IPC | 相对宽松 |

### 3. Hono 作为 API 框架的选择

Hono 是一个轻量级、高性能的 Web 框架：

```typescript
// Hono 的简洁 API
const app = new Hono();
app.post('/agent/plan', async (c) => {
  // 处理请求
});
```

- 支持多种运行时 (Node.js, Bun, Cloudflare Workers)
- TypeScript 优先设计
- 中间件生态丰富

## 层级职责

### Tauri 层 (src-tauri/)

```
职责:
├── 应用生命周期管理
│   ├── 启动时初始化插件
│   ├── 生产模式启动 API Sidecar
│   └── 退出时清理资源
│
├── 系统能力提供
│   ├── 文件系统访问 (tauri-plugin-fs)
│   ├── Shell 命令执行 (tauri-plugin-shell)
│   └── 系统对话框 (tauri-plugin-opener)
│
└── 数据持久化
    └── SQLite 数据库管理 (tauri-plugin-sql)
```

**Source**: `src-tauri/src/lib.rs:71-288`

### React 层 (src/)

```
职责:
├── 用户界面
│   ├── 任务输入 (TaskInput)
│   ├── 消息展示 (AgentMessages)
│   ├── 计划审批 (PlanApproval)
│   └── 工具执行可视化 (ToolExecution)
│
├── 状态管理
│   ├── useAgent() - Agent 交互
│   ├── useProviders() - Provider 管理
│   └── useVitePreview() - 预览服务
│
└── 数据层
    ├── 任务 CRUD
    ├── 消息存储
    └── 设置管理
```

**Source**: `src/shared/hooks/useAgent.ts:759-2252`

### API 层 (src-api/)

```
职责:
├── Agent 编排
│   ├── 规划阶段 (/agent/plan)
│   ├── 执行阶段 (/agent/execute)
│   └── 会话管理
│
├── Sandbox 执行
│   ├── 脚本执行 (/sandbox/run/file)
│   └── 命令执行 (/sandbox/exec)
│
├── Provider 管理
│   ├── Agent Provider (Claude, Codex)
│   └── Sandbox Provider (Native, Docker)
│
└── 辅助服务
    ├── 文件预览 (/preview)
    ├── MCP 服务 (/mcp)
    └── 健康检查 (/health)
```

**Source**: `src-api/src/index.ts:1-129`

## 通信机制

### 前端 ↔ API：HTTP + SSE

```typescript
// 发起请求
const response = await fetch('/agent/plan', {
  method: 'POST',
  body: JSON.stringify({ prompt: '写个脚本' })
});

// 读取 SSE 流
const reader = response.body.getReader();
while (true) {
  const { done, value } = await reader.read();
  if (done) break;
  // 解析 SSE 消息
  // data: {"type": "text", "content": "..."}
}
```

**Source**: `src/shared/hooks/useAgent.ts:1142-1379`

### 前端 ↔ Tauri：IPC Bridge

```typescript
// 通过 Tauri SQL 插件操作数据库
import Database from '@tauri-apps/plugin-sql';

const db = await Database.load('sqlite:workany.db');
await db.execute('INSERT INTO tasks ...');
```

**Source**: `src/shared/db/database.ts`

## 下一步

- [技术栈](/introduction/tech-stack) - 详细了解使用的技术
- [Tauri 桌面壳](/modules/tauri-shell) - 深入 Tauri 层实现
