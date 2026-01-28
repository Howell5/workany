# 技术栈

WorkAny 使用现代化的技术栈构建，注重开发效率和运行性能。

## 技术栈一览

| 层级 | 技术 | 版本 | 用途 |
|------|------|------|------|
| **桌面** | Tauri | 2.x | 桌面应用容器 |
| **前端** | React | 19.x | UI 框架 |
| | TypeScript | 5.x | 类型安全 |
| | Vite | 6.x | 构建工具 |
| | Tailwind CSS | 4.x | 样式框架 |
| | React Router | 7.x | 路由管理 |
| **后端** | Hono | 4.x | Web 框架 |
| | Claude Agent SDK | 0.2.x | AI Agent |
| | MCP SDK | 1.x | 工具协议 |
| | Zod | 3.x | 数据验证 |
| **数据库** | SQLite | - | 本地存储 |

## 前端技术栈详解

### React 19 + TypeScript

采用 React 19 的最新特性：

```tsx
// 使用 hooks 管理 Agent 状态
function TaskPage() {
  const {
    messages,
    isRunning,
    phase,
    plan,
    runAgent,
    approvePlan
  } = useAgent();

  return (
    <div>
      {phase === 'awaiting_approval' && (
        <PlanApproval plan={plan} onApprove={approvePlan} />
      )}
      <AgentMessages messages={messages} />
    </div>
  );
}
```

### Tailwind CSS 4

样式使用 Tailwind CSS，结合 shadcn/ui 组件：

```tsx
// shadcn/ui 组件示例
import { Button } from '@/components/ui/button';
import { Card, CardHeader, CardContent } from '@/components/ui/card';

function PlanCard({ plan }: { plan: TaskPlan }) {
  return (
    <Card className="w-full max-w-2xl">
      <CardHeader>
        <h3 className="text-lg font-semibold">{plan.goal}</h3>
      </CardHeader>
      <CardContent>
        {plan.steps.map(step => (
          <div key={step.id} className="flex items-center gap-2">
            <StatusIcon status={step.status} />
            <span>{step.description}</span>
          </div>
        ))}
      </CardContent>
    </Card>
  );
}
```

### Vite 构建

Vite 提供快速的开发体验：

```typescript
// vite.config.ts
export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
});
```

## 后端技术栈详解

### Hono Framework

Hono 是一个轻量级 Web 框架：

```typescript
// src-api/src/index.ts
import { Hono } from 'hono';
import { logger } from 'hono/logger';

const app = new Hono();

// 中间件
app.use('*', logger());
app.use('*', corsMiddleware);

// 路由
app.route('/health', healthRoutes);
app.route('/agent', agentRoutes);
app.route('/sandbox', sandboxRoutes);
```

**Source**: `src-api/src/index.ts:23-36`

### Claude Agent SDK

WorkAny 使用 Anthropic 官方的 Claude Agent SDK：

```typescript
// 使用 SDK 执行查询
import { query, Options } from '@anthropic-ai/claude-agent-sdk';

const queryOptions: Options = {
  cwd: sessionCwd,
  tools: { type: 'preset', preset: 'claude_code' },
  allowedTools: ['Read', 'Write', 'Edit', 'Bash', ...],
  permissionMode: 'bypassPermissions',
  mcpServers: { sandbox: createSandboxMcpServer() },
};

for await (const message of query({ prompt, options: queryOptions })) {
  // 处理消息
}
```

**Source**: `src-api/src/extensions/agent/claude/index.ts:1186-1199`

### MCP (Model Context Protocol)

通过 MCP 将 Sandbox 能力暴露给 Agent：

```typescript
// 创建 Sandbox MCP Server
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

function createSandboxMcpServer() {
  return createSdkMcpServer({
    name: 'sandbox',
    version: '1.0.0',
    tools: [
      tool(
        'sandbox_run_script',
        'Run a script in isolated sandbox',
        {
          filePath: z.string(),
          workDir: z.string(),
          packages: z.array(z.string()).optional(),
        },
        async (args) => {
          // 调用 Sandbox API
          const response = await fetch('/sandbox/run/file', {
            method: 'POST',
            body: JSON.stringify(args),
          });
          return response.json();
        }
      ),
    ],
  });
}
```

**Source**: `src-api/src/extensions/agent/claude/index.ts:639-867`

### Zod 数据验证

使用 Zod 进行运行时类型验证：

```typescript
import { z } from 'zod';

// 定义 Schema
const AgentRequestSchema = z.object({
  prompt: z.string().min(1),
  sessionId: z.string().optional(),
  modelConfig: z.object({
    apiKey: z.string().optional(),
    baseUrl: z.string().url().optional(),
    model: z.string().optional(),
  }).optional(),
  sandboxConfig: z.object({
    enabled: z.boolean(),
    provider: z.string().optional(),
  }).optional(),
});

// 验证请求
const result = AgentRequestSchema.safeParse(body);
if (!result.success) {
  return c.json({ error: result.error }, 400);
}
```

## Tauri 技术栈

### Rust + Tauri 2

Tauri 使用 Rust 编写：

```rust
// src-tauri/src/lib.rs
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(
            tauri_plugin_sql::Builder::default()
                .add_migrations("sqlite:workany.db", migrations)
                .build(),
        )
        .setup(|app| {
            // 启动 API Sidecar
            #[cfg(not(debug_assertions))]
            {
                let sidecar_command = app.shell().sidecar("workany-api");
                let (rx, child) = sidecar_command.spawn()?;
                // ...
            }
            Ok(())
        })
        .run(tauri::generate_context!());
}
```

**Source**: `src-tauri/src/lib.rs:71-288`

### Tauri 插件

使用的 Tauri 插件：

| 插件 | 用途 |
|------|------|
| `tauri-plugin-sql` | SQLite 数据库 |
| `tauri-plugin-fs` | 文件系统访问 |
| `tauri-plugin-shell` | 进程管理 |
| `tauri-plugin-opener` | 打开文件/URL |

## 开发工具链

### pnpm Workspace

项目使用 pnpm monorepo 结构：

```yaml
# pnpm-workspace.yaml
packages:
  - 'src-api'
```

### 开发脚本

```json
{
  "scripts": {
    "dev": "vite",                    // 前端开发
    "dev:api": "tsx watch src-api",   // API 开发 (热重载)
    "dev:app": "tauri dev",           // 桌面应用开发
    "build": "vite build",
    "build:api": "esbuild + pkg",     // 打包为二进制
    "tauri:build": "tauri build"      // 打包桌面应用
  }
}
```

## 下一步

- [Tauri 桌面壳](/modules/tauri-shell) - 深入 Tauri 层实现
- [React 前端](/modules/react-frontend) - 前端架构详解
