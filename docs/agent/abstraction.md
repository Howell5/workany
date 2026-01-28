# Agent 抽象层

WorkAny 采用插件化的 Agent 架构，允许轻松切换和扩展不同的 AI Provider。

## 设计目标

1. **可扩展性**：轻松添加新的 Agent 实现 (Claude, Codex, DeepAgents 等)
2. **统一接口**：所有 Agent 使用相同的接口，上层代码无需感知具体实现
3. **会话管理**：统一的会话和计划存储
4. **生命周期控制**：支持初始化、执行、停止、清理

## 架构图

```
┌─────────────────────────────────────────────────────────────────┐
│                    Agent Plugin Architecture                     │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                      IAgent Interface                     │  │
│  │  • run(prompt, options)      → AsyncGenerator<Message>    │  │
│  │  • plan(prompt, options)     → AsyncGenerator<Message>    │  │
│  │  • execute(options)          → AsyncGenerator<Message>    │  │
│  │  • stop(sessionId)           → Promise<void>              │  │
│  │  • getPlan(planId)           → TaskPlan | undefined       │  │
│  └──────────────────────────────────────────────────────────┘  │
│                              △                                   │
│                              │ implements                        │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                      BaseAgent                            │  │
│  │  • sessions: Map<string, AgentSession>                    │  │
│  │  • plans: Map<string, TaskPlan>                           │  │
│  │  • createSession(), storePlan(), cleanupSessions()        │  │
│  └──────────────────────────────────────────────────────────┘  │
│                              △                                   │
│                              │ extends                           │
│  ┌────────────────┐  ┌────────────────┐  ┌────────────────────┐│
│  │  ClaudeAgent   │  │   CodexAgent   │  │  DeepAgentsAgent   ││
│  │  (主要实现)     │  │  (OpenAI)      │  │  (自定义)          ││
│  └────────────────┘  └────────────────┘  └────────────────────┘│
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    Plugin Registry                        │  │
│  │  register('claude', claudePlugin)                         │  │
│  │  register('codex', codexPlugin)                           │  │
│  │  create({ provider: 'claude', apiKey: '...' })            │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## 核心接口

### IAgent

```typescript
// src-api/src/core/agent/types.ts:155-188
export interface IAgent {
  /** Provider 名称 */
  readonly provider: AgentProvider;

  /**
   * 直接执行模式 (不经过规划)
   */
  run(prompt: string, options?: AgentOptions): AsyncGenerator<AgentMessage>;

  /**
   * 规划阶段 - 生成执行计划供用户审批
   */
  plan(prompt: string, options?: PlanOptions): AsyncGenerator<AgentMessage>;

  /**
   * 执行阶段 - 执行已批准的计划
   */
  execute(options: ExecuteOptions): AsyncGenerator<AgentMessage>;

  /**
   * 停止执行
   */
  stop(sessionId: string): Promise<void>;

  /**
   * 获取存储的计划
   */
  getPlan(planId: string): TaskPlan | undefined;

  /**
   * 删除计划
   */
  deletePlan(planId: string): void;
}
```

### AgentOptions

```typescript
// src-api/src/core/agent/types.ts:109-130
export interface AgentOptions {
  /** 会话 ID (用于继续对话) */
  sessionId?: string;
  /** 对话历史 */
  conversation?: ConversationMessage[];
  /** 工作目录 */
  cwd?: string;
  /** 允许的工具列表 */
  allowedTools?: string[];
  /** 任务 ID */
  taskId?: string;
  /** 取消控制器 */
  abortController?: AbortController;
  /** 权限模式 */
  permissionMode?: 'plan' | 'execute' | 'bypassPermissions';
  /** 沙箱配置 */
  sandbox?: SandboxConfig;
  /** 图片附件 */
  images?: ImageAttachment[];
  /** 自定义技能目录 */
  skillsPath?: string;
}
```

### AgentMessage

```typescript
// src-api/src/core/agent/types.ts:25-53
export type AgentMessageType =
  | 'session'       // 会话信息
  | 'text'          // 文本内容
  | 'tool_use'      // 工具调用
  | 'tool_result'   // 工具结果
  | 'result'        // 执行结果
  | 'error'         // 错误
  | 'done'          // 完成
  | 'plan'          // 执行计划
  | 'direct_answer';// 直接回答

export interface AgentMessage {
  type: AgentMessageType;
  sessionId?: string;
  content?: string;
  name?: string;         // 工具名称
  id?: string;           // 工具调用 ID
  input?: unknown;       // 工具输入
  output?: string;       // 工具输出
  toolUseId?: string;    // 关联的 tool_use ID
  isError?: boolean;
  plan?: TaskPlan;
  cost?: number;
  duration?: number;
  message?: string;      // 错误消息
}
```

## BaseAgent 基类

`BaseAgent` 提供通用的会话和计划管理功能：

```typescript
// src-api/src/core/agent/base.ts:36-201
export abstract class BaseAgent implements IAgent {
  abstract readonly provider: AgentProvider;

  protected config: AgentConfig;
  protected sessions: Map<string, AgentSession> = new Map();
  protected plans: Map<string, TaskPlan> = new Map();

  constructor(config: AgentConfig) {
    this.config = config;
  }

  /**
   * 创建新会话
   */
  protected createSession(phase: AgentSession['phase'] = 'idle'): AgentSession {
    const session: AgentSession = {
      id: nanoid(),
      createdAt: new Date(),
      phase,
      isAborted: false,
      abortController: new AbortController(),
      config: this.config,
    };
    this.sessions.set(session.id, session);
    return session;
  }

  /**
   * 获取会话
   */
  protected getSession(sessionId: string): AgentSession | undefined {
    return this.sessions.get(sessionId);
  }

  /**
   * 更新会话阶段
   */
  protected updateSessionPhase(sessionId: string, phase: AgentSession['phase']): void {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.phase = phase;
    }
  }

  /**
   * 存储计划
   */
  protected storePlan(plan: TaskPlan): void {
    this.plans.set(plan.id, plan);
  }

  /**
   * 获取计划
   */
  getPlan(planId: string): TaskPlan | undefined {
    return this.plans.get(planId);
  }

  /**
   * 删除计划
   */
  deletePlan(planId: string): void {
    this.plans.delete(planId);
  }

  /**
   * 停止执行
   */
  async stop(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session) {
      session.isAborted = true;
      session.abortController.abort();
    }
  }

  /**
   * 获取 Agent 能力
   */
  getCapabilities(): AgentCapabilities {
    return {
      features: ['run', 'plan', 'execute', 'stop'],
      supportsPlan: true,
      supportsStreaming: true,
      supportsSandbox: false,
    };
  }

  /**
   * 清理过期会话
   */
  protected cleanupSessions(maxAgeMs: number = 30 * 60 * 1000): void {
    const now = Date.now();
    for (const [id, session] of this.sessions) {
      if (now - session.createdAt.getTime() > maxAgeMs) {
        this.sessions.delete(id);
      }
    }
  }

  // 抽象方法 - 子类必须实现
  abstract run(prompt: string, options?: AgentOptions): AsyncGenerator<AgentMessage>;
  abstract plan(prompt: string, options?: PlanOptions): AsyncGenerator<AgentMessage>;
  abstract execute(options: ExecuteOptions): AsyncGenerator<AgentMessage>;
}
```

## 插件定义

```typescript
// src-api/src/core/agent/plugin.ts
export interface AgentPluginMetadata {
  type: string;
  name: string;
  version: string;
  description: string;
  icon?: string;
  docsUrl?: string;
  configSchema: Record<string, unknown>;
  supportsPlan: boolean;
  supportsStreaming: boolean;
  supportsSandbox: boolean;
}

export interface AgentPlugin {
  metadata: AgentPluginMetadata;
  factory: (config: AgentConfig) => IAgent;
}

// 定义插件的辅助函数
export function defineAgentPlugin(plugin: AgentPlugin): AgentPlugin {
  return plugin;
}

// Claude 插件元数据
export const CLAUDE_METADATA: AgentPluginMetadata = {
  type: 'claude',
  name: 'Claude Agent',
  version: '1.0.0',
  description: 'Anthropic Claude Agent powered by Claude Agent SDK',
  configSchema: {
    apiKey: { type: 'string', required: false },
    baseUrl: { type: 'string', required: false },
    model: { type: 'string', required: false },
  },
  supportsPlan: true,
  supportsStreaming: true,
  supportsSandbox: true,
};
```

## 插件注册表

```typescript
// src-api/src/core/agent/registry.ts
export interface AgentRegistry {
  register(provider: AgentProvider, factory: AgentFactory): void;
  get(provider: AgentProvider): AgentFactory | undefined;
  create(config: AgentConfig): IAgent;
}

class AgentRegistryImpl implements AgentRegistry {
  private factories = new Map<AgentProvider, AgentFactory>();

  register(provider: AgentProvider, factory: AgentFactory): void {
    this.factories.set(provider, factory);
  }

  get(provider: AgentProvider): AgentFactory | undefined {
    return this.factories.get(provider);
  }

  create(config: AgentConfig): IAgent {
    const factory = this.factories.get(config.provider);
    if (!factory) {
      throw new Error(`Unknown agent provider: ${config.provider}`);
    }
    return factory(config);
  }
}

export const agentRegistry = new AgentRegistryImpl();

// 注册内置 Agents
agentRegistry.register('claude', (config) => new ClaudeAgent(config));
agentRegistry.register('codex', (config) => new CodexAgent(config));
```

## 使用示例

```typescript
// 创建 Agent 实例
const agent = agentRegistry.create({
  provider: 'claude',
  apiKey: 'sk-xxx',
  model: 'claude-sonnet-4-20250514',
});

// 规划阶段
for await (const message of agent.plan('写个 Python 脚本')) {
  if (message.type === 'plan') {
    console.log('收到计划:', message.plan);
    // 显示给用户审批
  }
}

// 执行阶段 (用户批准后)
for await (const message of agent.execute({
  planId: plan.id,
  originalPrompt: '写个 Python 脚本',
  plan: plan,
  cwd: '/path/to/workspace',
  sandbox: { enabled: true, provider: 'native' },
})) {
  if (message.type === 'text') {
    console.log('AI:', message.content);
  } else if (message.type === 'tool_use') {
    console.log('调用工具:', message.name, message.input);
  }
}
```

## 下一步

- [Claude Agent 实现](/agent/claude-agent) - 深入 ClaudeAgent 实现
- [两阶段执行模式](/agent/two-phase-execution) - Planning + Execution
