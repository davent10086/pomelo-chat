# 优化数据测试

## 双实例消息写入、Outbox 和群广播分段测量

[2026-12-26 阶梯测试、默认额度和三轮复验](RESULTS-2026-12-26.md)

在仓库根目录用独立的 PowerShell 进程执行。需要本地 PostgreSQL 测试建库权限和 Redis。只向新建的测试库、随机 Redis 前缀和临时上传目录写入。先构建最新服务端，避免测到上次的 dist。

```powershell
pnpm --filter pomelo-chat-server build
if ($LASTEXITCODE -ne 0) { throw 'Server build failed' }
$env:BENCH_TIMINGS='1'
$env:CALIBRATION_PROFILES='measured'
$env:BENCH_INSTANCES='2'
$env:AUTH_IP_RATE_LIMIT_MAX='100000'
$env:AUTH_ACCOUNT_RATE_LIMIT_MAX='100000'
$env:REDIS_URL_TEST='redis://127.0.0.1:6379/15'
$env:CALIBRATION_SECONDS='30'
$env:CAPACITY_RATES='100,150'
$env:BENCH_GROUP_RATES='20,40'
$env:BENCH_MIXED='1'
$env:BENCH_MESSAGE_GLOBAL_RATE='150'
$env:BENCH_MESSAGE_GLOBAL_BURST='50'
$env:BENCH_MESSAGE_GROUP_RATE='40'
$env:BENCH_MESSAGE_GROUP_BURST='20'
node qa/benchmarks/calibrate-admission.mjs
```

每轮先预热 5 秒，再对 100 对私聊、单个 50 人群依次加压。混合档每秒发出 50 条私聊和两个群各 40 条消息。最后测试 400 条私聊突发和 100 条单群突发。持续档按拒绝率 ≤ 1%、私聊 P95 ≤ 500ms、群聊 P95 ≤ 1000ms、排空 ≤ 5s、调度滞后 ≤ 100ms 及完整性和压力采样判定。突发档单列拒绝和送达情况。进程退出码只代表运行和完整性，延迟及容量门槛需另查报告。

探针只在测试子进程加载，按消息 ID 在同机合并两实例的时间点。writeTxMs 从进入 withTransaction 到返回，含连接获取、会话校验及可能的重试。conversationLockQueryMs 含查询和网络开销。commitToClaimMs 从写事务返回到领取事务返回，含领取事务，极小负值按零记录。claimToCompleteMs 包含发布、授权、通知及最终写库。不同阶段的 P95 不能相加。groupFirstP95Ms 统计首个客户端收到帧的耗时，groupSpreadP95Ms 统计首个到最后一个客户端的间隔，groupP95Ms 等待 ACK 和全部在线客户端（含发送者）收齐。缺失的原始帧一直计入失败。每档最多对 50 个未收齐的接收端和消息组合核对历史接口，另外对每次突发的前 10 条已接受消息从接收方抽查历史 ID 和房间序号。采样指标来自实例 0，完整性结论以所有客户端和数据库审计为准。

### 投递专项复验

[批量领取、跨实例调度和广播实测](DELIVERY-2026-12-26.md)

沿用上面的构建和环境准备，以下每组在新 PowerShell 进程中覆盖对应变量，关闭 BENCH_MIXED。三组应串行运行。

| 场景 | 参数 |
| --- | --- |
| 私聊与突发 | CAPACITY_RATES=200,250,300，BENCH_GROUP_RATES=40，BENCH_MESSAGE_GLOBAL_RATE=300，BENCH_MESSAGE_GLOBAL_BURST=100，BENCH_MESSAGE_GROUP_RATE=100，BENCH_BURST_ROUNDS=3 |
| 单个大群 | BENCH_GROUP_SIZE 分别设为 100、200、500，CAPACITY_RATES=10，BENCH_GROUP_RATES=10,20,40，CALIBRATION_SECONDS=15 |
| 混合稳定性 | BENCH_SOAK_WINDOWS=10，CAPACITY_RATES=100，CALIBRATION_SECONDS=60 |

以上每组使用 node qa/benchmarks/calibrate-admission.mjs。单群模式只用隔离库预置成员，所有用户登录并通过真实 WebSocket 轮流写入。混合模式沿用同一组连接和进程，每 5 条有 4 条私聊，另 1 条交替发到两个 50 人群。窗口间排空、审计、保存进程内存，不额外冷却。可增大窗口数进行更长验证。大群与混合模式互斥，均依赖 measured 和 BENCH_TIMINGS=1。

claimsByWorker 按实例统计领取的行数。nonemptyClaims 根据批大小折算有返回行的 SQL 次数，不包含空轮询。batchSizePerMessage 是按消息加权的批大小。historyChecks 和 historyRecovered 用于真实缺帧的补拉核对，replaySamples 和 replayMatched 用于独立历史抽查。

## 私聊可持续能力阶梯测试

运行 `node qa/benchmarks/capacity-ladder.mjs`。默认使用 100 对独立私聊、一个隔离后端实例、50/100/150/200 条每秒、每档 30 秒、5 秒预热和 3 轮；默认保护和仅绕过消息令牌桶两组交替运行。登录额度仅在测试子进程提高，队列和 Outbox 保护始终保留。绕过使用有测试数据库及 Redis 前缀校验的预加载文件，不修改业务源码或线上配置。每轮独立创建并清理测试数据库与 Redis 前缀，保留原始报告和日志。

预先固定的标准：每档每轮拒绝率不超过 1%、私聊接收 P95 不超过 500ms、接收与 Outbox 排空均不超过 5 秒、发送调度最大滞后不超过 100ms，且完整性、审计及压力采样通过。压力采样的时间戳以抓取时刻为准，允许的最大年龄为 10 秒。所有轮次从最低档开始连续达标才报告最高通过的**已测试提供速率**；这不是已证明的系统最大容量。吞吐、P99、拒绝原因、积压采样、主机 CPU/内存和生成器滞后保存在每轮原始报告。主机资源数据覆盖同机所有进程，无法单独归因。观察时间有限，结果不能证明长期稳定性或公网性能。

可用 `CAPACITY_RATES=50,100`、`CAPACITY_SECONDS=15`、`CAPACITY_WARMUP_SECONDS=5`、`CAPACITY_ROUNDS=1` 缩短试运行；正式结果建议至少三轮和每档 30 秒。各组同机顺序执行，不能仅凭单次结果把差异归因于令牌桶。运行前需确认本地 PostgreSQL、Redis 和隔离测试数据库创建权限可用，避免与其他重负载任务同时执行。

## 令牌桶额度校准

```powershell
# 仅在隔离测试终端内为批量创建测试账号提高登录配额
$env:AUTH_IP_RATE_LIMIT_MAX='100000'
$env:AUTH_ACCOUNT_RATE_LIMIT_MAX='100000'
$env:BENCH_INSTANCES='2'
$env:CALIBRATION_PROFILES='steady,tune-100,tune-150,tune-200'
$env:CALIBRATION_SECONDS='20'
$env:CALIBRATION_PHASES='private-load,hot-group,mixed,global-burst'
node qa/benchmarks/calibrate-admission.mjs
```

`tune-100/150/200` 将群额度设为 40 条/秒、突发 40 条，全局额度分别为 100/150/200 条/秒、突发均为 100 条，其余沿用 `steady`。`tune-100-smooth`、`tune-150-smooth` 只将对应候选的全局突发容量降为 50，适合观察突发排队；`tune-100-local` 在 `tune-100-smooth` 基础上将群额度/突发恢复为 20/20。调参候选需明确选择，原有默认候选集合不扩大。设置 `BENCH_INSTANCES=1` 可检查单实例。脚本读取环境变量启动隔离测试服务，不修改业务 `.env` 或运行中的服务。

候选复验时将 `CALIBRATION_SECONDS` 提高至 30 或更长；先串行完成一轮再启动下一轮，避免互相争用本机资源。不能根据单次、固定顺序试验断言某配置必然优于另一配置。测试后清理当前终端的上述环境变量，再运行其他命令。

汇总多轮校准（传入实际报告路径）：

```powershell
node qa/benchmarks/summarize-admission-tuning.mjs test-results/admission-calibration-<第一轮>/report.json test-results/admission-calibration-<复验轮>/report.json
```

输出唯一的 `test-results/admission-tuning-*/REPORT.md` 和 `report.json`，逐轮列出完整性、延迟、吞吐和采样积压。校准会保留每个实例的测试日志，便于复查消息路径错误。

## 双实例可靠性与 IM 评估

```powershell
node qa/benchmarks/multi-instance.mjs
node qa/benchmarks/run-im-evaluation.mjs --benchmarks-only
node qa/benchmarks/summarize-im-evaluation.mjs
```

也可直接运行 `node qa/benchmarks/run-im-evaluation.mjs`，按顺序完成双实例功能、单实例校准、双实例校准和双实例保护压测。汇总命令可传入特定的 `test-results/im-evaluation-*` 目录。需要本地 PostgreSQL/Redis、创建临时数据库权限、项目依赖与 Playwright Chromium。

功能脚本启动两个独立后端进程，共享随机测试数据库、Redis 前缀和临时上传目录；通过真实 WebSocket 和两个 Chromium 客户端检查跨实例收发、同一幂等键并发提交、丢失 ACK 后重试、125 条离线消息分页补偿、已读游标、订阅中断后的 resync、后端进程重启。故障注入仅在测试子进程中加载受测试环境与前缀约束的预加载脚本，不增加业务接口。功能检查提高了消息额度，不能用于计算默认容量。

校准使用现有 `calibrate-admission.mjs`，每场景提供负载 30 秒，100 个私聊房间与两个 50 人群共 300 个连接。双实例私聊发送端固定实例 0、接收端固定实例 1，并断言全部 100 对跨实例；群连接轮流分配。`BENCH_INSTANCES=2` 也可直接用于现有校准与保护脚本，未指定时仍为单实例。校准报告的 `samples/rejectionCounters` 只采集实例 0，`rejected` 则统计所有客户端收到的拒绝，不应混淆。

输出包含硬件与版本、进程 PID/端点、源码摘要、各阶段原始报告、接受吞吐、保护拒绝、意外错误、ACK/接收延迟、消息缺失与数据库审计。瞬时突发不计算稳态吞吐。所有服务与负载发生在同一台机器，默认全局 Redis 限额仍共享为 150 条/秒；结果不能证明最大容量、跨机器高可用或与 OpenIM 性能相同。脚本结束时清理本次测试数据，报告留在本地 `test-results`。

在仓库根目录运行（需要现有 client 依赖、@playwright/test 与 Playwright Chromium）：

```powershell
node qa/benchmarks/first-screen.mjs
```

默认每组 7 次正式测试，另有一次预热；每次创建独立浏览器上下文、禁用缓存，并交替执行两组。
结果保存在 `test-results/first-screen/report.md` 与 `report.json`，包括每次的资源 URL、gzip 实际响应体字节数、解压字节数、FCP、LCP、截图、Git 状态和环境信息。

快速验证或增加样本数：

```powershell
$env:BENCH_RUNS = '2'
node qa/benchmarks/first-screen.mjs
Remove-Item Env:BENCH_RUNS
```

测试采用当前工作区构建两个版本：对照组将 `client/src/router/config.ts` 中的懒加载转换成静态导入，同时关闭 `manualChunks`；实验组保留当前配置。不修改源码、已有 dist 或数据库。临时构建位于系统临时目录，便于复查。

这是措施消融实验，不是历史版本对比。仅测未登录 `/login` 首屏，不代表登录后的聊天页；API/外部请求会被阻止，不调用实际服务。gzip JS 体积统计首次导航实际请求的全部 JS，包括公共分包，不以入口文件大小冒充总首屏体积。固定下载 200000 B/s、延迟 150 ms、CPU 4 倍减速；使用每组中位数计算 `(对照组 - 实验组) / 对照组 × 100%`，负数表示变慢或变大。

先检查截图、每次样本的最小/最大值与请求清单，再决定是否适合写进简历。速度结果受本机负载影响，不能当作生产环境结果；一次测试不能证明稳定提升。若结果不改善，应如实报告，不强行生成提升数字。

## 登录后的聊天首页

```powershell
$env:BENCH_SCENARIO = 'chat'
node qa/benchmarks/first-screen.mjs
Remove-Item Env:BENCH_SCENARIO
```

读取 `server/.env` 的本地 PostgreSQL/Redis 配置，需要创建数据库权限。创建随机命名的临时测试数据库与独立 Redis 键前缀，启动真实后端；结束时只清理本次创建的数据。不会使用已有业务账号。种子数据为 11 个用户、10 个私聊会话、选中会话的 60 条历史消息；通过真实登录、好友接口和 WebSocket 消息入库生成。AI、MCP、音视频外部服务不在测量范围。

每组分别测冷缓存与热缓存，热缓存只预热首页。认证信息在导航前注入，不包含登录耗时。记录 FCP、LCP、10 个会话按钮全部完成布局的时间，以及点击会话后输入框出现、WebSocket 建连、历史消息到达和首批历史消息完成布局的耗时。`latestMessageRendered` 单独记录最新消息是否进入 DOM，false 是需要复查的功能问题，不冒充性能检查通过。首页资源在点击前采集；`jsGzipBytes` 为资源压缩体积，`jsNetworkGzipBytes` 仅累计实际网络传输的 JS，热缓存不能把资源体积当作下载量。缓存测试不使用 Playwright 请求拦截，以免自动禁用 HTTP 缓存；使用 CDP 屏蔽代码中已知的外部图片域名。

输出 `test-results/chat-first-screen/report.md`、`report.json` 与首页/会话截图。HTTP 网络使用相同模拟限速；本机 WebSocket 未必受该限速约束，交互数据不能当作公网连接延迟。对照组仍为当前工作区的措施消融，不是旧版系统。数据库规模和历史消息数量固定，不代表大规模业务性能。

## ORM / Go 改造评估

在仓库根目录运行：

```powershell
node qa/benchmarks/orm-go-evaluation.mjs
```

串行运行完整压力测试、16000 条真实消息突发、10/20/40 连接池诊断、原始 PostgreSQL 吞吐、登录阶梯、默认 HTTP 限流及迁移/后端/系统/Agent 回归。已经单独运行完整压力测试时，可加 `--supplement` 跳过首项。每轮日志、诊断与退出码保存在唯一的 `test-results/orm-go-*/manifest.json` 所在目录；完整压力测试的原始报告路径也记录于 manifest。需要本地 PostgreSQL/Redis 和创建数据库权限，沿用 `chat-backend.mjs` 的隔离与清理机制，不调用真实 AI 或 RTC 服务。

连接池诊断只调整隔离子进程配置，保留 Outbox、权限校验和持久化语义。三组为固定顺序的单次试验，含诊断开销，不能据此直接选定线上连接数。压测是本机闭环负载，延迟百分位仅统计成功请求；没有实现 ORM/Go 对照版本，因此不能宣称任何迁移加速倍数。默认限流检查严格要求 HTTP 429，实际返回 400 时保留失败结果。

## 消息入口保护

```powershell
node qa/benchmarks/message-protection.mjs
```

使用默认令牌桶和队列配置，串行测试 25 个私聊发送者与 50 人群内的 20 个发送者，各 15 秒。明确拒绝与意外错误分别统计；已接受消息要求真实接收、顺序及数据库审计通过。输出独立的 `test-results/message-protection-*/report.json` 和 `metrics.prom`。仅提高隔离子进程的 HTTP fixture 预算，消息准入保持默认值。

保护默认开启后，旧版以无限速发送为目标的脚本可能收到预期拒绝，不能继续要求其每次发送都成功，也不能与保护压测直接计算性能提升。保护链路与指标含义见 [项目说明](../../README.md#消息可靠性与过载保护)，参数见 [环境变量示例](../../server/.env.example)。

参数校准（固定提供速率，包含两个 50 人群，等待真实接收）：

```powershell
$env:CALIBRATION_PROFILES='steady'
$env:CALIBRATION_SECONDS='30'
$env:CALIBRATION_PHASES='normal,private-load,mixed,global-burst'
node qa/benchmarks/calibrate-admission.mjs
Remove-Item Env:CALIBRATION_PROFILES, Env:CALIBRATION_SECONDS, Env:CALIBRATION_PHASES
```

候选有 `current`（初始快照）、`balanced`、`high`、`conservative`、`steady`；不指定时串行比较全部候选，故意过载可能令某组不合格。`steady` 对应当前默认保护参数。输出 `test-results/admission-calibration-*/report.json`，包含接收延迟、明确拒绝、生成器丢弃、消息缺失及数据库审计。结果受本机硬件、群规模及运行负载影响，不能直接当作生产容量。报告与原始产物仅保留在本地，不提交到 Git。
