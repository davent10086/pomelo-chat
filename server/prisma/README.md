# PostgreSQL、Prisma 与千问检索

后端用 Prisma 7 和 @prisma/adapter-pg 执行业务查询。复杂查询通过参数化 SQL 与 Prisma 模型共享同一事务。pg 负责初始化和升级，脚本位于 src/infrastructure/database。时间写入 timestamptz，Prisma 连接固定 UTC，按日期筛选消息时采用北京时间。

## 新环境

1. 准备 PostgreSQL 18 和 Redis。创建数据库和应用角色，按 server/.env.example 配置 DB_* 或 DATABASE_URL。以下命令从 server 目录运行。
2. 运行 pnpm prisma:generate 和 pnpm db:migrate。迁移会获取事务级 advisory lock。部署多个进程时，先执行迁移再将 DB_AUTO_MIGRATE 设为 false。
3. 若要开启向量搜索，在应用数据库中由管理员执行 CREATE EXTENSION IF NOT EXISTS vector。Compose 镜像已包含扩展文件。设置 DASHSCOPE_API_KEY、AI_MODEL=qwen4-max 和 AI_VECTOR_SEARCH=true，重新运行 pnpm db:migrate。
4. 运行 pnpm db:index，或在生产镜像中执行 node dist/model/index-messages.js。重复运行会跳过已有同模型索引的消息。

## 迁移规则

应用启动和 db:migrate 共用 src/infrastructure/database/versioned-schema.ts 中的有序清单。首次初始化创建基线。已有库保留历史修复标记，首次升级为迁移记录补充 SHA-256 校验值。后续修改已经执行的脚本会让迁移失败，整批回滚。升级前先备份数据库，新增迁移时在清单末尾追加独立 SQL 文件，并在 architecture/ownership.json 登记新表。不要修改已经发布的脚本。向量迁移仅在开启 AI_VECTOR_SEARCH 后执行，关闭该开关不会删除现有数据。

## 从 MySQL 导入

停止写入并备份 MySQL。准备两个仅本地可读的环境文件，分别提供 DB_HOST、DB_PORT、DB_USER、DB_PASSWORD、DB_NAME。源数据库应已升级到项目原有的 18 张业务表。目标必须为空。先导入，再执行上面的迁移和索引步骤。

将文件放在专用目录，通过环境变量 `POMELO_IMPORT_DIR` 指定该目录（默认使用 server 目录）。从 server 目录执行以下命令。参数只接受目录内两个不同的普通文件名，须以 .env 结尾，不接受路径或符号链接。请勿提交凭据文件。

    node scripts/import-mysql.cjs mysql.env postgres.env

导入器以东八区解析源时间，在 MySQL 一致性快照中按主键分页，保留主键和自增位置，核对各表行数后提交 PostgreSQL 事务。检查两边数据后再切换 server/.env 并重启服务。原 MySQL 不会自动跟随 PostgreSQL 写入。回滚前需暂停写入并同步切换后产生的数据，同时使用旧版服务端和原 MySQL 配置。

## 搜索行为

助手调用 search_messages 并指定 semantic=true 和 query 时使用混合检索。精确子串匹配优先，其余按向量余弦相似度排序。结果仅代表排名靠前的候选，不是完整历史。指定 beforeId 的分页、文件名和普通聊天框搜索使用关键词路径。

启用后，百炼 qwen3.7-text-embedding 会接收查询文本和待索引文本，每条最多取前 2000 个 Unicode 码点，每批最多 10 条。保存 1024 维向量。在线搜索只发送查询词，不会读取待索引正文发送给模型。只有显式执行 db:index 才会把未索引的消息正文分批发给模型，范围包括所有会话。新消息在下次维护前仍可用关键词搜索，但不能靠语义召回。撤回、内容修改和删除会使旧向量失效。模型调用失败时回到关键词检索。关闭 AI_VECTOR_SEARCH 可以停止新调用，已有向量保留。

## 验证

在仓库根目录运行 node tests/run.cjs unit 和 node tests/run.cjs integration。集成测试需要具有 CREATEDB 权限的独立测试角色，可用 PG_TEST_ADMIN_URL 指向名称包含 test 的数据库。测试运行器创建并清理独立数据库及 Redis 前缀。

仓库根目录的 pnpm test:database 使用隔离数据库验证迁移、向量排序、撤回和索引失效。向量测试使用固定向量，不调用外部服务。测试模板需要已安装 vector，或使用有权限在测试库安装 vector 的专用测试实例。缺少条件时本地标记跳过，CI 要求通过。

server 目录中的 pnpm test:postgres 和 pnpm test:qwen-search 需要单独设置 DATABASE_URL_TEST，务必指向测试库。后一个测试需要 pgvector 扩展、Redis 和有效的百炼密钥，会用合成文本发起真实请求。
