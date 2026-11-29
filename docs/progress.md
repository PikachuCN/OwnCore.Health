# OwnCore.Health｜里程碑进度与验证日志

> **记录规范（依据基线 v0.2 第 6 节）**：每个阶段完成或遇到阻塞时，必须在本文件如实记录**运行命令、实际结果、失败原因、验证环境、可复跑演示路径与下阶段范围**。按验收门禁放行，不按页面数量报完成；禁止用截图证明权限有效，禁止用模拟回调证明设备联通。

---

## 里程碑总览

| 阶段 | 名称 | 当前状态 | 放行门禁状态 |
|---|---|---|---|
| **M0** | 确认基线（规格、契约、原型、可运行骨架与合成数据） | 🟢 自动化独立校验全通过，待用户评审签核 | 待用户审签 |
| **M1** | 首个纵向切片（双档案、移动采集、原件回看、手动复查、跨人拒绝、导出恢复） | ⚪ 未开始（需 M0 评审通过后启动） | 未进入 |
| **M2** | 病历与慢病闭环（批量 PDF/OCR 核对、指标趋势、用药计划与执行、2D 人体入口） | ⚪ 未开始 | 未进入 |
| **M3** | 端侧能力（Windows Tauri 桌面、Android 原生采集与本地通知、微信小程序薄端） | ⚪ 未开始 | 未进入 |
| **M4** | 设备与录音（CSV/导出去重导入、厂商授权接口试点、医生录音时间戳转写） | ⚪ 未开始 | 未进入 |
| **M5** | 健康 Agent 联调（OwnCore 身份与受控算力接入、限时限人取证与撤权） | ⚪ 未开始 | 未进入 |

---

## M0｜确认基线

- **日期**：2026-11-29
- **状态**：M0 交付物已齐备并通过独立校验（6/6 项全通过、零跨层漂移、零错误），**就绪待用户评审签核**；须用户确认首个 M1 纵向切片范围后方可进入 M1 编码。

### 1. 已固化的 M0 架构决策

1. **权威数据源与部署拓扑**：生产目标为家庭 Linux 服务器 / NAS，开发阶段运行于 Windows 本地；单一 Go 服务（`healthd`）+ 本地持久化 SQLite + 私有附件目录；跨平台 `data_dir`；磁盘级加密 + 可选应用层附件加密；受控 HTTPS / Tailscale 私有隧道远程访问，严禁挂载至公网博客网关。
2. **技术栈**：
   - 后端 `server/`：Go 1.26（`owncore.health/server`）、`chi`、`modernc.org/sqlite`（纯 Go，`CGO_ENABLED=0`，Windows 无需 GCC）、`database/sql` 显式 SQL、`goose` 嵌入式迁移。
   - 前端 `clients/web/`：React 19、TypeScript、Vite 6、Tailwind CSS v4、shadcn/ui 约定、TanStack Query、pnpm（`@owncore-health/web`）。
3. **OwnCore 状态**：身份与算力服务当前处于 `external-unready`；M0/M1 使用独立本地认证 + 显式 `Grant` 表，服务端预留 `AuthProvider` 与 `ComputeAdapter` 接口。
4. **授权模型**：严格最小权限 `owner` / `guardian` / `caregiver` / `viewer` / `agent`，`system_admin` 仅负责运维与账号生命周期且对成年人健康档案零隐式访问权。
5. **移动端与通知策略**：Android 优先；M1/M2 先以移动 Web 验证采集流程，M2 网页内待办独立验收，原生本地用药通知留待 M3（试用刚需时可前移真机小样）。
6. **合成测试基准人设**：成年人 `林明远`（Account A `owner`）、受监护儿童 `林小禾`（Account A `guardian`）、隔离成年人 `周启航`（Account B `owner`，对 A 零授权）。

### 2. M0 交付物清单

- **仓库规范与入口**：[AGENTS.md](../AGENTS.md)、[README.md](../README.md)、[server/AGENTS.md](../server/AGENTS.md)、[clients/web/AGENTS.md](../clients/web/AGENTS.md)
- **基线规格与接口契约**：[docs/requirements.md](requirements.md)、[docs/api/openapi.yaml](api/openapi.yaml)（OpenAPI 3.1.0，全端点标注 `x-implementation-status`）、[docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md](baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md)（只读归档）
- **交互流程与 5 张低保真 SVG 原型**：[docs/ui-flows.md](ui-flows.md) 及 `docs/wireframes/01-mobile-capture.svg` ~ `05-source-verification.svg`
- **验收清单与进度日志**：[docs/m1-test-checklist.md](m1-test-checklist.md)、[docs/progress.md](progress.md)
- **后端 M0 骨架（`server/`）**：`config.example.json`、`migrations/00001_init_baseline.sql`（14 核心实体 + `care_goals` + `idempotency_keys` 含可回滚 `Down`）、SQLite + `goose` 迁移单测、`AuthProvider`/`ComputeAdapter` 预留抽象、`/healthz`、`/v1/meta`、`/v1/*` 501 占位与可编译 `cmd/healthd`
- **前端 M0 骨架（`clients/web/`）**：React 19 + TS + Vite 6 + Tailwind v4 + TanStack Query 基线壳层（上下文栏原型、实时 `healthd` 状态检测且离线不假绿、能力就绪看板）
- **合成测试数据与 E2E 蓝图（`tests/`）**：`tests/fixtures/synthetic/{README.md,profiles.json,encounters_and_observations.json,sample_files_manifest.json}`、`tests/e2e/README.md`
- **M3 端侧边界声明**：[clients/desktop/README.md](../clients/desktop/README.md)、[clients/mobile/README.md](../clients/mobile/README.md)、[clients/miniprogram/README.md](../clients/miniprogram/README.md)

### 3. 验证环境

- **操作系统 / Shell**：Windows（PowerShell 5.1）
- **Go 工具链**：Go 1.26.2（`CGO_ENABLED=0`，无 GCC/Clang）
- **Node / 包管理器**：Node v24.13.1 · pnpm 10.33.0

### 4. 自动化验证命令与实际结果（独立校验全通过）

#### 4.1 后端 Go 校验与实机烟雾探测（`server/`，`$env:CGO_ENABLED="0"`）

| 检查项 | 运行命令 | 实际结果 |
|---|---|---|
| 格式检查 | `gofmt -l .` | 通过（0 个未格式化文件） |
| 静态检查 | `go vet ./...` | 通过（exit 0） |
| 单元测试 | `go test -count=1 -v ./...` | **8/8 PASS**（覆盖 5 个包：`internal/api` 3、`internal/auth` 1、`internal/compute` 1、`internal/config` 2、`internal/storage` 1；实测 SQLite `WAL` + `PRAGMA foreign_keys = ON`、`goose up -> down -> up` 回滚演练、按人 `UNIQUE(person_id, sha256)` 查重隔离、观察值部分去重索引、`system_admin` 零越权及零 PHI 脱敏日志） |
| 二进制构建 | `go build -o $env:TEMP\healthd-verify.exe ./cmd/healthd` | 通过（exit 0，探活完成后清理临时二进制与临时数据目录） |
| 实机烟雾探测 | 启动 `healthd`（`127.0.0.1:18089`，全新临时 `HEALTHD_DATA_DIR`）并探测 3 个端点 | - `GET /healthz` -> **HTTP 200**：`{"status":"ok","db":"ok"}`<br>- `GET /v1/meta` -> **HTTP 200**：`{"service":"healthd","version":"0.1.0-m0","auth_mode":"local","compute_enabled":false,"compute_provider":"disabled","capabilities":{...15 keys...}}`（其中 `follow_ups: m1-planned`、`observations: m2-planned`，4 项外部依赖明确标为 `external-unready`）<br>- `GET /v1/persons` -> **HTTP 501**：`{"code":"not_implemented_in_m0","message":"This endpoint is planned for a subsequent milestone and is not implemented in the M0 baseline scaffold.","request_id":"..."}`<br>- 控制台结构化日志确认无明文密钥与 PHI（`jwt_secret_configured:false`、`attachment_key_configured:false`、zero stderr） |

#### 4.2 前端 Web 类型检查与构建（`clients/web/`）

| 检查项 | 运行命令 | 实际结果 |
|---|---|---|
| TypeScript 检查 | `pnpm --dir clients/web typecheck`（`tsc --noEmit`） | 通过（exit 0） |
| Vite 生产构建 | `pnpm --dir clients/web build`（`vite build`） | 通过（exit 0；Vite v6.4.6，1639 modules，3.33s；产出 `dist/index.html 0.60 kB`、CSS `16.88 kB`、JS `317.64 kB`） |

#### 4.3 跨层契约一致性、静态资产与红线审计

- **跨层契约零漂移**：逐字段核对 `server/internal/api/router.go`、`clients/web/src/lib/api.ts`（含 `App.tsx`）、`docs/api/openapi.yaml`、`server/migrations/00001_init_baseline.sql`（16 张表 + `encounters.sampled_at` + 18 个 SQL `CHECK` 枚举）、Go 领域包（`records`/`imports`/`auth`）及 `docs/requirements.md`，实现 100% 对齐。
- **OpenAPI 3.1.0 契约校验**：`docs/api/openapi.yaml` 通过合法 YAML 与 OpenAPI 3.1.0 结构校验（0 Tab、0 个 OpenAPI 3.0 `nullable` 键），**26 条路径、35 个操作、310 处 `$ref` 全部解析无悬空**（状态分布：`m0-scaffold` 2、`m1-planned` 20、`m2-planned` 11、`external-unready` 2；12 个写操作挂载 `Idempotency-Key`）。
- **低保真 SVG 原型与医疗安全检查**：5 张 `docs/wireframes/*.svg` 全部为合法 XML，viewBox 与文字边界无裁切，全部嵌入 [docs/ui-flows.md](ui-flows.md)，严格满足「暂无资料中性灰（无健康绿灯）」「图标+文字双信号」「代谢专区独立」。
- **合成测试数据与 Markdown 链接检查**：`tests/fixtures/synthetic/*.json` 3 个文件 JSON 合法且与全仓人设（`林明远`/`林小禾`/`周启航` + 错名样本 `林明渊`）及 SQL/OpenAPI 枚举一致；全仓 **14 个 `.md` 文件共 59 条相对路径链接 59/59 有效（0 断链）**。
- **基线与红线审计**：`git diff docs/baseline/` 为空（v0.2 归档未修改）；`clients/{desktop,mobile,miniprogram}/` 仅含边界 `README.md`（零提前编写 M3 代码）；`server/config.example.json` 零密钥；`attachments` 严格使用 `UNIQUE(person_id, sha256)`；`ComputeAdapter` 默认 `DisabledAdapter`；五条上线暂停红线均已写入各级 `AGENTS.md` 与 [docs/requirements.md](requirements.md)。

#### 4.4 校验过程发现并修复的漂移记录（Pass #1 -> Pass #2 闭环）

首轮独立校验（Pass #1）捕获并当轮彻底修复了以下跨层字段/枚举漂移，二轮复验（Pass #2）全量通过：
1. 前端 `clients/web/src/lib/api.ts` 补齐必需字段 `compute_provider: string` 与 `HealthzResponse.db` 必填对齐；合成样本 JSON 枚举统一对齐 SQL `CHECK` 与 Go/OpenAPI 规范（如 `attachment:raw_read`、`export:read`、`physical_exam`、`clinician_opinion`、`abnormal_flag`、`diet_restriction`、`needs_review`、`duplicate_skipped`）。
2. 后端 `server/internal/api/router.go` 拆分 `capabilities` 为 `follow_ups: m1-planned` 与 `observations: m2-planned`；`encounters` 补齐可空 `sampled_at`；`server/AGENTS.md` 显式补全上线暂停红线 #3（空目录一致性恢复演练）。
3. 契约与文档：`docs/api/openapi.yaml` 修正 `GET /healthz` 503 响应引用 `HealthzResponse`、拆分 `MetaResponse.capabilities` 示例、将 `ImportJob.confirmation_status` 调整为可选派生摘要；`docs/m1-test-checklist.md`（M1-12）与 `docs/requirements.md`（`idempotency_keys` 主键说明）同步校准。

### 5. M0 可复跑演示路径

1. **查阅设计基线与低保真原型**：依次打开 [docs/requirements.md](requirements.md)、[docs/ui-flows.md](ui-flows.md)（内嵌 5 张 SVG 原型图）与 [docs/api/openapi.yaml](api/openapi.yaml)，核对角色权限矩阵、已实现/未就绪接口边界与 M1 切片范围。
2. **启动本地后端骨架**：
   ```powershell
   cd server
   Copy-Item config.example.json config.local.json
   $env:CGO_ENABLED="0"; $env:HEALTHD_CONFIG="./config.local.json"
   go run ./cmd/healthd
   ```
   另开终端验证：`Invoke-RestMethod http://127.0.0.1:8080/healthz` 与 `Invoke-RestMethod http://127.0.0.1:8080/v1/meta`。
3. **启动前端基线壳层**：
   ```powershell
   cd clients/web
   pnpm install; pnpm dev
   ```
   访问 Vite 输出的本地地址：
   - 后端运行时观察「已连接本地 healthd」与 `/v1/meta` 能力卡片（清楚区分 `m0-scaffold`、`m1-planned`、`external-unready`）。
   - 停止后端后刷新页面，确认状态切换为中性/琥珀色「未连接本地 healthd」，绝不显示绿色健康灯。

### 6. 下阶段范围与放行条件

- **下阶段目标**：**M1 首个纵向切片**（详见 [docs/requirements.md](requirements.md) 第 10.2 节与 [docs/m1-test-checklist.md](m1-test-checklist.md)）。
- **前置门禁**：M0 统一自动化校验已全量通过；**须经用户评审确认 M0 基线与 M1 切片范围后，方可开始 M1 功能编码**。
