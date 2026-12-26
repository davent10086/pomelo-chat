# Pomelo Chat

Pomelo Chat 是一个支持浏览器和 Electron 桌面的即时通讯项目，包含单聊、群聊、附件传输、音视频通话和 AI 助手。

![桌面聊天窗口与 AI 助手侧栏](docs/images/desktop-ui.png)

截图使用演示会话和模拟 AI 回复，不代表真实模型效果。

## 已实现的功能

- **账号与联系人**：注册、登录、资料和密码管理、好友分组、建群与邀请成员。
- **聊天**：实时消息、历史搜索与定位、未读数、私聊已读回执；文字引用、文字转发、撤回自己两分钟内的消息和本地隐藏。
- **会话管理**：置顶、免打扰、标为已读和系统消息提醒。偏好保存在当前设备，按服务器和账号隔离。
- **附件**：分片上传、鉴权下载、聊天文件分页浏览；支持拖拽发送，一次最多 10 个文件，默认单文件上限 100 MiB，不支持文件夹。
- **音视频**：通过 LiveKit 提供语音和视频通话，需要单独运行 LiveKit 服务。
- **AI 助手**：流式问答、聊天总结、回复建议、个人待办和按用户隔离的记忆；发消息、保存待办和记忆写入需用户确认。
- **会话回顾**：按日期整理讨论、决定、问题和行动事项，附原消息引用；支持分段继续回顾、追问和起草回复。附件内容不参与解析，覆盖不完整时会提示。
- **桌面端**：聊天主窗口和助手侧栏、服务器地址配置、记住登录、草稿与待发队列恢复。侧栏支持消息草稿确认发送。

AI 草稿需要选择收件人、核对正文后确认发送；修改收件人或正文后必须重新核对。回顾和回复建议不会自动发送消息或保存任务，模型结论仍需结合引用核对。

## 技术结构

前端使用 React 18、TypeScript、Vite 和 Ant Design；桌面端使用 Electron。后端是 Express / TypeScript 模块化单体，使用 PostgreSQL、Prisma 和 Redis，通过 HTTP、WebSocket 和 SSE 与客户端通信。AI 使用 LangChain 和模型兼容接口，并支持受权限控制的 MCP 工具。

消息先持久化到 PostgreSQL，再由 Outbox 后台投递；客户端按消息 ID 合并，并通过历史记录补齐断线期间的消息。待发送消息保存在 IndexedDB，重试沿用原消息标识。系统包含限流和过载保护，这些机制不代表消息永不失败或可无限重试。

```text
client/          网页、聊天状态和助手界面
desktop/         Electron 主进程、预加载与打包脚本
server/src/      后端模块、数据库访问和后台任务
server/prisma/   Prisma 模型
tests/           测试与统一运行器
deploy/          反向代理配置
```

后端分为 identity、social、messaging、files、rtc、assistant、realtime 七个模块，详见 [后端架构](server/ARCHITECTURE.md)。业务接口前缀为 `/api/chat/v1`。

## 本地运行

准备 Node.js（20.19+ 的 20 系列、22.12+ 的 22 系列，或 24+）、pnpm 10、PostgreSQL 18 和 Redis。先创建数据库，后端启动时执行表结构迁移，不自动创建数据库。

在项目根目录执行（PowerShell）：

```powershell
# 已有 .env 时不要覆盖，直接修改配置
Copy-Item server/.env.example server/.env
Copy-Item client/.env.example client/.env
corepack enable
pnpm install --frozen-lockfile
```

修改 `server/.env` 中的数据库连接、Redis 和 `JWT_SECRET`（至少 16 字符，替换示例值）。前后端默认端口为 5173 和 3000，前端连接配置见 `client/.env`。

```powershell
# 在两个终端分别运行
pnpm dev:server
pnpm dev:client
```

浏览器访问 `http://localhost:5173`。

AI 功能需要在 **服务端** 设置 `AI_API_KEY`、`AI_BASE_URL` 和 `AI_MODEL`，默认接口为阿里云百炼北京地域。聊天、工具调用、会话回顾、文件问答和 OCR 统一使用 `qwen4-max`，默认关闭深度思考以降低交互延迟。更换模型时请确认支持图片输入、工具调用和结构化输出。不要将模型密钥放进前端。

### 会话回顾与文件问答

从普通聊天顶部打开「帮我跟上」。可同时回顾当前会话及另外 4 个会话，每个会话最多读取最近 50 条，总计最多 200 条。单会话可继续查看更早分段。点击结论下方的引用可返回对应聊天。

在「文件问答」中选择聊天附件，或拖入一个不超过 10 MB 的本地文件。点击「分析文件」后才开始解析。问答会提交文件名和最多 48,000 字正文，每次追问重新使用这些文字。不会把文件发送到聊天。

- XLSX 读取可见工作表的单元格地址和原始值，不运行宏、不计算公式，公式只读取已缓存结果。日期可能为 Excel 序号。DOCX 只读取正文。解压后选取的 XML 合计不超过 10 MB。
- 图片支持 JPG、PNG、WebP。PDF 最多 200 页，默认只识别无文字层的页面。混合扫描件可勾选全部页面 OCR。图片或扫描页会转为 JPEG 发送到 `AI_BASE_URL` 指定的模型服务，每次分析最多识别 8 页。OCR 按页请求，可能产生费用，重要金额和日期请核对原件。
- 可运行 `node tests/run.cjs ai-live --filter document-ocr` 和 `node tests/run.cjs ai-live --filter cross-room` 进行会产生模型调用费用的浏览器测试。

音视频需另行启动 LiveKit：

```powershell
docker compose -f docker-compose.livekit.yml up -d
```

本地默认地址为 `ws://127.0.0.1:7880`，默认凭据 `devkey` / `secret` 仅用于本地开发。连接其他实例时，在后端配置 `LIVEKIT_URL`、`LIVEKIT_HTTP_URL`、`LIVEKIT_API_KEY`、`LIVEKIT_API_SECRET`。公网通话还需配置安全连接、媒体端口及 NAT/TURN。

### 桌面端与构建

```powershell
# 保持后端运行，启动桌面开发环境
pnpm dev:desktop

# 构建前后端
pnpm build

# 构建 Windows 安装包，输出到 release/
pnpm build:desktop
```

安装包包含页面，不包含后端、数据库或模型密钥。首次启动需配置服务器根地址，服务端 `CORS_ORIGINS` 需允许 `pomelo://app`。当前安装包未签名，不提供自动更新。详见 [桌面端说明](desktop/README.md)。

## 部署

构建后运行 `pnpm --filter pomelo-chat-server serve`。生产环境需设置数据库连接、Redis、JWT 密钥及实际前端来源；完整配置见 [服务端环境变量示例](server/.env.example)。

仓库提供 Docker 和 Nginx 配置。在仓库根 `.env` 设置 `POSTGRES_PASSWORD`、`JWT_SECRET` 后执行：

```powershell
docker compose up --build -d
```

网页入口为 `http://localhost:8080`。Compose 启动 PostgreSQL、Redis、后端和网页，未包含 LiveKit。设置 `DASHSCOPE_API_KEY` 和 `AI_VECTOR_SEARCH=true` 可启用千问语义检索。请在 server 目录执行 `pnpm db:index` 为历史和新增消息建立索引，在线查询不会自动补索引。详见[数据库迁移与向量索引](server/prisma/README.md)。互联网部署需配置 HTTPS/WSS、实际 `CORS_ORIGINS`，并仅在可信反向代理后设置 `TRUST_PROXY`。

- `/api/chat/v1/health` 检查进程存活；`/api/chat/v1/ready` 检查 PostgreSQL 和 Redis。
- 附件默认保存在 `server/uploads`；`UPLOAD_ROOT` 相对路径以 `server` 为基准。多实例需共享附件目录。升级时应保留原目录配置。
- 自托管 LiveKit 应保留 `livekit.yaml` 中的 `room.auto_create: false`，由后端鉴权后创建房间。
- Prisma 用于查询与事务；表结构由现有迁移器维护，不要同时运行 Prisma Migrate 或 `db push`。见 [Prisma 说明](server/prisma/README.md)。

## 测试

```powershell
pnpm lint
pnpm test:unit
pnpm test:integration
pnpm test:e2e
pnpm test:desktop
```

集成与浏览器测试需要数据库、Redis 等环境；运行器按测试套件创建并清理隔离资源。`pnpm test:ci` 执行静态检查、构建和分层测试。真实模型和 LiveKit 测试有单独入口，普通测试通过不代表外部服务已验证。

具体依赖、命令和诊断方式见 [测试说明](tests/README.md) 与 [测试计划](docs/TEST_PLAN.md)；压测见 [压测说明](qa/benchmarks/README.md)。

## 可选的分进程部署

默认 `POMELO_ROLE=all`，单进程运行。要隔离聊天、投递和 AI，请在配置好原有 Compose 环境变量后运行：

```sh
docker compose -f docker-compose.yml -f docker-compose.split.yml up -d --build
```

- `gateway` 负责 HTTP、WebSocket、房间订阅和数据库迁移。Nginx 将 `/api/chat/v1/assistant/` 转发给 `assistant`，AI 相关环境变量应配置在该服务。
- `worker` 消费消息和撤回 Outbox。新消息提交后通过 Redis 唤醒投递，漏收唤醒时仍有数据库轮询。请至少运行一个 worker，并分别监控各进程的健康状态与积压指标。
- 所有角色共享 PostgreSQL、Redis 和 JWT 配置。房间消息频道已改为按房间订阅，旧版和新版网关无法互收实时消息，升级时建议统一切换并让客户端重连。大群通知按 256 人分页查询，只向在线成员所在实例发送。

## 消息恢复和上线检查

升级时先停止旧版写入，使用同一版本的网关执行迁移，确认就绪后再启动独立的投递和助手进程。关闭自动迁移的环境需要在源码目录先运行 `pnpm --dir server run db:migrate`。新安装和升级共用 [版本化变更清单](server/src/infrastructure/database/versioned-schema.ts)。新增 DDL 逐项追加到清单，同步修改 Prisma 模型并重新生成客户端。历史建表文件保持为兼容基线。

- `room_seq` 决定展示顺序。历史首屏提供 `eventCursor`，客户端断线后用 `afterEvent` 查询此后发生变化的消息。创建和撤回在同一会话锁内推进游标，同一条消息的多次变更合并为最新状态。旧客户端仍可使用 `afterSeq` 补拉新消息。
- Outbox 连续投递失败默认 3 次后进入补拉恢复。保留较高次数配置时，首次失败已满 10 秒后的下一次失败也会触发降级。退避最多 8 秒。实际耗时还包括轮询、请求超时和依赖服务恢复，发布失败仍保留队头。
- 房间发布序号保留 7 天，每次发布续期。投递进程启动后按批扫描旧键，只为没有过期时间的本项目序号键设置期限。群通知优先使用在线用户索引缩小查询范围，候选超过 256 人或没有索引时按群成员分页，实际发送前仍校验成员身份和在线租约。
- `/api/chat/v1/ready` 按角色检查数据库、Redis、积压采样、事件循环、网关订阅和消费进度。返回 503 时检查 `failures` 与进程日志。独立网关不依赖 Worker 才能启动，需另监控 `pomelo_delivery_worker_available`，连续为 0 表示未收到健康投递进程心跳。
- 建议为 `pomelo_runtime_ready=0`、`pomelo_outbox_backlog_alarm=1` 和持续增长的 `pomelo_assistant_timeouts_total` 配置告警。应用提供指标和状态变化日志，外部告警接收端由部署环境配置。

## 当前限制

- 登录使用 Redis token 白名单，新登录会使旧登录失效，不支持多设备并行会话。
- “忘记密码”允许凭绑定手机号直接重置密码，当前不验证手机号归属；知道绑定号码的人即可重置对应账号密码。
- 系统消息提醒需要授权，客户端关闭后不提供离线推送；没有群聊已读成员列表。
- 置顶、免打扰、本地隐藏和通知开关不跨设备同步。撤回无法删除他人已保存或转发的副本。
- Redis 广播不保存离线消息，断线补齐依赖数据库历史；Outbox 达到重试上限后，会在下一次到期时通知客户端从失败消息开始补拉。通知发布失败时保留队头并退避重试，成功后继续同会话投递。可通过 `pomelo_outbox_history_recovery_total` 观察恢复次数，也可对未被领取的失败消息执行服务端 `outbox:retry`，重新尝试常规投递。
- AI、外部 MCP 和音视频的可用性依赖相应服务配置，不能仅靠启动网页获得。

## License

ISC
