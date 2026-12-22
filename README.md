# milimili-sdk

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.x-3178C6.svg)](https://www.typescriptlang.org/)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24-339933.svg)](https://nodejs.org/)

**A protocol-first client SDK for milimili.**

## Overview

milimili-sdk 是一个多语言 SDK Monorepo，面向需要接入 milimili 协议的客户端应用。项目强调明确的协议边界、可恢复的状态、最小公共 API 和可验证的工程行为。TypeScript 是首个语言实现，位于 `typescript/`，其他语言实现尚未开始。

SDK 不承担 OpenClaw 特有业务，也不实现界面渲染、未读数或产品草稿逻辑。

当前状态是 SDK.1 工程基础。认证、SQLite Store、Socket.IO 通信、消息协议和资源传输尚未实现。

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

当前包只导出配置校验、错误模型、日志工具和 Memory CredentialStore。

## Documentation

- [Architecture Overview](docs/architecture/overview.md)
- [Coding Standards](docs/engineering/coding-standards.md)
- [Project Structure](docs/engineering/project-structure.md)
- [Testing Standards](docs/engineering/testing.md)

## License

Apache-2.0. See [LICENSE](LICENSE).

Copyright 2026 LisaQueen.

Third-party attribution summary: [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
