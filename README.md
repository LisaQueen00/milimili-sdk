# milimili-sdk

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](https://nodejs.org/)

**A protocol-first client SDK for milimili.**

## Overview

milimili-sdk 是一个多语言 SDK Monorepo，面向需要接入 milimili 协议的客户端应用。项目强调明确的协议边界、可恢复的状态、最小公共 API 和可验证的工程行为。TypeScript 是首个语言实现，位于 `typescript/`，其他语言实现尚未开始。

SDK 不承担 OpenClaw 特有业务，也不实现界面渲染、未读数或产品草稿逻辑。

当前状态是 SDK.3。客户端身份密钥、登录与 Session 恢复、签名 HTTP、Protocol 4 能力发现、联系人和会话操作、Content/Envelope 2/3/4、AES-256-GCM、Socket.IO 连接、Memory/SQLite Store 以及基础文本消息收发已经实现。完整重试调度、应用层消费、资源传输、A2UI 和 Protocol 3 真实互操作尚未实现。

## Repository Structure

`typescript/` 是首个独立 TypeScript 包。共享协议 fixtures 放在仓库级 `fixtures/`。架构与工程规范位于 `docs/`。

## Development Commands

```bash
pnpm install
pnpm check
pnpm lint
pnpm format
pnpm test
pnpm build
```

Node.js 24 verification should use a container-only project copy so Linux dependencies and `dist/` never replace the macOS working tree:

```bash
docker run --rm -v "$PWD":/source -w /source node:24 bash -lc \
  'rm -rf /tmp/sdk24 && cp -R /source /tmp/sdk24 && \
   rm -rf /tmp/sdk24/node_modules /tmp/sdk24/typescript/node_modules /tmp/sdk24/typescript/dist && \
   cd /tmp/sdk24 && corepack enable && pnpm install --frozen-lockfile && \
   pnpm check && pnpm lint && pnpm format && pnpm test && pnpm build'
```

当前包导出配置校验、错误模型、日志工具、设备密钥、CredentialStore、认证客户端、签名 HTTP、服务端能力、联系人/会话接口、消息协议、实时连接和基础消息 API。

macOS Keychain 适配器已实现安全边界，但尚未通过实际 Keychain 生命周期验证。Memory CredentialStore 只支持当前进程，不提供跨进程恢复。使用同一 CredentialStore 创建新 Client 可以恢复已保存的 Session，不能据此推断跨进程持久化能力。

### Messaging Example

```ts
const alice = await MilimiliClient.create(config, aliceCredentials, new SQLiteStore("alice.sqlite"));
await alice.auth.login({ username, password });
const capabilities = await alice.capabilities();
await alice.realtime.connect(capabilities.socketProtocol);
const result = await alice.messages.sendText(conversationId, "hello");
```

接收端应在 `conversation:event` 事件中完成 Envelope 解密和本地事务保存后，再发送 `message:ack`。SDK.3 不承诺应用层 Exactly-once 执行。

SDK.4 在 SQLite Store 中保存待发状态和应用消费状态。`pending`、`sending` 和 `uncertain` 记录会保留原始 UUIDv7、路由和 Envelope，重试不会重新加密。应用通过 `messages.unconsumed()` 获取未完成记录，并使用 `messages.consume(id, handler)` 显式确认。协议 ACK、本地事务提交和应用消费完成是独立状态，重复消费仍需业务处理器自行保证幂等。

## Documentation

- [Architecture Overview](docs/architecture/overview.md)
- [Coding Standards](docs/engineering/coding-standards.md)
- [Project Structure](docs/engineering/project-structure.md)
- [Testing Standards](docs/engineering/testing.md)

## License

Apache-2.0. See [LICENSE](LICENSE).

Copyright 2026 LisaQueen.

Third-party attribution summary: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
