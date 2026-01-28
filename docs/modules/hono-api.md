# Hono API 服务

Hono API 层是 WorkAny 的核心后端，负责 Agent 编排、Sandbox 执行和 Provider 管理。

## 目录结构

```
src-api/
├── src/
│   ├── index.ts              # 服务入口
│   ├── app/
│   │   ├── api/              # API 路由
│   │   │   ├── agent.ts      # Agent 端点
│   │   │   ├── sandbox.ts    # Sandbox 端点
│   │   │   ├── preview.ts    # 预览端点
│   │   │   ├── providers.ts  # Provider 端点
│   │   │   ├── files.ts      # 文件端点
│   │   │   ├── mcp.ts        # MCP 端点
│   │   │   └── health.ts     # 健康检查
│   │   └── middleware/
│   │       └── cors.ts
│   │
│   ├── core/                 # 核心抽象
│   │   ├── agent/           # Agent 系统
│   │   │   ├── base.ts      # BaseAgent 基类
│   │   │   ├── types.ts     # 类型定义
│   │   │   ├── plugin.ts    # 插件定义
│   │   │   └── registry.ts  # 插件注册表
│   │   └── sandbox/         # Sandbox 系统
│   │       ├── types.ts
│   │       ├── plugin.ts
│   │       ├── registry.ts
│   │       └── pool.ts      # 实例池
│   │
│   ├── extensions/          # 插件实现
│   │   ├── agent/
│   │   │   ├── claude/      # Claude Agent
│   │   │   ├── codex/       # Codex Agent
│   │   │   └── deepagents/  # DeepAgents
│   │   ├── sandbox/
│   │   │   ├── native.ts    # Native Provider
│   │   │   ├── claude.ts    # Claude Provider
│   │   │   └── codex.ts     # Codex Provider
│   │   └── mcp/
│   │       └── sandbox-server.ts
│   │
│   ├── shared/              # 共享模块
│   │   ├── services/        # 业务服务
│   │   │   ├── agent.ts     # Agent 服务
│   │   │   └── preview.ts   # 预览服务
│   │   ├── provider/        # Provider 管理
│   │   ├── mcp/             # MCP 加载器
│   │   ├── types/           # 共享类型
│   │   └── utils/           # 工具函数
│   │
│   └── config/              # 配置
│       ├── constants.ts
│       ├── loader.ts
│       └── index.ts
│
└── package.json
```

## 服务入口

```typescript
// src-api/src/index.ts
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { logger } from 'hono/logger';

const app = new Hono();

// 全局中间件
app.use('*', logger());
app.use('*', corsMiddleware);

// 路由注册
app.route('/health', healthRoutes);
app.route('/agent', agentRoutes);
app.route('/sandbox', sandboxRoutes);
app.route('/preview', previewRoutes);
app.route('/providers', providersRoutes);
app.route('/files', filesRoutes);
app.route('/mcp', mcpRoutes);

// 根端点
app.get('/', (c) => {
  return c.json({
    name: 'WorkAny API',
    version: '0.1.1',
    endpoints: { ... },
  });
});

// 启动服务
const port = Number(process.env.PORT) || 2026;
serve({ fetch: app.fetch, port });
```

**Source**: `src-api/src/index.ts:1-129`

## API 端点

### Agent 端点

```typescript
// src-api/src/app/api/agent.ts
const agent = new Hono();

// Phase 1: 创建计划
agent.post('/plan', async (c) => {
  const body = await c.req.json<AgentRequest>();

  if (!body.prompt) {
    return c.json({ error: 'prompt is required' }, 400);
  }

  const session = createSession('plan');
  const readable = createSSEStream(
    runPlanningPhase(body.prompt, session, body.modelConfig)
  );

  return new Response(readable, { headers: SSE_HEADERS });
});

// Phase 2: 执行计划
agent.post('/execute', async (c) => {
  const body = await c.req.json<{ planId: string; ... }>();

  if (!body.planId) {
    return c.json({ error: 'planId is required' }, 400);
  }

  const plan = getPlan(body.planId);
  if (!plan) {
    return c.json({ error: 'Plan not found or expired' }, 404);
  }

  const session = createSession('execute');
  const readable = createSSEStream(
    runExecutionPhase(body.planId, session, body.prompt, ...)
  );

  return new Response(readable, { headers: SSE_HEADERS });
});

// 直接执行 (用于图片/继续对话)
agent.post('/', async (c) => {
  const body = await c.req.json<AgentRequest>();
  const session = createSession();
  const readable = createSSEStream(
    runAgent(body.prompt, session, body.conversation, ...)
  );
  return new Response(readable, { headers: SSE_HEADERS });
});

// 停止执行
agent.post('/stop/:sessionId', async (c) => {
  const sessionId = c.req.param('sessionId');
  const session = getSession(sessionId);
  if (!session) {
    return c.json({ error: 'Session not found' }, 404);
  }
  deleteSession(sessionId);
  return c.json({ status: 'stopped' });
});
```

**Source**: `src-api/src/app/api/agent.ts:1-227`

### SSE 流创建

```typescript
// src-api/src/app/api/agent.ts:18-38
function createSSEStream(generator: AsyncGenerator<unknown>) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        for await (const message of generator) {
          const data = `data: ${JSON.stringify(message)}\n\n`;
          controller.enqueue(encoder.encode(data));
        }
      } catch (error) {
        const errorData = `data: ${JSON.stringify({
          type: 'error',
          message: error instanceof Error ? error.message : String(error),
        })}\n\n`;
        controller.enqueue(encoder.encode(errorData));
      } finally {
        controller.close();
      }
    },
  });
}

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  'Connection': 'keep-alive',
  'X-Accel-Buffering': 'no',
};
```

### Sandbox 端点

```typescript
// src-api/src/app/api/sandbox.ts (简化)
const sandbox = new Hono();

// 执行脚本文件
sandbox.post('/run/file', async (c) => {
  const { filePath, workDir, packages, timeout, provider } = await c.req.json();

  const sandboxProvider = getSandboxProvider(provider);
  const result = await sandboxProvider.runScript(filePath, workDir, {
    packages,
    timeout,
  });

  return c.json({
    success: result.exitCode === 0,
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    duration: result.duration,
    runtime: detectRuntime(filePath),
  });
});

// 执行命令
sandbox.post('/exec', async (c) => {
  const { command, args, cwd, image, timeout, provider } = await c.req.json();

  const sandboxProvider = getSandboxProvider(provider);
  const result = await sandboxProvider.exec({
    command,
    args,
    cwd,
    image,
    timeout,
  });

  return c.json(result);
});
```

## Agent 服务层

```typescript
// src-api/src/shared/services/agent.ts (简化)

// 会话存储
const sessions = new Map<string, AgentSession>();
const plans = new Map<string, TaskPlan>();

// 创建会话
export function createSession(phase?: 'plan' | 'execute'): AgentSession {
  const session: AgentSession = {
    id: nanoid(),
    createdAt: new Date(),
    phase: phase || 'idle',
    abortController: new AbortController(),
  };
  sessions.set(session.id, session);
  return session;
}

// 规划阶段
export async function* runPlanningPhase(
  prompt: string,
  session: AgentSession,
  modelConfig?: ModelConfig
): AsyncGenerator<AgentMessage> {
  const agent = createAgentFromConfig(modelConfig);

  for await (const message of agent.plan(prompt, {
    abortController: session.abortController,
  })) {
    yield message;

    // 存储计划
    if (message.type === 'plan' && message.plan) {
      plans.set(message.plan.id, message.plan);
    }
  }
}

// 执行阶段
export async function* runExecutionPhase(
  planId: string,
  session: AgentSession,
  originalPrompt: string,
  workDir?: string,
  taskId?: string,
  modelConfig?: ModelConfig,
  sandboxConfig?: SandboxConfig,
): AsyncGenerator<AgentMessage> {
  const plan = plans.get(planId);
  if (!plan) {
    yield { type: 'error', message: 'Plan not found' };
    return;
  }

  const agent = createAgentFromConfig(modelConfig);

  for await (const message of agent.execute({
    planId,
    originalPrompt,
    plan,
    cwd: workDir,
    taskId,
    sandbox: sandboxConfig,
    abortController: session.abortController,
  })) {
    yield message;
  }

  // 清理计划
  plans.delete(planId);
}
```

## 开发 vs 生产

| 配置 | 开发 | 生产 |
|------|------|------|
| 端口 | 2026 | 2620 |
| 日志 | 控制台 | `~/.workany/logs/` |
| 热重载 | 支持 (tsx watch) | 不支持 |
| 打包 | 源码运行 | pkg 二进制 |

```typescript
// src-api/src/config/constants.ts
export const DEFAULT_API_HOST = 'localhost';
export const DEFAULT_API_PORT = 2620;

// 开发时使用环境变量覆盖
const port = Number(process.env.PORT) || 2026;
```

## 下一步

- [Agent 抽象层](/agent/abstraction) - Agent 系统设计
- [两阶段执行模式](/agent/two-phase-execution) - Planning + Execution
