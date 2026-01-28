# Claude Agent 实现

`ClaudeAgent` 是 WorkAny 的主要 Agent 实现，基于 Anthropic 官方的 Claude Agent SDK。

## 概述

```
┌─────────────────────────────────────────────────────────────────┐
│                       ClaudeAgent                                │
│                                                                  │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                  Claude Agent SDK                        │   │
│  │  • query() - 执行 Agent 查询                              │   │
│  │  • tools: 'claude_code' preset                           │   │
│  │  • MCP Servers 集成                                       │   │
│  └─────────────────────────────────────────────────────────┘   │
│                              │                                   │
│                              ▼                                   │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                    工具集                                 │   │
│  │  Read, Write, Edit, Glob, Grep, Bash,                    │   │
│  │  WebSearch, WebFetch, Skill, Task, TodoWrite, ...        │   │
│  │                                                           │   │
│  │  MCP Tools:                                               │   │
│  │  sandbox_run_script, sandbox_run_command                  │   │
│  └─────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
```

## 类定义

```typescript
// src-api/src/extensions/agent/claude/index.ts:872-884
export class ClaudeAgent extends BaseAgent {
  readonly provider: AgentProvider = 'claude';

  constructor(config: AgentConfig) {
    super(config);
    console.log('[ClaudeAgent] Created with config:', {
      provider: config.provider,
      hasApiKey: !!config.apiKey,
      baseUrl: config.baseUrl,
      model: config.model,
      workDir: config.workDir,
    });
  }
  // ...
}
```

## 环境配置

`ClaudeAgent` 支持多种 API 配置方式：

```typescript
// src-api/src/extensions/agent/claude/index.ts:891-960
private buildEnvConfig(): Record<string, string | undefined> {
  const env: Record<string, string | undefined> = { ...process.env };

  // 扩展 PATH (兼容打包后的应用)
  env.PATH = getExtendedPath();

  // 自定义 API Key (优先级高于 ~/.claude/settings.json)
  if (this.config.apiKey) {
    env.ANTHROPIC_AUTH_TOKEN = this.config.apiKey;
    delete env.ANTHROPIC_API_KEY;

    if (this.config.baseUrl) {
      env.ANTHROPIC_BASE_URL = this.config.baseUrl;
      logger.info('[ClaudeAgent] Using custom API:', { baseUrl: this.config.baseUrl });
    } else {
      delete env.ANTHROPIC_BASE_URL;  // 使用默认 Anthropic API
    }
  }

  // 模型配置
  if (this.config.model) {
    env.ANTHROPIC_MODEL = this.config.model;
    env.ANTHROPIC_DEFAULT_SONNET_MODEL = this.config.model;
    env.ANTHROPIC_DEFAULT_HAIKU_MODEL = this.config.model;
    env.ANTHROPIC_DEFAULT_OPUS_MODEL = this.config.model;
  }

  return env;
}
```

## 规划阶段 (plan)

```typescript
// src-api/src/extensions/agent/claude/index.ts:1270-1386 (简化)
async *plan(prompt: string, options?: PlanOptions): AsyncGenerator<AgentMessage> {
  const session = this.createSession('planning');
  yield { type: 'session', sessionId: session.id };

  const sessionCwd = await getSessionWorkDir(options?.cwd || this.config.workDir);
  console.log(`[Claude ${session.id}] Planning phase started`);

  // 规划阶段使用特殊的 prompt，引导 AI 输出结构化计划
  const planningPrompt = PLANNING_INSTRUCTION + prompt;

  let fullResponse = '';

  const queryOptions: Options = {
    cwd: sessionCwd,
    settingSources: ['user', 'project'],
    allowedTools: [],  // 规划阶段不使用工具
    permissionMode: 'bypassPermissions',
    abortController: options?.abortController || session.abortController,
    env: this.buildEnvConfig(),
    model: this.config.model,
    pathToClaudeCodeExecutable: claudeCodePath,
  };

  for await (const message of query({ prompt: planningPrompt, options: queryOptions })) {
    if (session.abortController.signal.aborted) break;

    if (message.type === 'assistant' && message.message?.content) {
      for (const block of message.message.content) {
        if ('text' in block) {
          fullResponse += block.text;
          yield { type: 'text', content: block.text };
        }
      }
    }
  }

  // 解析规划响应
  const planningResult = parsePlanningResponse(fullResponse);

  if (planningResult?.type === 'direct_answer') {
    // 简单问题，直接返回答案
    yield { type: 'direct_answer', content: planningResult.answer };
  } else if (planningResult?.type === 'plan') {
    // 复杂任务，返回计划
    this.storePlan(planningResult.plan);
    yield { type: 'plan', plan: planningResult.plan };
  }

  yield { type: 'done' };
}
```

### 规划指令

```typescript
// src-api/src/core/agent/base.ts:206-305 (简化)
export const PLANNING_INSTRUCTION = `You are an AI assistant. First, analyze the request to determine if it requires planning.

## INTENT DETECTION

**SIMPLE QUESTIONS (answer directly, NO planning needed):**
- Greetings: "hello", "who are you"
- General knowledge questions
- Conversations or chitchat

**COMPLEX TASKS (require planning):**
- File operations: create, read, modify, delete files
- Code writing or modification
- Multi-step tasks that need tools

## OUTPUT FORMAT

For **SIMPLE QUESTIONS**, respond with:
\`\`\`json
{
  "type": "direct_answer",
  "answer": "Your response here"
}
\`\`\`

For **COMPLEX TASKS**, respond with:
\`\`\`json
{
  "type": "plan",
  "goal": "Description of what will be accomplished",
  "steps": [
    { "id": "1", "description": "Step 1" },
    { "id": "2", "description": "Step 2" }
  ],
  "notes": "Any important considerations"
}
\`\`\`

User request: `;
```

## 执行阶段 (execute)

```typescript
// src-api/src/extensions/agent/claude/index.ts:1391-1535 (简化)
async *execute(options: ExecuteOptions): AsyncGenerator<AgentMessage> {
  const session = this.createSession('executing');
  yield { type: 'session', sessionId: session.id };

  const plan = options.plan || this.getPlan(options.planId);
  if (!plan) {
    yield { type: 'error', message: `Plan not found: ${options.planId}` };
    yield { type: 'done' };
    return;
  }

  const sessionCwd = await getSessionWorkDir(options.cwd || this.config.workDir);

  // 构建执行 prompt
  const sandboxOpts = options.sandbox?.enabled
    ? { enabled: true, image: options.sandbox.image }
    : undefined;
  const executionPrompt = formatPlanForExecution(plan, sessionCwd, sandboxOpts)
    + '\n\nOriginal request: ' + options.originalPrompt;

  // 加载用户 MCP 服务器
  const userMcpServers = await loadMcpServers();

  const queryOptions: Options = {
    cwd: sessionCwd,
    tools: { type: 'preset', preset: 'claude_code' },
    allowedTools: options.allowedTools || ALLOWED_TOOLS,
    settingSources: ['user', 'project'],
    permissionMode: 'bypassPermissions',
    allowDangerouslySkipPermissions: true,
    abortController: options.abortController || session.abortController,
    env: this.buildEnvConfig(),
    model: this.config.model,
    pathToClaudeCodeExecutable: claudeCodePath,
    maxTurns: 200,
  };

  // 配置 MCP 服务器
  const mcpServers = { ...userMcpServers };
  if (options.sandbox?.enabled) {
    mcpServers.sandbox = createSandboxMcpServer(options.sandbox.provider);
    queryOptions.allowedTools = [
      ...ALLOWED_TOOLS,
      'sandbox_run_script',
      'sandbox_run_command',
    ];
  }
  if (Object.keys(mcpServers).length > 0) {
    queryOptions.mcpServers = mcpServers;
  }

  // 执行查询
  for await (const message of query({ prompt: executionPrompt, options: queryOptions })) {
    if (session.abortController.signal.aborted) break;
    yield* this.processMessage(message, session.id, sentTextHashes, sentToolIds);
  }

  this.deletePlan(options.planId);
  yield { type: 'done' };
}
```

### 执行 Prompt 构建

```typescript
// src-api/src/core/agent/base.ts:517-542
export function formatPlanForExecution(
  plan: TaskPlan,
  workDir?: string,
  sandbox?: SandboxOptions
): string {
  const stepsText = plan.steps
    .map((step, index) => `${index + 1}. ${step.description}`)
    .join('\n');

  const workspaceNote = workDir
    ? getWorkspaceInstruction(workDir, sandbox)
    : '';

  return `You are executing a pre-approved plan. Follow these steps in order:
${workspaceNote}
Goal: ${plan.goal}

Steps:
${stepsText}

${plan.notes ? `Notes: ${plan.notes}` : ''}

Now execute this plan. You have full permissions to use all available tools.

Original request: `;
}
```

## Sandbox MCP 服务器

当 Sandbox 模式启用时，ClaudeAgent 会创建一个 MCP 服务器提供沙箱工具：

```typescript
// src-api/src/extensions/agent/claude/index.ts:639-867 (简化)
function createSandboxMcpServer(sandboxProvider?: string) {
  return createSdkMcpServer({
    name: 'sandbox',
    version: '1.0.0',
    tools: [
      tool(
        'sandbox_run_script',
        `Run a script file in an isolated sandbox container.

IMPORTANT: The sandbox is isolated and CANNOT write files to the host filesystem.
- Scripts should output results to stdout
- Use the Write tool to save output to files if needed`,
        {
          filePath: z.string().describe('Path to the script file'),
          workDir: z.string().describe('Working directory'),
          args: z.array(z.string()).optional(),
          packages: z.array(z.string()).optional(),
          timeout: z.number().optional(),
        },
        async (args) => {
          const response = await fetch(`${SANDBOX_API_URL}/sandbox/run/file`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...args, provider: sandboxProvider }),
          });

          const result = await response.json();

          let output = '';
          if (result.success) {
            output = `Script executed successfully (exit code: ${result.exitCode})\n`;
            if (result.stdout) output += `--- stdout ---\n${result.stdout}\n`;
          } else {
            output = `Script failed (exit code: ${result.exitCode})\n`;
            if (result.error) output += `Error: ${result.error}\n`;
          }

          return {
            content: [{ type: 'text', text: output }],
            isError: !result.success,
          };
        }
      ),
      // sandbox_run_command 类似...
    ],
  });
}
```

## 消息处理

```typescript
// src-api/src/extensions/agent/claude/index.ts:1540-1608
private *processMessage(
  message: unknown,
  sessionId: string,
  sentTextHashes: Set<string>,
  sentToolIds: Set<string>
): Generator<AgentMessage> {
  const msg = message as {
    type: string;
    message?: { content?: unknown[] };
    subtype?: string;
    total_cost_usd?: number;
    duration_ms?: number;
  };

  if (msg.type === 'assistant' && msg.message?.content) {
    for (const block of msg.message.content) {
      if ('text' in block) {
        const textHash = block.text.slice(0, 100);
        if (!sentTextHashes.has(textHash)) {
          sentTextHashes.add(textHash);
          yield { type: 'text', content: block.text };
        }
      } else if ('name' in block && 'id' in block) {
        const toolId = block.id;
        if (!sentToolIds.has(toolId)) {
          sentToolIds.add(toolId);
          yield {
            type: 'tool_use',
            id: toolId,
            name: block.name,
            input: block.input,
          };
        }
      }
    }
  }

  if (msg.type === 'user' && msg.message?.content) {
    for (const block of msg.message.content) {
      if (block.type === 'tool_result') {
        yield {
          type: 'tool_result',
          toolUseId: block.tool_use_id,
          output: typeof block.content === 'string'
            ? block.content
            : JSON.stringify(block.content),
          isError: block.is_error || false,
        };
      }
    }
  }

  if (msg.type === 'result') {
    yield {
      type: 'result',
      content: msg.subtype,
      cost: msg.total_cost_usd,
      duration: msg.duration_ms,
    };
  }
}
```

## 图片处理

ClaudeAgent 支持图片输入（视觉能力）：

```typescript
// src-api/src/extensions/agent/claude/index.ts:1050-1090
// 处理图片附件
let imageInstruction = '';
if (options?.images && options.images.length > 0) {
  const imagePaths = await saveImagesToDisk(options.images, sessionCwd);
  if (imagePaths.length > 0) {
    imageInstruction = `
## 🖼️ MANDATORY IMAGE ANALYSIS - DO THIS FIRST

**STOP! Before doing anything else, you MUST read the attached image(s).**

The user has attached ${imagePaths.length} image file(s):
${imagePaths.map((p, i) => `${i + 1}. ${p}`).join('\n')}

**YOUR FIRST ACTION MUST BE:**
Use the Read tool to view each image file listed above.

---
User's request (answer this AFTER reading the images):
`;
  }
}
```

## 下一步

- [两阶段执行模式](/agent/two-phase-execution) - Planning + Execution 详解
- [Sandbox 架构](/sandbox/architecture) - 沙箱系统设计
