# milimili-sdk

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](https://nodejs.org/)

**A protocol-first client SDK for milimili.**

## Overview

参见 [TypeScript SDK 快速开始、配置与 API](typescript/README.md) 、[API Reference](typescript/API.md) 和 [示例](typescript/examples)。

milimili-sdk 是一个多语言 SDK Monorepo，面向需要接入 milimili 协议的客户端应用。项目强调明确的协议边界、可恢复的状态、最小公共 API 和可验证的工程行为。TypeScript 是首个语言实现，位于 `typescript/`，其他语言实现尚未开始。

SDK 不承担 OpenClaw 特有业务，也不实现界面渲染、未读数或产品草稿逻辑。

TypeScript SDK 支持认证、实时消息、持久化消费、A2UI 操作以及 Protocol 4 附件传输与恢复。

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

### Messaging Example

```ts
const alice = await MilimiliClient.create({server, dataDir: "./data/alice", credentials});
try {
  await alice.start(async () => ({ username, password }));
  const result = await alice.messages.sendText(conversationId, "hello");
  if (!result.ok) throw Error("Send rejected");
} finally {
  await alice.close();
}
```

使用 `start()` 或 `connect()` 时 SDK 在解密和本地事务保存后自动发送 `message:ack`。应用层处理需自行保证幂等。

客户端在 SQLite Store 中保存待发状态和应用消费状态。`pending`、`sending` 和 `uncertain` 记录会保留原始 UUIDv7、路由和 Envelope，重试不会重新加密。应用通过 `messages.unconsumed()` 获取未完成记录，并使用 `messages.consume(id, handler)` 显式确认。协议 ACK、本地事务提交和应用消费完成是独立状态，重复消费仍需业务处理器自行保证幂等。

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

推荐使用独占的 `dataDir` 和安全持久化凭据存储，保持相同的服务端、设备和账号。`start()` 在连接后尝试恢复待发消息和资源任务。数据库、WAL 和备份含明文文件密钥，应使用受保护目录。下载目标文件系统需支持硬链接，已有文件仅在摘要一致时复用。
