# Backend modular monolith

The backend runs as one Node.js process or separate gateway, worker and assistant roles. HTTP, WebSocket, SSE, migrations and background
tasks keep their existing startup and shutdown behavior. Modules communicate through
ordinary function calls; this refactor introduces no additional services or databases.

`infrastructure/database.ts` owns connection configuration, the pool and test-target guards.
PostgreSQL schema and optional vector DDL live under infrastructure/database. Initialization uses a transaction-scoped advisory lock.

## Ownership

| Module | Responsibility | Owned database tables |
| --- | --- | --- |
| identity | Users, passwords, JWT and session verification | user |
| social | Contacts, friend groups, groups, membership and room access | friend, friend_group, group_chat, group_members |
| messaging | Messages, conversations, read cursors, attachment references and outbox | message, conversation, conversation_read, message_statistics, message_attachment, message_outbox, message_recall_outbox, message_embedding |
| files | Upload sessions, filesystem operations, metadata and ownership | file_metadata |
| rtc | Call state, transitions, participant rules and LiveKit integration | Redis call state |
| assistant | Main Agent, tool preprocessing, confirmation actions, tasks, memory and MCP | assistant_action, assistant_task, assistant_memory, mcp_audit_log |
| realtime | Socket registration, presence leases, session invalidation and frame delivery | Redis presence state |

`infrastructure` owns PostgreSQL/Redis clients, transaction execution and HTTP result serialization.
`shared` contains identity/transaction/result contracts and business-independent utilities.
`read-models` contains cross-module projections, including chat summaries, member activity,
message author profiles, notification recipients and attachment visibility. Read models may
join tables without composing many separate queries; they never perform business writes.

## Calls and adapters

The type-only workspace package `@pomelo/contracts` defines room targets, read receipts,
read cursor requests and WebSocket control frames. Validate untrusted input at runtime.
Keep database rows, authentication and UI-only state outside this package.

- Import another module through its root `public.ts`, `contracts.ts`, `public/` or `contracts/`.
  Runtime imports through contracts count towards cycles. Use `import type` for types.
- Business use cases take actor identities and explicit input DTOs. They return `Outcome`
  values containing the existing business code and data. They never receive Express objects.
- HTTP adapters select body/query/path inputs and serialize outcomes. SSE adapters own
  response headers, event framing and disconnect listeners; the Agent receives callbacks
  and `AbortSignal`. Realtime adapters own WebSocket objects and buffers.
- SQL execution lives in module repositories and read models. Services do not accept arbitrary
  SQL. Dynamic query fragments originate only from validated, server-controlled filters.
- `composition.ts` constructs application factories with explicit capabilities. For example,
  identity receives default-group initialization and call cleanup; social receives initial-message
  creation and notification delivery; RTC receives its call store and notification delivery.
  No dependency container or global service registry is used.

The business dependency direction is assistant/realtime → messaging/social/identity → files.
RTC uses social membership. Composition injects callbacks where a direct import would create
a reverse edge; module dependency cycles are rejected by the architecture check.

## Transactions and delivery

Cross-module transactional operations receive the caller's `SqlQuery` executor. They must not
start another transaction or use the global pool. User registration and default friend group
creation are atomic. Group creation and its initial message are atomic. Message insertion,
sequence advancement, statistics, attachment reference and outbox insertion are atomic.

`SqlQuery` is now backed by Prisma interactive transactions. An infrastructure-owned binding
maps the executor to its Prisma transaction client so model API calls and retained raw SQL use
the same connection. Prisma owns business queries; pg runs transactional DDL. mysql2 is used only by legacy tooling and data import.
Prisma schema generation does not own DDL: the existing locked migration runner remains the
only schema upgrade authority. See `prisma/README.md` for generation and lifecycle details.

Files validates and locks owned metadata; messaging writes the attachment reference using
the same executor. Notifications occur after commit. Existing action claims, leases, idempotency,
room authorization, outbox recovery and socket revocation are preserved.

Delivery remains at least once; clients merge by message ID. Socket session checks remain
active, and slow sockets reconnect and recover persisted history. The main Agent still uses
parallel deterministic preprocessing, with writes requiring explicit user confirmation.

Independent AI conversations expose draft text without guessing a recipient. The user selects
an existing private/group conversation and reviews the message. POST /assistant/actions/message-draft
resolves that exact room inside the actor's memberships and persists an immutable send_message
proposal with server-derived recipient metadata. Confirmation uses the existing action state
machine and revalidates membership at execution. Editing the recipient or text invalidates the
client's old review card; uncertain execution stays locked until its status is queried.

## Entry points and checks

The old `service`, `utils` and `model/db` facades have been removed. Production code, scripts
and tests use module APIs, shared utilities, infrastructure or the composition root directly.
The architecture check rejects compatibility imports from every backend layer.

AI chat, summaries and reply suggestions share `/assistant/agent` and `/assistant/agent/stream`.
The old `/assistant/chat`, `/assistant/chat/stream` and `/assistant/next-steps` routes have been
removed; clients must migrate with the backend. The non-streaming chat fallback has also been
removed. Summary and suggestion clients pass `context.readOnly: true`: the main Agent has no
model tools, loads no long-term memory and creates no confirmation proposals. Deterministic
preprocessing remains available. Normal Agent chat retains explicit confirmation for writes.
Read-only streams return text without a second metadata-extraction model call. Normal streaming
chat still extracts structured suggestions and confirmation proposals; non-streaming read-only
suggestions retain their structured response. `agent-response.ts` owns response schemas, parsing,
sanitization and presentation, while `agent.ts` owns execution and action proposal orchestration.
Both streaming clients use the same SSE parser for lifecycle events, delta resets and final results.
Message overload uses HTTP 429 with Retry-After and a retryable WebSocket error carrying
the original client message ID and retry delay. Other business response contracts are preserved.

Message admission atomically consumes user, room and global Redis token buckets before new
transactional writes. Process-local queues bound waiting work; sampled Outbox pressure rejects
new work when pending counts or age exceed configured thresholds. These sampled limits are
soft gates, not durable capacity reservations. Redis admission failures reject new writes;
committed idempotent retries can still resolve. Confirmed assistant messages use the same queue.
Clients retain their message IDs and apply bounded backoff when admission is refused.

The Outbox worker preserves flush requests received during an in-flight drain, avoiding a lost
wakeup that would otherwise delay new messages until the next poll. One atomic SQL statement
claims at most one eligible head per conversation and only as many heads as there are free
slots. Leased and backing-off heads still block their successors. Every side effect checks
ownership by message ID and token. Heartbeats extend leases independently. When at least
half the slots are busy, an all-role writer can wake peers through Redis at most every 50 ms.
SQL polling remains the fallback.

Realtime gateways serialize authorization and transmission of sequence-bearing messages
per room. A late sequence or a gap requests history replay. On overflow of the 128-frame
room queue, local sockets reconnect and recover from history. Delivery receipts bind a
single-use challenge to the receiving socket; they measure client parsing, separately from
user read cursors. Receipt state has fixed bounds and expiry. The opt-in /internal/metrics
endpoint requires METRICS_TOKEN as a bearer token; metrics contain no user or room labels.
Operational defaults are documented in ../README.md and server/.env.example.

Run `pnpm --filter pomelo-chat-server test:architecture`. The TypeScript AST check rejects
module-internal cross imports, transport dependencies in business code, writes to another
module's tables, SQL outside data access layers, lower-layer reverse imports and runtime cycles.
It runs in CI and `test:all`. Files over 500 lines produce advisory warnings only.

- Keep writes in `repository.ts`, `*.repository.ts` or a module's `repositories/` directory.
  Register each DDL table once in [ownership.json](architecture/ownership.json).
  Messaging owns embedding rows. Only the maintenance CLI indexes production messages. Online retrieval embeds the search term only.
- Use `*.query.ts`, module-level `queries/` or shared `read-models/` for read-only SQL and Prisma.
- Use `transport/`, `*.http.ts`, `*.socket.ts` or `*.middleware.ts` for new transport adapters.
- Static checks cover recognizable imports, SQL literals and ORM calls. Dynamic SQL and
  runtime authorization still require review and behavioral tests.

Behavior regressions use actual isolated PostgreSQL/Redis targets and deterministic model stubs.
Use `node server/scripts/run-isolated-tests.js backend`, `system`, `migrations` or `browser`.
Unit tests also exercise the boundary check itself, transaction rollback, password verification,
actor isolation, upload access, bounded fanout and socket backpressure.

## Real chat path

Run `pnpm test:real-chat` from the repository root. This starts the real backend and Vite
frontend on ports 3199 and 5199, and runs two Chromium clients without HTTP response stubs
or WebSocket interception. It verifies browser login, persisted messages and ACKs, notification
delivery, browser upload/merge, byte-for-byte recipient download, outsider denial, and history
recovery without duplicates after the receiver disconnects and reloads. No model is called.

Private read receipts use the existing persisted read cursor. A successful authorized read
updates the cursor monotonically, then the HTTP adapter invokes a delivery callback supplied
by composition. Local sockets and Redis fanout receive a `read_receipt` frame; private history
includes `peerReadSeq` so refresh and reconnect restore the same state. The client shows one
check for a sent message and two blue checks after the peer reads it. The real-chat browser
test covers the transition, sender refresh and reading messages received while offline.
Group chats retain unread counts and read cursors without a reader list or double checks.

The local runner creates a uniquely named PostgreSQL test database, Redis key prefix and temporary
upload directory, then cleans them after the browser servers exit. Configure `REDIS_URL_TEST`
for your local Redis (for example `redis://[::1]:6379/15` for an IPv6-only listener). PostgreSQL
credentials come from the existing server environment. Production uploads still default to
`server/uploads`; `UPLOAD_ROOT` changes physical storage without changing attachment URLs.

`pnpm test:real-rtc` additionally requires a running LiveKit server (tested version 1.13.9).
It exercises private audio and video invitations, acceptance, actual bidirectional RTP reception,
decoded video dimensions, and peer connection shutdown in two Chromium contexts. Browser media
devices are synthetic, but no HTTP, signaling or WebRTC response is stubbed. Media diagnostics
are attached on failures. This optional test is excluded from the default browser suite because
that suite does not start LiveKit; it does not establish public-network NAT/TURN or group-call coverage.
