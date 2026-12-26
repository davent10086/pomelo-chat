# PostgreSQL、Prisma 与千问检索

后端用 Prisma 7 和 @prisma/adapter-pg 执行业务查询。复杂查询通过参数化 SQL 与 Prisma 模型共享同一事务。pg 负责初始化和升级，脚本位于 src/infrastructure/database。时间写入 timestamptz，Prisma 连接固定 UTC，按日期筛选消息时采用北京时间。

## 新环境

1. 准备 PostgreSQL 18 和 Redis。创建数据库和应用角色，按 server/.env.example 配置 DB_* 或 DATABASE_URL。以下命令从 server 目录运行。
2. 运行 pnpm prisma:generate 和 pnpm db:migrate。迁移会获取事务级 advisory lock。部署多个进程时，先执行迁移再将 DB_AUTO_MIGRATE 设为 false。
3. 若要开启向量搜索，在应用数据库中由管理员执行 CREATE EXTENSION IF NOT EXISTS vector。Compose 镜像已包含扩展文件。设置 DASHSCOPE_API_KEY、AI_MODEL=qwen4-max 和 AI_VECTOR_SEARCH=true，重新运行 pnpm db:migrate。
4. 运行 pnpm db:index，或在生产镜像中执行 node dist/model/index-messages.js。重复运行会跳过已有同模型索引的消息。

## 从 MySQL 导入

停止写入并备份 MySQL。准备两个仅本地可读的环境文件，分别提供 DB_HOST、DB_PORT、DB_USER、DB_PASSWORD、DB_NAME。源数据库应已升级到项目原有的 18 张业务表。目标必须为空。先导入，再执行上面的迁移和索引步骤。

    node scripts/import-mysql.cjs <mysql.env> <postgres.env>

导入器以东八区解析源时间，在 MySQL 一致性快照中按主键分页，保留主键和自增位置，核对各表行数后提交 PostgreSQL 事务。检查两边数据后再切换 server/.env 并重启服务。原 MySQL 不会自动跟随 PostgreSQL 写入。回滚前需暂停写入并同步切换后产生的数据，同时使用旧版服务端和原 MySQL 配置。

## 搜索行为

助手调用 search_messages 并指定 semantic=true 和 query 时使用混合检索。精确子串匹配优先，其余按向量余弦相似度排序。结果仅代表排名靠前的候选，不是完整历史。指定 beforeId 的分页、文件名和普通聊天框搜索使用关键词路径。

启用后，百炼 qwen3.7-text-embedding 会接收查询文本和待索引文本，每条最多取前 2000 个 Unicode 码点，每批最多 10 条。保存 1024 维向量。消息写入不等待模型调用，语义查询时每个目标会话最多补齐最新 10 条缺失记录，大批量历史请运行 db:index。撤回、内容修改和删除会使旧向量失效。模型调用失败时回到关键词检索。关闭 AI_VECTOR_SEARCH 可以停止新调用，已有向量保留。

## 验证

在仓库根目录运行 node tests/run.cjs unit 和 node tests/run.cjs integration。集成测试需要具有 CREATEDB 权限的独立测试角色，可用 PG_TEST_ADMIN_URL 指向名称包含 test 的数据库。测试运行器创建并清理独立数据库及 Redis 前缀。

server 目录中的 pnpm test:postgres 和 pnpm test:qwen-search 需要单独设置 DATABASE_URL_TEST，务必指向测试库。后一个测试需要 pgvector 扩展、Redis 和有效的百炼密钥，会用合成文本发起真实请求。
