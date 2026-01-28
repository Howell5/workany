---
layout: home

hero:
  name: "WorkAny"
  text: "架构深度解析"
  tagline: 深入理解 AI Agent 桌面应用的设计与实现
  actions:
    - theme: brand
      text: 开始学习
      link: /introduction/overview
    - theme: alt
      text: 在 GitHub 上查看
      link: https://github.com/workany-ai/workany

features:
  - icon: 🏗️
    title: 三层架构
    details: Tauri + React + Hono 的桌面应用架构，前后端分离，模块化设计
  - icon: 🤖
    title: Agent 系统
    details: 可扩展的 Agent 抽象层，支持 Claude、Codex 等多种 AI Provider
  - icon: 📦
    title: Sandbox 隔离
    details: 插件化的沙箱系统，支持进程级、容器级多种隔离方式
  - icon: 🔄
    title: 两阶段执行
    details: Planning → Approval → Execution 的可控 AI 执行模式
  - icon: 📡
    title: 实时流式通信
    details: 基于 SSE 的实时消息推送，完整的工具调用可视化
  - icon: 💾
    title: 数据持久化
    details: SQLite 本地存储，支持会话历史、消息回溯、后台任务
---

## 快速导航

<div class="quick-links">

### 🎯 核心概念

- [项目概述](/introduction/overview) - 了解 WorkAny 是什么
- [整体架构](/introduction/architecture) - 三层架构设计理念
- [技术栈](/introduction/tech-stack) - 使用的技术和框架

### 🔧 深入模块

- [Agent 抽象层](/agent/abstraction) - 理解 Agent 插件化设计
- [两阶段执行](/agent/two-phase-execution) - Planning + Execution 模式
- [Sandbox 架构](/sandbox/architecture) - 代码隔离执行方案

### 📊 数据流转

- [请求生命周期](/dataflow/request-lifecycle) - 一个请求的完整旅程
- [SSE 流式通信](/dataflow/sse-streaming) - 实时消息推送机制
- [状态管理](/dataflow/state-management) - React 状态与后台任务

</div>

<style>
.quick-links {
  margin-top: 2rem;
}
.quick-links h3 {
  margin-top: 1.5rem;
  margin-bottom: 0.5rem;
}
.quick-links ul {
  list-style: none;
  padding-left: 0;
}
.quick-links li {
  margin: 0.5rem 0;
}
</style>
