# 项目概述

## 什么是 WorkAny

**WorkAny** 是一个桌面 AI Agent 应用，允许用户通过自然语言执行复杂任务。它将 AI 的能力从简单的问答扩展到实际的任务执行——写代码、生成文档、操作文件系统等。

```
用户: "帮我写一个 Python 脚本，爬取豆瓣电影 Top 250"

WorkAny:
1. 📋 分析任务，生成执行计划
2. ✅ 等待用户确认计划
3. 📝 创建 Python 脚本文件
4. 🔧 安装必要的依赖
5. 🚀 在沙箱中运行脚本
6. 📊 返回执行结果
```

## 核心特性

### 1. 两阶段执行模式

WorkAny 采用 **Planning → Approval → Execution** 的可控执行模式：

- **规划阶段**：AI 分析任务，生成结构化执行计划
- **确认阶段**：用户审核计划，决定是否执行
- **执行阶段**：AI 按计划执行，实时展示进度

这种设计让用户对 AI 行为保持控制，避免 AI "失控"执行危险操作。

### 2. 插件化架构

WorkAny 的 Agent 和 Sandbox 系统都采用插件化设计：

```typescript
// Agent 插件注册
agentRegistry.register('claude', claudePlugin);
agentRegistry.register('codex', codexPlugin);

// Sandbox 插件注册
sandboxRegistry.register('native', nativeProvider);
sandboxRegistry.register('docker', dockerProvider);
```

### 3. 沙箱隔离执行

脚本执行支持多种隔离级别：

| Provider | 隔离级别 | 适用场景 |
|----------|---------|---------|
| `native` | 进程级 | 日常开发，快速执行 |
| `docker` | 容器级 | 需要环境隔离 |
| `e2b` | VM级 | 最高安全要求 |

### 4. 实时流式反馈

通过 SSE (Server-Sent Events) 实时推送执行进度：

```
┌─────────────────────────────────────┐
│  正在执行: 创建 Python 脚本文件      │
│  ████████████░░░░░░░░ 60%           │
│                                      │
│  📝 Write tool: crawler.py           │
│  ✅ 文件创建成功                      │
└─────────────────────────────────────┘
```

## 项目结构

```
workany/
├── src/                    # React 前端
│   ├── app/               # 应用入口和路由
│   ├── components/        # UI 组件
│   └── shared/            # 共享逻辑 (hooks, db, utils)
│
├── src-api/               # Hono API 后端
│   ├── app/api/          # API 路由
│   ├── core/             # 核心抽象 (agent, sandbox)
│   ├── extensions/       # 插件实现
│   └── shared/           # 共享服务
│
├── src-tauri/            # Tauri 桌面壳
│   └── src/              # Rust 代码
│
└── tutorials/            # 教程文档 (你正在阅读的)
```

## 下一步

- [整体架构](/introduction/architecture) - 理解三层架构设计
- [技术栈](/introduction/tech-stack) - 了解使用的技术框架
