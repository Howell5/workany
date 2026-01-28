# Provider 实现

WorkAny 内置了多种 Sandbox Provider，各有不同的隔离级别和适用场景。

## Native Provider

`NativeProvider` 直接在主机上执行脚本，通过子进程提供基本隔离。

### 特点

- **隔离级别**：进程级 (process)
- **安全性**：较低，脚本可以访问主机文件系统
- **性能**：最快，无额外开销
- **依赖**：无，只需要对应的运行时 (Python, Node.js 等)

### 实现概要

```typescript
// src-api/src/extensions/sandbox/native.ts
export class NativeProvider implements ISandboxProvider {
  readonly type = 'native';
  readonly name = 'Native Process';

  getCapabilities(): SandboxCapabilities {
    return {
      supportsVolumeMounts: true,  // 可以访问主机文件
      supportsNetworking: true,
      isolation: 'process',
      supportedRuntimes: ['node', 'python', 'bun', 'bash', 'ruby'],
      supportsPooling: false,
    };
  }

  async runScript(
    filePath: string,
    workDir: string,
    options?: ScriptOptions
  ): Promise<SandboxExecResult> {
    const startTime = Date.now();
    const runtime = detectRuntime(filePath);
    const command = getCommand(runtime);

    // 使用 spawn 执行脚本
    const result = await new Promise<SandboxExecResult>((resolve) => {
      const child = spawn(command[0], [...command.slice(1), filePath], {
        cwd: workDir,
        env: { ...process.env, ...options?.env },
        timeout: options?.timeout || 60000,
      });

      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => { stdout += data.toString(); });
      child.stderr.on('data', (data) => { stderr += data.toString(); });

      child.on('close', (code) => {
        resolve({
          stdout,
          stderr,
          exitCode: code ?? 1,
          duration: Date.now() - startTime,
          provider: { type: 'native', name: 'Native Process', isolation: 'process' },
        });
      });
    });

    return result;
  }
}
```

### 适用场景

- 本地开发调试
- 信任的脚本执行
- 需要访问主机文件系统的任务

## Docker Provider

`DockerProvider` 在 Docker 容器中执行脚本，提供环境隔离。

### 特点

- **隔离级别**：容器级 (container)
- **安全性**：较高，容器与主机隔离
- **性能**：中等，有容器启动开销
- **依赖**：需要安装 Docker

### 实现概要

```typescript
// src-api/src/extensions/sandbox/docker.ts (概念实现)
export class DockerProvider implements ISandboxProvider {
  readonly type = 'docker';
  readonly name = 'Docker Container';

  private config: DockerProviderConfig;

  getCapabilities(): SandboxCapabilities {
    return {
      supportsVolumeMounts: true,
      supportsNetworking: true,  // 可配置
      isolation: 'container',
      supportedRuntimes: ['node', 'python', 'bun'],
      supportsPooling: true,
    };
  }

  async runScript(
    filePath: string,
    workDir: string,
    options?: ScriptOptions
  ): Promise<SandboxExecResult> {
    const startTime = Date.now();
    const runtime = detectRuntime(filePath);
    const image = this.getImageForRuntime(runtime);

    // 构建 docker run 命令
    const dockerArgs = [
      'run',
      '--rm',                          // 自动删除容器
      '-v', `${workDir}:/workspace`,   // 挂载工作目录
      '-w', '/workspace',              // 设置工作目录
      '--memory', this.config.config.memoryLimit || '512m',
      '--cpus', this.config.config.cpuLimit || '1',
      image,
      ...getCommand(runtime),
      `/workspace/${path.basename(filePath)}`,
    ];

    // 执行 docker 命令
    const result = await this.executeDocker(dockerArgs, options?.timeout);

    return {
      ...result,
      duration: Date.now() - startTime,
      provider: { type: 'docker', name: 'Docker Container', isolation: 'container' },
    };
  }

  private getImageForRuntime(runtime: string): string {
    const images = {
      node: 'node:18-alpine',
      python: 'python:3.11-slim',
      bun: 'oven/bun:latest',
    };
    return images[runtime] || this.config.config.defaultImage;
  }
}
```

### 适用场景

- 需要环境隔离的任务
- 运行不信任的脚本
- 需要特定运行环境的任务

## E2B Provider

`E2BProvider` 使用 E2B 云服务，在远程虚拟机中执行脚本。

### 特点

- **隔离级别**：虚拟机级 (vm)
- **安全性**：最高，完全隔离
- **性能**：较慢，有网络延迟
- **依赖**：需要 E2B API Key

### 实现概要

```typescript
// src-api/src/extensions/sandbox/e2b.ts (概念实现)
export class E2BProvider implements ISandboxProvider {
  readonly type = 'e2b';
  readonly name = 'E2B Cloud Sandbox';

  private config: E2BProviderConfig;

  getCapabilities(): SandboxCapabilities {
    return {
      supportsVolumeMounts: false,  // 云端沙箱不支持本地挂载
      supportsNetworking: true,
      isolation: 'vm',
      supportedRuntimes: ['node', 'python'],
      supportsPooling: true,
    };
  }

  async runScript(
    filePath: string,
    workDir: string,
    options?: ScriptOptions
  ): Promise<SandboxExecResult> {
    const startTime = Date.now();

    // 创建 E2B 沙箱实例
    const sandbox = await Sandbox.create({
      template: this.config.config.templateId,
      apiKey: this.config.config.apiKey,
    });

    try {
      // 上传脚本文件
      const scriptContent = await fs.readFile(filePath, 'utf-8');
      const remoteFile = `/home/user/${path.basename(filePath)}`;
      await sandbox.filesystem.write(remoteFile, scriptContent);

      // 执行脚本
      const runtime = detectRuntime(filePath);
      const command = getCommand(runtime).join(' ') + ' ' + remoteFile;
      const result = await sandbox.process.run(command, {
        timeout: options?.timeout || 60000,
      });

      return {
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        duration: Date.now() - startTime,
        provider: { type: 'e2b', name: 'E2B Cloud Sandbox', isolation: 'vm' },
      };
    } finally {
      await sandbox.kill();
    }
  }
}
```

### 适用场景

- 运行高风险脚本
- 需要最高安全性的任务
- 无法安装 Docker 的环境

## Provider 注册

```typescript
// src-api/src/core/sandbox/registry.ts
import { NativeProvider } from '../extensions/sandbox/native';
import { DockerProvider } from '../extensions/sandbox/docker';
import { E2BProvider } from '../extensions/sandbox/e2b';

export const sandboxRegistry = new SandboxRegistryImpl();

// 注册内置 Providers
sandboxRegistry.register('native', () => new NativeProvider());
sandboxRegistry.register('docker', (config) => new DockerProvider(config));
sandboxRegistry.register('e2b', (config) => new E2BProvider(config));
```

## 使用示例

```typescript
// 获取 Provider
const provider = sandboxRegistry.create({
  type: 'native',
  name: 'Native',
  enabled: true,
  config: {},
});

// 检查可用性
const available = await provider.isAvailable();
if (!available) {
  console.log('Provider not available');
  return;
}

// 执行脚本
const result = await provider.runScript('/path/to/script.py', '/workspace', {
  timeout: 30000,
  packages: ['requests', 'pandas'],
});

console.log('Exit code:', result.exitCode);
console.log('Output:', result.stdout);
```

## 下一步

- [MCP 集成](/sandbox/mcp-integration) - 与 Agent 的集成
- [请求生命周期](/dataflow/request-lifecycle) - 完整请求流程
