# MCP 集成

WorkAny 通过 **Model Context Protocol (MCP)** 将 Sandbox 能力暴露给 Agent。

## 什么是 MCP？

MCP (Model Context Protocol) 是 Anthropic 定义的一种协议，允许 LLM 与外部工具和服务进行交互。通过 MCP，我们可以将 Sandbox 能力作为"工具"提供给 Claude Agent。

```
┌─────────────────────────────────────────────────────────────────┐
│                     Claude Agent SDK                             │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    Built-in Tools                         │  │
│  │  Read, Write, Edit, Glob, Grep, Bash, WebSearch, ...     │  │
│  └──────────────────────────────────────────────────────────┘  │
│                              +                                   │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    MCP Servers                            │  │
│  │  ┌────────────────┐  ┌────────────────┐  ┌────────────┐ │  │
│  │  │ Sandbox Server │  │ User MCP #1    │  │ User MCP #2│ │  │
│  │  │                │  │                │  │            │ │  │
│  │  │ - run_script   │  │ (custom tools) │  │            │ │  │
│  │  │ - run_command  │  │                │  │            │ │  │
│  │  └────────────────┘  └────────────────┘  └────────────┘ │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## Sandbox MCP Server

当 Sandbox 模式启用时，WorkAny 会创建一个 MCP Server 提供沙箱工具：

```typescript
// src-api/src/extensions/agent/claude/index.ts:639-867
import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';

function createSandboxMcpServer(sandboxProvider?: string) {
  const SANDBOX_API_URL = `http://localhost:${process.env.PORT || 2026}`;

  return createSdkMcpServer({
    name: 'sandbox',
    version: '1.0.0',
    tools: [
      // 运行脚本文件
      tool(
        'sandbox_run_script',
        `Run a script file in an isolated sandbox container.

IMPORTANT: The sandbox is isolated and CANNOT write files to the host filesystem.
For scripts that generate output files:
- Scripts should output results to stdout
- Use the Write tool to save output to files if needed
- Or have the script write to /tmp and then copy the result

Supported runtimes: Python (.py), Node.js (.js), TypeScript (.ts), Bash (.sh)`,
        {
          filePath: z.string().describe('Absolute path to the script file'),
          workDir: z.string().describe('Working directory for execution'),
          args: z.array(z.string()).optional().describe('Script arguments'),
          packages: z.array(z.string()).optional().describe('Packages to install'),
          timeout: z.number().optional().describe('Timeout in ms (default: 60000)'),
        },
        async (args) => {
          try {
            const response = await fetch(`${SANDBOX_API_URL}/sandbox/run/file`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                filePath: args.filePath,
                workDir: args.workDir,
                args: args.args,
                packages: args.packages,
                timeout: args.timeout,
                provider: sandboxProvider,
              }),
            });

            const result = await response.json();
            return formatSandboxResult(result);
          } catch (error) {
            return {
              content: [{ type: 'text', text: `Sandbox error: ${error.message}` }],
              isError: true,
            };
          }
        }
      ),

      // 运行命令
      tool(
        'sandbox_run_command',
        `Run a shell command in an isolated sandbox container.

Use this for one-off commands that don't need a script file.
The sandbox is isolated from the host filesystem.`,
        {
          command: z.string().describe('The command to run'),
          args: z.array(z.string()).optional().describe('Command arguments'),
          workDir: z.string().describe('Working directory'),
          timeout: z.number().optional().describe('Timeout in ms'),
        },
        async (args) => {
          try {
            const response = await fetch(`${SANDBOX_API_URL}/sandbox/exec`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                command: args.command,
                args: args.args,
                cwd: args.workDir,
                timeout: args.timeout,
                provider: sandboxProvider,
              }),
            });

            const result = await response.json();
            return formatSandboxResult(result);
          } catch (error) {
            return {
              content: [{ type: 'text', text: `Sandbox error: ${error.message}` }],
              isError: true,
            };
          }
        }
      ),
    ],
  });
}

function formatSandboxResult(result: SandboxResult) {
  let output = '';

  if (result.success) {
    output = `Script executed successfully (exit code: ${result.exitCode})\n`;
    if (result.stdout) {
      output += `--- stdout ---\n${result.stdout}\n`;
    }
    if (result.stderr) {
      output += `--- stderr ---\n${result.stderr}\n`;
    }
  } else {
    output = `Script failed (exit code: ${result.exitCode})\n`;
    if (result.error) {
      output += `Error: ${result.error}\n`;
    }
    if (result.stderr) {
      output += `--- stderr ---\n${result.stderr}\n`;
    }
  }

  output += `\nExecution time: ${result.duration}ms`;
  output += `\nRuntime: ${result.runtime || 'unknown'}`;

  return {
    content: [{ type: 'text', text: output }],
    isError: !result.success,
  };
}
```

## 在 Agent 中使用

当执行阶段启用 Sandbox 时，MCP Server 会被注入到 Agent：

```typescript
// src-api/src/extensions/agent/claude/index.ts:1470-1490
async *execute(options: ExecuteOptions): AsyncGenerator<AgentMessage> {
  // ... 省略其他代码

  const queryOptions: Options = {
    cwd: sessionCwd,
    tools: { type: 'preset', preset: 'claude_code' },
    allowedTools: ALLOWED_TOOLS,
    // ...
  };

  // 配置 MCP 服务器
  const mcpServers = { ...userMcpServers };

  if (options.sandbox?.enabled) {
    // 添加 Sandbox MCP Server
    mcpServers.sandbox = createSandboxMcpServer(options.sandbox.provider);

    // 添加 sandbox 工具到允许列表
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
  for await (const message of query({ prompt, options: queryOptions })) {
    yield* this.processMessage(message, ...);
  }
}
```

## 执行流程

当 AI 决定运行脚本时：

```mermaid
sequenceDiagram
    participant AI as Claude Agent
    participant SDK as Agent SDK
    participant MCP as Sandbox MCP
    participant API as Sandbox API
    participant Provider as Sandbox Provider

    AI->>SDK: 调用 sandbox_run_script
    SDK->>MCP: 执行工具
    MCP->>API: POST /sandbox/run/file
    API->>Provider: runScript()
    Provider->>Provider: 执行脚本
    Provider-->>API: SandboxExecResult
    API-->>MCP: JSON response
    MCP-->>SDK: MCP result
    SDK-->>AI: tool_result message
```

## 工具描述的重要性

MCP 工具的描述会被 AI 用来理解工具的用途和限制：

```typescript
tool(
  'sandbox_run_script',
  `Run a script file in an isolated sandbox container.

IMPORTANT: The sandbox is isolated and CANNOT write files to the host filesystem.
For scripts that generate output files:
- Scripts should output results to stdout
- Use the Write tool to save output to files if needed

Supported runtimes: Python (.py), Node.js (.js), TypeScript (.ts), Bash (.sh)`,
  // ...
);
```

这段描述告诉 AI：

1. 脚本在隔离环境中运行
2. 无法直接写入主机文件系统
3. 应该通过 stdout 输出结果
4. 支持哪些运行时

## 用户自定义 MCP

除了内置的 Sandbox MCP，用户还可以配置自己的 MCP 服务器：

```typescript
// src-api/src/shared/mcp/loader.ts
export async function loadMcpServers(): Promise<Record<string, McpServer>> {
  const configPath = path.join(os.homedir(), '.claude', 'settings.json');

  if (!fs.existsSync(configPath)) {
    return {};
  }

  const config = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
  const mcpServers: Record<string, McpServer> = {};

  for (const [name, serverConfig] of Object.entries(config.mcpServers || {})) {
    mcpServers[name] = await createMcpServer(serverConfig);
  }

  return mcpServers;
}
```

## 下一步

- [请求生命周期](/dataflow/request-lifecycle) - 完整请求流程
- [SSE 流式通信](/dataflow/sse-streaming) - 实时消息推送
