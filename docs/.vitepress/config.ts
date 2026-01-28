import { defineConfig } from 'vitepress'
import { withMermaid } from 'vitepress-plugin-mermaid'

export default withMermaid(defineConfig({
  vite: {
    optimizeDeps: {
      include: ['mermaid', 'dayjs']
    }
  },

  title: 'WorkAny 架构教程',
  description: '深入理解 AI Agent 桌面应用的设计与实现',
  lang: 'zh-CN',

  head: [
    ['link', { rel: 'icon', href: '/favicon.ico' }]
  ],

  themeConfig: {
    logo: '/logo.svg',

    nav: [
      { text: '首页', link: '/' },
      { text: '快速开始', link: '/introduction/overview' },
      { text: 'GitHub', link: 'https://github.com/workany-ai/workany' }
    ],

    sidebar: [
      {
        text: '介绍',
        items: [
          { text: '项目概述', link: '/introduction/overview' },
          { text: '整体架构', link: '/introduction/architecture' },
          { text: '技术栈', link: '/introduction/tech-stack' }
        ]
      },
      {
        text: '核心模块',
        items: [
          { text: 'Tauri 桌面壳', link: '/modules/tauri-shell' },
          { text: 'React 前端', link: '/modules/react-frontend' },
          { text: 'Hono API 服务', link: '/modules/hono-api' }
        ]
      },
      {
        text: 'Agent 系统',
        items: [
          { text: 'Agent 抽象层', link: '/agent/abstraction' },
          { text: 'Claude Agent 实现', link: '/agent/claude-agent' },
          { text: '两阶段执行模式', link: '/agent/two-phase-execution' }
        ]
      },
      {
        text: 'Sandbox 系统',
        items: [
          { text: 'Sandbox 架构', link: '/sandbox/architecture' },
          { text: 'Provider 实现', link: '/sandbox/providers' },
          { text: 'MCP 集成', link: '/sandbox/mcp-integration' }
        ]
      },
      {
        text: '数据流转',
        items: [
          { text: '请求生命周期', link: '/dataflow/request-lifecycle' },
          { text: 'SSE 流式通信', link: '/dataflow/sse-streaming' },
          { text: '状态管理', link: '/dataflow/state-management' }
        ]
      },
      {
        text: '数据持久化',
        items: [
          { text: 'SQLite 数据库', link: '/persistence/sqlite' },
          { text: '会话与任务', link: '/persistence/sessions-tasks' }
        ]
      }
    ],

    socialLinks: [
      { icon: 'github', link: 'https://github.com/workany-ai/workany' }
    ],

    footer: {
      message: 'Released under the WorkAny Community License',
      copyright: 'Copyright © 2024 WorkAny'
    },

    search: {
      provider: 'local'
    },

    outline: {
      level: [2, 3],
      label: '页面导航'
    }
  },

  markdown: {
    lineNumbers: true,
    theme: {
      light: 'github-light',
      dark: 'github-dark'
    }
  },

  mermaid: {
    theme: 'default'
  }
}))
