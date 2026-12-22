# milimili-sdk

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](https://nodejs.org/)

**A protocol-first client SDK for milimili.**

## Overview

milimili-sdk 是一个多语言 SDK Monorepo，面向需要接入 milimili 协议的客户端应用。项目强调明确的协议边界、可恢复的状态、最小公共 API 和可验证的工程行为。TypeScript 是首个语言实现，位于 `typescript/`，其他语言实现尚未开始。

SDK 不承担 OpenClaw 特有业务，也不实现界面渲染、未读数或产品草稿逻辑。

当前状态是 SDK.2。客户端身份密钥、Memory CredentialStore、macOS Keychain 适配器、登录与 Session 恢复、签名 HTTP、Protocol 4 能力发现、联系人和基础会话操作已经实现。SQLite Store、Socket.IO 通信、消息 Envelope、可靠投递和资源传输尚未实现。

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

当前包导出配置校验、错误模型、日志工具、设备密钥、CredentialStore、认证客户端、签名 HTTP、服务端能力和基础联系人/会话接口。

macOS Keychain 适配器已实现安全边界，但尚未通过实际 Keychain 生命周期验证。Memory CredentialStore 只支持当前进程，不提供跨进程恢复。使用同一 CredentialStore 创建新 Client 可以恢复已保存的 Session，不能据此推断跨进程持久化能力。

## Documentation

- [Architecture Overview](docs/architecture/overview.md)
- [Coding Standards](docs/engineering/coding-standards.md)
- [Project Structure](docs/engineering/project-structure.md)
- [Testing Standards](docs/engineering/testing.md)

## License

Apache-2.0. See [LICENSE](LICENSE).

Copyright 2026 LisaQueen.

Third-party attribution summary: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
