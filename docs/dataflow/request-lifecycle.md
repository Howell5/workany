# 请求生命周期

本章详细描述一个用户请求从输入到完成的完整流程。

## 完整流程图

```mermaid
sequenceDiagram
    participant User as 用户
    participant React as React Frontend
    participant SQLite as SQLite (Tauri)
    participant Hono as Hono API
    participant Agent as ClaudeAgent
    participant SDK as Claude Agent SDK
    participant Sandbox as Sandbox Provider

    %% 1. 用户输入
    User->>React: 输入 "写个爬虫脚本"
    React->>React: runAgent() 被调用

    %% 2. 创建任务
    React->>SQLite: createTask()
    SQLite-->>React: task created
    React->>React: setTaskId, setPhase('planning')

    %% 3. 规划阶段
    React->>Hono: POST /agent/plan {prompt}
    Hono->>Agent: plan(prompt)
    Agent->>SDK: query(PLANNING_INSTRUCTION + prompt)
    SDK-->>Agent: 规划响应
    Agent->>Agent: parsePlanningResponse()
    Agent-->>Hono: yield {type: 'plan', plan: {...}}
    Hono-->>React: SSE: plan message
    React->>React: setPlan(), setPhase('awaiting_approval')
    React->>User: 显示计划，等待确认

    %% 4. 用户批准
    User->>React: 点击"批准"
    React->>React: approvePlan() 被调用
    React->>SQLite: createMessage({type: 'plan'})
    React->>React: setPhase('executing')

    %% 5. 执行阶段
    React->>Hono: POST /agent/execute {planId, workDir}
    Hono->>Agent: execute(options)
    Agent->>SDK: query(executionPrompt, mcpServers)

    %% 6. 工具调用循环
    loop 执行任务
        SDK-->>Agent: tool_use (Write)
        Agent-->>Hono: yield tool_use
        Hono-->>React: SSE: tool_use
        React->>SQLite: createMessage({type: 'tool_use'})
        React->>React: 更新 UI

        SDK->>SDK: 执行工具
        SDK-->>Agent: tool_result
        Agent-->>Hono: yield tool_result
        Hono-->>React: SSE: tool_result
        React->>SQLite: createMessage({type: 'tool_result'})
        React->>React: extractAndSaveFiles()
    end

    %% 7. Sandbox 执行 (如果启用)
    opt Sandbox 启用
        SDK->>SDK: 调用 sandbox_run_script
        SDK->>Sandbox: POST /sandbox/run/file
        Sandbox-->>SDK: 执行结果
        SDK-->>Agent: tool_result
    end

    %% 8. 完成
    Agent-->>Hono: yield {type: 'result', cost, duration}
    Agent-->>Hono: yield {type: 'done'}
    Hono-->>React: SSE: done
    React->>SQLite: updateTask({status: 'completed'})
    React->>React: setIsRunning(false), setPhase('idle')
    React->>User: 显示完成结果
```

## 详细阶段说明

### 1. 用户输入

用户在 `TaskInput` 组件中输入任务描述：

```tsx
// src/components/home/TaskInput.tsx
function TaskInput({ onSubmit }) {
  const [value, setValue] = useState('');

  const handleSubmit = () => {
    if (value.trim()) {
      onSubmit(value);
    }
  };

  return (
    <textarea
      value={value}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          handleSubmit();
        }
      }}
    />
  );
}
```

### 2. 创建任务

`runAgent()` 被调用，创建任务记录：

```typescript
// src/shared/hooks/useAgent.ts:1434-1459
const currentTaskId = existingTaskId || Date.now().toString();
setTaskId(currentTaskId);
activeTaskIdRef.current = currentTaskId;

// 保存到数据库
const existingTask = await getTask(currentTaskId);
if (!existingTask) {
  await createTask({
    id: currentTaskId,
    session_id: sessId,
    task_index: taskIdx,
    prompt,
  });
}
```

### 3. 规划阶段

发起规划请求，获取执行计划：

```typescript
// 前端
const response = await fetch('/agent/plan', {
  method: 'POST',
  body: JSON.stringify({ prompt, modelConfig }),
});

// 后端 - ClaudeAgent.plan()
for await (const message of query({ prompt: planningPrompt, options })) {
  // 处理 SDK 响应
}

// 解析计划
const planningResult = parsePlanningResponse(fullResponse);
if (planningResult?.type === 'plan') {
  this.storePlan(planningResult.plan);
  yield { type: 'plan', plan: planningResult.plan };
}
```

### 4. 用户批准

用户审核计划后点击批准：

```typescript
// src/shared/hooks/useAgent.ts:1709-1735
const approvePlan = useCallback(async () => {
  // 切换状态
  setIsRunning(true);
  setPhase('executing');

  // 保存计划到数据库
  await createMessage({
    task_id: taskId,
    type: 'plan',
    content: JSON.stringify(plan),
  });

  // 发起执行请求
  const response = await fetch('/agent/execute', { ... });
  await processStream(response, taskId, abortController);
}, [...]);
```

### 5. 执行阶段

Agent 按计划执行任务：

```typescript
// ClaudeAgent.execute()
const executionPrompt = formatPlanForExecution(plan, workDir, sandboxOpts);

const queryOptions = {
  tools: { type: 'preset', preset: 'claude_code' },
  allowedTools: [...ALLOWED_TOOLS, 'sandbox_run_script'],
  mcpServers: { sandbox: createSandboxMcpServer() },
};

for await (const message of query({ prompt: executionPrompt, options: queryOptions })) {
  yield* this.processMessage(message, ...);
}
```

### 6. 工具调用

每个工具调用都会产生 `tool_use` 和 `tool_result` 消息：

```typescript
// 前端处理工具消息
// src/shared/hooks/useAgent.ts:1230-1289
if (data.type === 'tool_use' && data.name) {
  pendingToolUses.set(toolUseId, { name: data.name, input: data.input });
  totalToolCount++;
}

if (data.type === 'tool_result' && data.toolUseId) {
  const toolUse = pendingToolUses.get(data.toolUseId);
  if (toolUse) {
    // 提取生成的文件
    await extractAndSaveFiles(currentTaskId, toolUse.name, toolUse.input, data.output);
    pendingToolUses.delete(data.toolUseId);

    // 触发文件列表刷新
    if (['Write', 'Edit', 'Bash'].includes(toolUse.name)) {
      setFilesVersion(v => v + 1);
    }
  }

  // 更新计划进度
  completedToolCount++;
  setPlan(currentPlan => updatePlanProgress(currentPlan, completedToolCount, totalToolCount));
}
```

### 7. Sandbox 执行

如果启用了 Sandbox，脚本会在隔离环境中运行：

```typescript
// MCP Server 处理 sandbox_run_script
async (args) => {
  const response = await fetch(`${SANDBOX_API_URL}/sandbox/run/file`, {
    method: 'POST',
    body: JSON.stringify({
      filePath: args.filePath,
      workDir: args.workDir,
      provider: sandboxProvider,
    }),
  });

  const result = await response.json();
  return formatSandboxResult(result);
}
```

### 8. 完成

执行完成，更新状态：

```typescript
// 前端处理 done 消息
if (data.type === 'done') {
  updateBackgroundTaskStatus(currentTaskId, false);

  // 标记所有计划步骤为完成
  setPlan(currentPlan => ({
    ...currentPlan,
    steps: currentPlan.steps.map(step => ({ ...step, status: 'completed' })),
  }));
}

// finally 块
setIsRunning(false);
setPhase('idle');
await updateTask(taskId, { status: 'completed' });
```

## 数据持久化

整个流程中，以下数据会被持久化到 SQLite：

| 时机 | 数据 | 表 |
|------|------|-----|
| 任务创建 | 任务基本信息 | `tasks` |
| 规划完成 | 计划 JSON | `messages` (type='plan') |
| 每条消息 | 消息内容 | `messages` |
| 文件生成 | 文件信息 | `files` |
| 任务完成 | 状态、费用、时长 | `tasks` |

## 下一步

- [SSE 流式通信](/dataflow/sse-streaming) - 实时消息机制
- [状态管理](/dataflow/state-management) - React 状态详解
