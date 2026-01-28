# SSE 流式通信

WorkAny 使用 **Server-Sent Events (SSE)** 实现前后端的实时通信。

## 为什么选择 SSE？

| 技术 | 方向 | 复杂度 | 适用场景 |
|------|------|-------|---------|
| SSE | 服务端 → 客户端 | 低 | 实时推送、进度更新 |
| WebSocket | 双向 | 中 | 聊天、协作编辑 |
| Polling | 客户端 → 服务端 | 低 | 简单查询 |

WorkAny 的场景是**服务端向客户端推送执行进度**，SSE 是最合适的选择：

- 原生 HTTP，无需额外协议
- 自动重连
- 简单的 `text/event-stream` 格式

## 消息格式

SSE 消息格式很简单：

```
data: {"type": "session", "sessionId": "abc123"}

data: {"type": "text", "content": "我来帮你写脚本..."}

data: {"type": "tool_use", "name": "Write", "id": "t1", "input": {...}}

data: {"type": "tool_result", "toolUseId": "t1", "output": "Success"}

data: {"type": "done"}

```

每条消息以 `data: ` 开头，JSON 格式，空行分隔。

## 后端实现

### 创建 SSE 流

```typescript
// src-api/src/app/api/agent.ts:18-38
function createSSEStream(generator: AsyncGenerator<unknown>) {
  const encoder = new TextEncoder();

  return new ReadableStream({
    async start(controller) {
      try {
        // 从 AsyncGenerator 读取消息
        for await (const message of generator) {
          // 格式化为 SSE
          const data = `data: ${JSON.stringify(message)}\n\n`;
          controller.enqueue(encoder.encode(data));
        }
      } catch (error) {
        // 错误也作为 SSE 消息发送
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
```

### SSE 响应头

```typescript
// src-api/src/app/api/agent.ts:40-45
const SSE_HEADERS = {
  'Content-Type': 'text/event-stream',
  'Cache-Control': 'no-cache, no-transform',
  'Connection': 'keep-alive',
  'X-Accel-Buffering': 'no',  // 禁用 nginx 缓冲
};

// 使用
return new Response(readable, { headers: SSE_HEADERS });
```

### API 端点

```typescript
// src-api/src/app/api/agent.ts:60-85
agent.post('/plan', async (c) => {
  const body = await c.req.json<AgentRequest>();
  const session = createSession('plan');

  // 创建 SSE 流，包装 AsyncGenerator
  const readable = createSSEStream(
    runPlanningPhase(body.prompt, session, body.modelConfig)
  );

  return new Response(readable, { headers: SSE_HEADERS });
});
```

## 前端实现

### 读取 SSE 流

```typescript
// src/shared/hooks/useAgent.ts:1142-1379
const processStream = useCallback(async (
  response: Response,
  currentTaskId: string,
  _abortController: AbortController
) => {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('No response body');

  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    // 解码并累积到 buffer
    buffer += decoder.decode(value, { stream: true });

    // 按行分割
    const lines = buffer.split('\n');
    buffer = lines.pop() || '';  // 保留不完整的行

    for (const line of lines) {
      if (line.startsWith('data: ')) {
        try {
          // 解析 JSON
          const data = JSON.parse(line.slice(6)) as AgentMessage;
          // 处理消息...
        } catch {
          // 忽略解析错误
        }
      }
    }
  }
}, []);
```

### 处理不同类型消息

```typescript
// src/shared/hooks/useAgent.ts:1183-1375
// 会话信息
if (data.type === 'session') {
  sessionIdRef.current = data.sessionId || null;
}

// 完成信号
if (data.type === 'done') {
  updateBackgroundTaskStatus(currentTaskId, false);
  // 标记所有计划步骤为完成
  setPlan(currentPlan => markAllStepsCompleted(currentPlan));
}

// 权限请求
if (data.type === 'permission_request') {
  setPendingPermission(data.permission);
  setMessages(prev => [...prev, data]);
}

// 常规消息
setMessages(prev => [...prev, data]);

// 提取文件
if (data.type === 'text' && data.content) {
  await extractFilesFromText(currentTaskId, data.content);
}

// 保存到数据库
await createMessage({
  task_id: currentTaskId,
  type: data.type,
  content: data.content,
  tool_name: data.name,
  tool_input: data.input ? JSON.stringify(data.input) : undefined,
  tool_output: data.output,
  tool_use_id: data.toolUseId,
});
```

### 取消请求

使用 AbortController 取消 SSE 流：

```typescript
// 创建 AbortController
const abortController = new AbortController();
abortControllerRef.current = abortController;

// 发起请求时传入 signal
const response = await fetch('/agent/plan', {
  method: 'POST',
  body: JSON.stringify({ prompt }),
  signal: abortController.signal,
});

// 取消请求
const stopAgent = useCallback(async () => {
  if (abortControllerRef.current) {
    abortControllerRef.current.abort();
  }

  // 通知后端停止
  if (sessionIdRef.current) {
    await fetch(`/agent/stop/${sessionIdRef.current}`, { method: 'POST' });
  }

  setIsRunning(false);
}, []);
```

## 消息类型一览

| 类型 | 用途 | 关键字段 |
|------|------|---------|
| `session` | 会话信息 | `sessionId` |
| `text` | 文本内容 | `content` |
| `tool_use` | 工具调用 | `name`, `id`, `input` |
| `tool_result` | 工具结果 | `toolUseId`, `output` |
| `plan` | 执行计划 | `plan` |
| `direct_answer` | 直接回答 | `content` |
| `result` | 执行结果 | `cost`, `duration` |
| `error` | 错误信息 | `message` |
| `done` | 完成信号 | - |
| `permission_request` | 权限请求 | `permission` |

## 重连机制

如果连接中断，可以通过轮询数据库恢复：

```typescript
// src/shared/hooks/useAgent.ts:922-1028
// 后台任务恢复时启动轮询
if (isRestoringFromBackground) {
  refreshIntervalRef.current = setInterval(async () => {
    // 从数据库刷新消息
    const dbMessages = await getMessagesByTaskId(pollingTaskId);
    setMessages(convertDbMessages(dbMessages));

    // 检查是否完成
    const taskStatus = await getTask(pollingTaskId);
    if (['completed', 'error', 'stopped'].includes(taskStatus.status)) {
      clearInterval(refreshIntervalRef.current);
      setIsRunning(false);
    }
  }, 1000);
}
```

## 下一步

- [状态管理](/dataflow/state-management) - React 状态详解
- [数据持久化](/persistence/sqlite) - SQLite 存储
