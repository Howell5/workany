# Sandbox 架构

WorkAny 的 Sandbox 系统提供隔离的代码执行环境，支持多种隔离级别。

## 设计目标

1. **安全隔离**：防止恶意代码影响主机系统
2. **可扩展性**：支持多种 Provider (Native, Docker, E2B 等)
3. **统一接口**：上层代码无需感知具体实现
4. **灵活配置**：用户可选择适合的隔离级别

## 架构图

```
┌─────────────────────────────────────────────────────────────────┐
│                    Sandbox Plugin Architecture                   │
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                  ISandboxProvider Interface               │  │
│  │  • runScript(path, cwd) → SandboxExecResult               │  │
│  │  • getCapabilities()    → SandboxCapabilities             │  │
│  │  • stop(), shutdown()   → Promise<void>                   │  │
│  └──────────────────────────────────────────────────────────┘  │
│                              △                                   │
│                              │ implements                        │
│  ┌────────────────┐  ┌────────────────┐  ┌────────────────────┐│
│  │ NativeProvider │  │ DockerProvider │  │    E2BProvider     ││
│  │                │  │                │  │                    ││
│  │ isolation:     │  │ isolation:     │  │ isolation:         ││
│  │   'process'    │  │   'container'  │  │   'vm'             ││
│  │                │  │                │  │                    ││
│  │ 直接执行进程   │  │ Docker 容器    │  │ 云端虚拟机         ││
│  └────────────────┘  └────────────────┘  └────────────────────┘│
│                                                                  │
│  ┌──────────────────────────────────────────────────────────┐  │
│  │                    Provider Registry                      │  │
│  │  register('native', nativeFactory)                        │  │
│  │  register('docker', dockerFactory)                        │  │
│  │  create({ type: 'native' })                               │  │
│  └──────────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────────┘
```

## Provider 对比

| Provider | 隔离级别 | 安全性 | 性能 | 依赖 | 适用场景 |
|----------|---------|-------|------|------|---------|
| `native` | process | ⭐⭐ | ⭐⭐⭐⭐⭐ | 无 | 日常开发 |
| `docker` | container | ⭐⭐⭐⭐ | ⭐⭐⭐ | Docker | 需要环境隔离 |
| `e2b` | vm | ⭐⭐⭐⭐⭐ | ⭐⭐ | E2B API | 最高安全要求 |

## 核心接口

### ISandboxProvider

```typescript
// src-api/src/core/sandbox/types.ts:165-214
export interface ISandboxProvider {
  /** Provider 类型标识 */
  readonly type: SandboxProviderType;
  /** 人类可读名称 */
  readonly name: string;

  /**
   * 检查 Provider 是否可用
   */
  isAvailable(): Promise<boolean>;

  /**
   * 初始化 Provider
   */
  init(config?: Record<string, unknown>): Promise<void>;

  /**
   * 运行脚本文件
   */
  runScript(
    filePath: string,
    workDir: string,
    options?: ScriptOptions
  ): Promise<SandboxExecResult>;

  /**
   * 停止 Provider
   */
  stop(): Promise<void>;

  /**
   * 关闭 Provider
   */
  shutdown(): Promise<void>;

  /**
   * 获取 Provider 能力
   */
  getCapabilities(): SandboxCapabilities;

  /**
   * 设置卷挂载 (可选)
   */
  setVolumes?(volumes: VolumeMount[]): void;
}
```

### SandboxCapabilities

```typescript
// src-api/src/core/sandbox/types.ts:31-42
export interface SandboxCapabilities {
  /** 是否支持卷挂载 */
  supportsVolumeMounts: boolean;
  /** 是否支持网络访问 */
  supportsNetworking: boolean;
  /** 隔离级别 */
  isolation: 'vm' | 'container' | 'process' | 'none';
  /** 支持的运行时 */
  supportedRuntimes: string[];  // ["node", "python", "bun"]
  /** 是否支持实例池 */
  supportsPooling: boolean;
}
```

### SandboxExecResult

```typescript
// src-api/src/core/sandbox/types.ts:63-78
export interface SandboxExecResult {
  /** 标准输出 */
  stdout: string;
  /** 标准错误 */
  stderr: string;
  /** 退出码 */
  exitCode: number;
  /** 执行时长 (毫秒) */
  duration: number;
  /** 执行的 Provider 信息 */
  provider?: {
    type: SandboxProviderType;
    name: string;
    isolation: 'vm' | 'container' | 'process' | 'none';
  };
}
```

## 运行时检测

根据文件扩展名检测运行时：

```typescript
// src-api/src/extensions/sandbox/native.ts
function detectRuntime(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  switch (ext) {
    case '.py': return 'python';
    case '.js': return 'node';
    case '.ts': return 'tsx';
    case '.sh': return 'bash';
    case '.rb': return 'ruby';
    default: return 'unknown';
  }
}

function getCommand(runtime: string): string[] {
  switch (runtime) {
    case 'python': return ['python3'];
    case 'node': return ['node'];
    case 'tsx': return ['npx', 'tsx'];
    case 'bash': return ['bash'];
    case 'ruby': return ['ruby'];
    default: throw new Error(`Unsupported runtime: ${runtime}`);
  }
}
```

## 用户配置

用户可以在设置中选择 Sandbox Provider：

```typescript
// 前端设置
interface SandboxSettings {
  enabled: boolean;
  provider: 'native' | 'docker' | 'e2b';
  defaultTimeout: number;
}

// 传递给 API
const sandboxConfig = {
  enabled: settings.sandboxEnabled,
  provider: settings.defaultSandboxProvider,
};
```

## 下一步

- [Provider 实现](/sandbox/providers) - 各 Provider 实现详解
- [MCP 集成](/sandbox/mcp-integration) - 与 Agent 的集成
