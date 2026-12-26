# SDK Architecture Overview

本文定义 milimili Client SDK 的目标架构、已确认技术决策和当前尚未实现的能力。它服务于独立的 Stateful Client SDK，不复制既有 milimili 产品的桌面端架构，也不承担 OpenClaw 的业务、界面草稿或未读数逻辑。

## Scope and Confirmed Decisions

SDK 以 TypeScript 和 Node.js 实现，采用 ESM、pnpm 和多语言 Monorepo。TypeScript 实现在仓库根目录 `typescript/` 下，拥有独立的软件包配置、源码、测试和示例。共享协议测试数据在仓库级 `fixtures/` 中维护。

SDK 独立实现 milimili Protocol 3 和 Protocol 4，并通过统一公共 API 暴露消息、会话、资源和结构化内容能力。SDK 支持多个 Client 实例，每个实例按服务端来源、账号和设备身份隔离状态。

已确认的主要技术方向如下：

- Node.js 24 LTS 作为支持基线，需在初始化时核对实际 LTS 版本和依赖兼容性。
- TypeScript 6、ESM、Node 原生 Fetch、`socket.io-client` 4.x。
- Node `crypto` 和 `zlib` 处理协议密码学与压缩。
- Zod 负责外部输入和协议边界校验。
- Pino、Vitest、ESLint、typescript-eslint、Prettier 和 pnpm。
- SQLite 作为默认持久化存储，优先评估 `node:sqlite`。
- A2UI 只负责结构化消息、协议校验和必要的数据状态，不实现渲染器。

## System Context

```mermaid
flowchart LR
    App[Application] --> Client[MilimiliClient]
    Client --> Auth[Authentication]
    Client --> HTTP[Signed HTTP]
    Client --> RT[Socket.IO]
    Client --> Protocol[Protocol 3/4]
    Client --> Store[SQLite or Memory Store]
    Client --> Resources[Encrypted Resource Tasks]
    Client --> Events[Application Events]
    HTTP --> Backend[milimili Backend]
    RT --> Backend
    Resources --> Backend
```

应用通过 `MilimiliClient` 使用稳定的领域 API。传输、协议、凭据和存储实现隐藏在内部模块之后。SDK 不暴露 Socket.IO 实例、SQLite 连接或第三方库对象作为公共契约。

## Client State Model

认证、连接和资源状态彼此独立，Client 不使用单一枚举覆盖所有组合。

认证状态包括 `unauthenticated`、`authenticating`、`authenticated`、`sessionExpired`、`revoked` 和 `closed`。连接状态包括 `disconnected`、`connecting`、`connected`、`reconnecting`、`incompatible` 和 `closed`。资源任务状态包括 `draft`、`uploading`、`ready`、`publishing`、`published`、`downloading`、`saved`、`failed`、`expired` 和 `cancelled`。

```mermaid
stateDiagram-v2
    [*] --> created
    created --> restoring
    restoring --> unauthenticated
    restoring --> authenticated
    authenticated --> connecting
    connecting --> connected
    connecting --> incompatible
    connected --> reconnecting
    reconnecting --> connected
    connected --> sessionExpired
    authenticated --> closed
    connected --> closed
    sessionExpired --> unauthenticated
```

重新连接必须重新获取 challenge 并生成 proof。注销撤销本地认证上下文和连接，但不得删除消息历史。关闭 Client 必须取消后台任务、关闭 Socket、释放文件句柄并关闭 Store。

## Authentication and Credentials

认证模块负责登录、Session 恢复、challenge proof、`/auth/me`、`/auth/chat-key` 和撤销处理。私钥、Token、installation ID 和服务端来源按 Client 实例隔离。

`CredentialStore` 是可替换接口，至少提供读取、写入、删除和关闭操作。默认的 macOS 实现使用 Keychain。无人值守 Node.js 服务可以提供显式配置的安全持久化实现，例如受权限保护的文件或外部 secret manager。Memory CredentialStore 只支持当前进程生命周期。

SDK 不得静默从 Keychain 或其他持久化实现回退到明文文件。凭据缺失、权限错误、解密失败和存储不可用都应返回明确错误，并阻止需要凭据的操作。凭据删除后，Client 进入 `unauthenticated` 或 `revoked`，本地历史仍然保留。

## Transport and Protocol

HTTP transport 使用 Node 原生 Fetch 和 `AbortSignal`。每次请求自动获取一次性 challenge，生成 `X-Client-Proof`，并在重试时重新签名。Socket.IO transport 使用默认命名空间，握手和重连均提交新的 proof。

Protocol 模块独立于传输层，负责 Envelope 2、3、4，AAD、AES-256-GCM、gzip、有界解压、Content 校验和资源引用校验。服务端返回的 `socket_protocol` 与 SDK 支持能力必须在连接前匹配。SDK 不自动降级到不兼容协议。

## Reliable Application Consumption

服务端投递确认、SDK 本地事务提交和上层业务消费确认是三个不同阶段。

建议的最小公共接口如下：

```ts
const message = await client.messages.next({ conversationId });
const result = await client.messages.consume(message.id, async (item) => {
  await application.handle(item);
});
```

`next` 返回已经由 SDK 本地保存、但尚未标记为应用消费完成的消息。`consume` 使用持久化消费记录执行回调，并记录 `consumed` 或 `failed` 结果。重复调用已成功消费的消息返回已有结果，不重复调用业务回调。进程在回调期间退出时，重启后消息可再次交付，业务回调必须自行具备幂等能力。SDK 只保证本地消费记录和协议 ACK 的顺序，不承诺 Exactly-once 业务执行。

Memory Store 可以在当前进程内记录消费结果，但不能提供跨进程恢复、崩溃恢复或可靠 ACK 保证。SQLite Store 只有在本地事务提交成功后才发送协议 ACK，并在重启后恢复未消费消息、待发 Envelope 和处理结果。

## Persistence and Recovery

当前 SDK.3 SQLite Store 初始化版本为 1，使用 `schema_version` 表作为迁移边界。当前基础表是 `messages`，后续表扩展必须通过显式版本迁移和事务完成。SQLite Store 的目标数据还包括账户和会话、会话成员、待发消息、已处理消息、投递与回执、应用消费记录、A2UI revision、资源引用和传输任务。

接收消息、去重结果、资源引用、未读变化和消费状态必须在明确的 SQLite 事务边界内提交。发送记录必须先持久化，再发送 Socket 事件。网络失败、`pending` 或 ACK 丢失时保留原 Envelope 和幂等 ID。

Memory Store 适用于测试、短期脚本和不需要恢复的进程。它不声称具备跨进程可靠恢复，也不适合作为默认生产存储。

## Resource Lifecycle

资源采用加密暂存、按需解密和显式保存明文文件的方向。文件密钥只在任务需要时驻留内存，资源描述和密钥通过受保护的消息 Envelope 传递。任务记录保存恢复所需的密文暂存引用和远端进度，不把明文文件密钥写入日志或普通历史字段。

上传顺序是：生成资源描述和密文暂存、完成并校验全部上传、固定资源引用、固定消息 Envelope、将消息写入 outgoing、发送消息。资源未达到 `ready` 前不得固定可发布的消息 Envelope。

下载先保存消息和资源任务，再按块校验和恢复。消息 ACK 与资源 ACK 独立。临时密文、失败任务、过期资源和无引用对象由周期性清理任务回收。清理必须检查消息引用和传输任务，不能删除仍可恢复的对象。

## Public Module Boundaries

建议的 TypeScript 包结构如下：

```text
typescript/
  src/
    auth/
    conversations/
    credentials/
    errors/
    http/
    messaging/
    persistence/
    protocol/
    realtime/
    resources/
    a2ui/
    logging/
    client.ts
    index.ts
  tests/
  examples/
  package.json
  tsconfig.json
```

仓库级 `fixtures/` 存放跨语言 proof、Envelope、资源块和协议边界测试向量。公共导出只从 `typescript/src/index.ts` 发生。

## Technology Rationale

Node 24 LTS 与 ESM、原生 Fetch、原生 crypto/zlib 和 TypeScript 6 的组合减少运行时适配层。OpenClaw 运行环境核验中未发现可见的 OpenClaw 安装、标准配置目录或运行进程，因此当前只能确认 Node API 层的兼容性，不能宣称已验证具体 Channel Plugin SDK 契约。未来 Channel Plugin 只要运行在 Node 24 兼容环境并通过公共 `MilimiliClient` 使用 SDK，就不需要依赖内部传输或存储实现。

`node:sqlite` 优先于 `better-sqlite3`。它不增加第三方原生数据库驱动和单独的发行绑定，事务、预编译语句和同步数据库 API 足以覆盖 SDK 的短事务存储层。同步 API 会阻塞事件循环，因此查询和写入必须保持短小，资源加密、压缩、文件 I/O 和网络操作不得在数据库临界区执行。正式初始化时需要核对 Node 24 对 `node:sqlite` API 的稳定性、类型声明和目标平台行为。若验证发现 API 仍不足以支持迁移、并发或发行要求，才重新评估 `better-sqlite3`。

TypeScript 编译器直接负责 JavaScript 和声明文件输出。当前没有明确收益引入额外 bundler。只有在需要多格式产物、依赖内联、尺寸优化或发行兼容性处理时，才重新评估构建工具。

## Verification and Unimplemented Areas

SDK.4 已在 SDK.3 基础上增加待发状态、结果不确定记录、原始 Envelope 重试、SQLite 应用消费记录和基础恢复接口。客户端身份密钥、签名 HTTP、登录、Session 恢复、Protocol 4 能力发现、基础联系人和会话 HTTP 接口、Content/Envelope 2/3/4、AES-256-GCM、Socket.IO 连接以及 Memory/SQLite Store 均已实现。macOS Keychain 适配器已实现接口和错误边界，但尚未通过实际 Keychain 写入、读取、删除和进程重启生命周期验证。Memory Store 只支持当前进程。

Protocol 3 真实服务端互操作、Keychain 生命周期、无人值守凭据存储、资源恢复和剩余协议边界测试仍属于后续阶段验收事项。本文件不表示 SDK 已经具备完整离线调度、应用 Exactly-once 执行、资源传输或 Protocol 3/4 完整互操作能力。
