# milimili-sdk

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](https://nodejs.org/)

**A protocol-first client SDK for milimili.**

## Overview

milimili-sdk 是一个多语言 SDK Monorepo，面向需要接入 milimili 协议的客户端应用。项目强调明确的协议边界、可恢复的状态、最小公共 API 和可验证的工程行为。TypeScript 是首个语言实现，位于 `typescript/`，其他语言实现尚未开始。

SDK 不承担 OpenClaw 特有业务，也不实现界面渲染、未读数或产品草稿逻辑。

TypeScript SDK 已支持认证、实时消息、持久化消费以及 Protocol 4 附件传输与恢复。Protocol 3 真实互操作仍待验证。

## Repository Structure

`typescript/` 是首个独立 TypeScript 包。资源协议向量位于 `typescript/tests/resources.test.ts`。架构与工程规范位于 `docs/`。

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
tar --exclude=node_modules --exclude=dist -cf - package.json pnpm-lock.yaml pnpm-workspace.yaml typescript |
  docker run --rm -i -w /sdk node:24.24.0 bash -ec '
    tar xf -
    corepack enable
    pnpm install --frozen-lockfile
    pnpm check && pnpm lint && pnpm format && pnpm test && pnpm build
  '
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

## Resource Transfers

Protocol 4 attachments are exposed through `ResourceTransferClient` and `MessagingClient.sendAttachments`.

```ts
const chunkSize = (await client.capabilities()).resourceLimits?.chunk_size;
if (!chunkSize) throw new Error("Resource transfers unavailable");
const descriptor = await client.resources.upload(filePath, "photo.jpg", "image/jpeg", chunkSize);
await client.messages.sendAttachments(conversationId, {
  version: 1, operation: "message.create", type: "text", content: "photo", attachments: [descriptor],
});
```

Uploads retain encrypted staging blocks until the server reports completion. Recovery queries the server's confirmed byte offset and replays the original ciphertext. Downloads authenticate each block, verify the complete SHA-256 digest, persist the plaintext, and only then send the independent resource ACK. A failed ACK leaves the completed file and task state available for retry.

跨进程恢复需显式传入 `new SQLiteStore(path)`，复用设备私钥、installationId、服务端和账号，登录后执行 `await client.resources.recoverPending()`。省略 Store 会使用进程内存。每个身份独占数据库和凭据命名空间。数据库、WAL 和备份含明文文件密钥，应使用受保护目录。下载目标文件系统需支持硬链接，已有文件仅在摘要一致时复用。

构建后，在已启用 Protocol 4 资源的本机开发 Backend 上设置环境变量 `MILIMILI_ALICE_PASSWORD` 和 `MILIMILI_BOB_PASSWORD`，执行 `node scripts/sdk5-resources.mjs` 或 `node scripts/sdk5-fault-injection.mjs`。故障测试在独立临时目录保存设备身份与 SQLite 数据，通过 IPC 在目标 HTTP 请求前终止子进程。
