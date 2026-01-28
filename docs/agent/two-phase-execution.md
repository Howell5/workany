# 两阶段执行模式

WorkAny 采用 **Planning → Approval → Execution** 的两阶段执行模式，让用户对 AI 行为保持控制。

## 为什么需要两阶段？

传统的 AI Agent 执行模式是"一键执行"：

```
用户: "删除所有临时文件"
AI: (直接执行) rm -rf /tmp/*  ← 危险！
```

两阶段模式增加了审批环节：

```
用户: "删除所有临时文件"
AI: 计划如下：
    1. 列出 /tmp 下的文件
    2. 过滤出临时文件
    3. 删除匹配的文件
    确认执行？ [Yes/No]
用户: Yes
AI: (按计划执行)
```

## 执行流程

```mermaid
sequenceDiagram
    participant User as 用户
    participant Frontend as React Frontend
    participant API as Hono API
    participant Agent as ClaudeAgent

    User->>Frontend: 输入任务
    Frontend->>API: POST /agent/plan
    API->>Agent: plan(prompt)
    Agent-->>API: SSE: text, plan
    API-->>Frontend: SSE stream
    Frontend->>User: 显示计划

    alt 用户批准
        User->>Frontend: 点击"批准"
        Frontend->>API: POST /agent/execute
        API->>Agent: execute(planId)
        Agent-->>API: SSE: tool_use, tool_result
        API-->>Frontend: SSE stream
        Frontend->>User: 显示执行进度
    else 用户拒绝
        User->>Frontend: 点击"拒绝"
        Frontend->>Frontend: 清除计划
    end
```

## Phase 1: 规划阶段

### 请求流程

```typescript
// 前端发起规划请求
// src/shared/hooks/useAgent.ts:1565-1578
const response = await fetch('/agent/plan', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({
    prompt,
    modelConfig,
  }),
});
```

### 后端处理

```typescript
// API 端点
// src-api/src/app/api/agent.ts:60-85
agent.post('/plan', async (c) => {
  const body = await c.req.json<AgentRequest>();
  const session = createSession('plan');

  const readable = createSSEStream(
    runPlanningPhase(body.prompt, session, body.modelConfig)
  );

  return new Response(readable, { headers: SSE_HEADERS });
});
```

### 规划指令

AI 收到的是增强后的 prompt，引导它输出结构化结果：

```typescript
// src-api/src/core/agent/base.ts:206-305
const planningPrompt = PLANNING_INSTRUCTION + userPrompt;

// PLANNING_INSTRUCTION 要求 AI 判断：
// - 简单问题 → 返回 direct_answer
// - 复杂任务 → 返回 plan
```

### 响应解析

```typescript
// src-api/src/core/agent/base.ts:308-382
function parsePlanningResponse(response: string): PlanningResult | null {
  // 尝试提取 JSON
  const jsonMatch = response.match(/```json\s*([\s\S]*?)\s*```/);
  if (!jsonMatch) return null;

  const parsed = JSON.parse(jsonMatch[1]);

  if (parsed.type === 'direct_answer') {
    return { type: 'direct_answer', answer: parsed.answer };
  }

  if (parsed.type === 'plan') {
    return {
      type: 'plan',
      plan: {
        id: nanoid(),
        goal: parsed.goal,
        steps: parsed.steps.map((s: StepInput, index: number) => ({
          id: s.id || String(index + 1),
          description: s.description,
          status: 'pending',
        })),
        notes: parsed.notes,
        createdAt: new Date(),
      },
    };
  }

  return null;
}
```

### 前端状态更新

```typescript
// src/shared/hooks/useAgent.ts:1640-1658
for (const line of lines) {
  if (line.startsWith('data: ')) {
    const data = JSON.parse(line.slice(6));

    if (data.type === 'direct_answer' && data.content) {
      // 简单问题，直接显示答案
      setMessages(prev => [...prev, { type: 'text', content: data.content }]);
      setPhase('idle');
    } else if (data.type === 'plan' && data.plan) {
      // 复杂任务，等待用户批准
      setPlan(data.plan);
      setPhase('awaiting_approval');
      setMessages(prev => [...prev, data]);
    }
  }
}
```

## Phase 2: 执行阶段

### 用户批准

```typescript
// 前端调用 approvePlan()
// src/shared/hooks/useAgent.ts:1709-1777
const approvePlan = useCallback(async () => {
  if (!plan || !taskId || phase !== 'awaiting_approval') return;

  setIsRunning(true);
  setPhase('executing');

  // 保存计划到数据库
  await createMessage({
    task_id: taskId,
    type: 'plan',
    content: JSON.stringify(plan),
  });

  // 发起执行请求
  const response = await fetch('/agent/execute', {
    method: 'POST',
    body: JSON.stringify({
      planId: plan.id,
      prompt: initialPrompt,
      workDir: sessionFolder,
      taskId,
      modelConfig: getModelConfig(),
      sandboxConfig: getSandboxConfig(),
    }),
  });

  await processStream(response, taskId, abortController);
}, [plan, taskId, phase, ...]);
```

### 后端处理

```typescript
// API 端点
// src-api/src/app/api/agent.ts:87-118
agent.post('/execute', async (c) => {
  const body = await c.req.json();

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
```

### 执行 Prompt

```typescript
// src-api/src/core/agent/base.ts:517-542
function formatPlanForExecution(plan, workDir, sandbox) {
  const stepsText = plan.steps
    .map((step, index) => `${index + 1}. ${step.description}`)
    .join('\n');

  return `You are executing a pre-approved plan.
${getWorkspaceInstruction(workDir, sandbox)}

Goal: ${plan.goal}

Steps:
${stepsText}

${plan.notes ? `Notes: ${plan.notes}` : ''}

Now execute this plan. You have full permissions.`;
}
```

### 工作目录指令

```typescript
// src-api/src/core/agent/base.ts:491-514
function getWorkspaceInstruction(workDir, sandbox) {
  const baseInstruction = `
CRITICAL INSTRUCTION - READ CAREFULLY:
Working Directory: ${workDir}

⚠️ ALL file operations MUST be in this directory.
Use ABSOLUTE paths starting with: ${workDir}

Rules:
1. Create files: ${workDir}/filename.ext
2. Read files: ${workDir}/filename.ext
3. NEVER use paths outside this directory
`;

  if (sandbox?.enabled) {
    return baseInstruction + `
🔒 SANDBOX MODE ENABLED
Scripts run in isolated container.
Use sandbox_run_script for execution.
`;
  }

  return baseInstruction;
}
```

## 进度跟踪

执行过程中，前端实时更新计划步骤状态：

```typescript
// src/shared/hooks/useAgent.ts:1306-1334
// 当收到 tool_result 时更新进度
if (data.type === 'tool_result' && data.toolUseId) {
  completedToolCount++;

  setPlan((currentPlan) => {
    if (!currentPlan) return currentPlan;

    const stepCount = currentPlan.steps.length;
    // 根据工具完成数估算步骤进度
    const progressRatio = completedToolCount / Math.max(totalToolCount, stepCount * 2);
    const completedSteps = Math.min(
      Math.floor(progressRatio * stepCount),
      stepCount - 1  // 保留至少一个步骤为 in_progress
    );

    return {
      ...currentPlan,
      steps: currentPlan.steps.map((step, index) => {
        if (index < completedSteps) {
          return { ...step, status: 'completed' };
        } else if (index === completedSteps) {
          return { ...step, status: 'in_progress' };
        }
        return { ...step, status: 'pending' };
      }),
    };
  });
}
```

## 特殊情况

### 直接执行模式

某些情况会跳过规划，直接执行：

1. **图片附件**：需要先分析图片才能规划
2. **继续对话**：已有上下文的后续消息

```typescript
// src/shared/hooks/useAgent.ts:1488-1561
if (hasImages) {
  console.log('[useAgent] Images attached, using direct execution');
  setPhase('executing');

  const response = await fetch('/agent', {
    method: 'POST',
    body: JSON.stringify({
      prompt,
      workDir,
      images,
      // ...
    }),
  });

  await processStream(response, currentTaskId, abortController);
  return currentTaskId;
}
```

### 用户拒绝计划

```typescript
// src/shared/hooks/useAgent.ts:1885-1889
const rejectPlan = useCallback(() => {
  setPlan(null);
  setPhase('idle');
  setMessages(prev => [...prev, { type: 'text', content: '计划已取消。' }]);
}, []);
```

## 下一步

- [Sandbox 架构](/sandbox/architecture) - 沙箱系统设计
- [SSE 流式通信](/dataflow/sse-streaming) - 实时消息推送
