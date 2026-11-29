# OwnCore.Health｜里程碑进度与验证日志

> **记录规范（依据基线 v0.2 第 6 节）**：每个阶段完成或遇到阻塞时，必须在本文件如实记录**运行命令、实际结果、失败原因、验证环境、可复跑演示路径与下阶段范围**。按验收门禁放行，不按页面数量报完成；禁止用截图证明权限有效，禁止用模拟回调证明设备联通。

---

## 里程碑总览

| 阶段 | 名称 | 当前状态 | 放行门禁状态 |
|---|---|---|---|
| **M0** | 确认基线（规格、契约、原型、可运行骨架与合成数据） | 已完成（自动化独立校验全通过） | 已放行进入 M1 |
| **M1** | 首个纵向切片（双档案、移动 H5/PWA 采集与用药曲线、原件回看、复查、跨人拒绝、导出恢复） | 自动化独立校验 5/5 全通过，待浏览器交互与 Android 真机评审签核 | 待用户审签 |
| **M2** | 病历与慢病闭环（批量 PDF/OCR 核对、日常照护 1–3 件目标、一页就医摘要、完整 2D 人体联动） | 未开始 | 未进入 |
| **M3** | 端侧能力（Windows Tauri 桌面、Android 原生采集与本地通知；依据 ADR-09 不含微信小程序） | 未开始 | 未进入 |
| **M4** | 设备与录音（CSV/导出去重导入、厂商授权接口试点、医生录音时间戳转写） | 未开始 | 未进入 |
| **M5** | 健康 Agent 联调（OwnCore 身份与受控算力接入、限时限人取证与撤权） | 未开始 | 未进入 |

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
- **M3 端侧边界声明**：[clients/desktop/README.md](../clients/desktop/README.md)、[clients/mobile/README.md](../clients/mobile/README.md)（注：M0 曾占位的 `clients/miniprogram/` 已于 M1 依据 ADR-09 永久移除）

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
- **基线与红线审计**：`git diff docs/baseline/` 为空（v0.2 归档未修改）；`clients/{desktop,mobile}/` 仅含边界 `README.md`（零提前编写 M3 代码；原 `clients/miniprogram/` 已于 M1 按 ADR-09 移除）；`server/config.example.json` 零密钥；`attachments` 严格使用 `UNIQUE(person_id, sha256)`；`ComputeAdapter` 默认 `DisabledAdapter`；五条上线暂停红线均已写入各级 `AGENTS.md` 与 [docs/requirements.md](requirements.md)。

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
- **放行结果**：M0 基线已评审通过并整合用户新增决策（ADR-09 / ADR-10 / ADR-11），正式进入 M1 交付与验证阶段。

---

## M1｜首个纵向切片（含 ADR-09 / ADR-10 / ADR-11 前移能力）

- **日期**：2026-11-29
- **状态**：M1 垂直切片全链路开发完成，独立只读验证代理二轮总验 **5/5 项全通过、零跨层漂移、零 Emoji、零 `wechat_subscribe`**；已就绪等待用户在桌面浏览器（浅/暗双主题）与 Android 移动 H5（`http://127.0.0.1:5173`）完成交互视觉与真机评审签核。

### 1. 本阶段新增架构决策（ADR-09 至 ADR-11）

1. **ADR-09 放弃微信小程序薄入口**：彻底删除 `clients/miniprogram/` 及全仓 `wechat_subscribe` 能力声明（规避第三方平台审核与宿主托管导致的健康隐私外泄风险）；移动端薄入口统一为受控自托管的 **Android 移动 H5 / PWA（`clients/web/`）** + M3 阶段的 **Android 原生 App（`clients/mobile/`）**。
2. **ADR-10 顶级生产力视觉美学与严格零 Emoji 铁律**：桌面端与移动端遵循 **Linear / Notion / Apple Health** 极简精炼工艺（默认 Apple/Notion 清晰浅色主题 + 可切换并持久化的 Linear 精炼暗色主题、1px 极细发丝边框、`tabular-nums` 等宽数字、1.5px 描边单色矢量图标搭配中文文案），**前端代码与全部 6 张 SVG 线框图严格零 Emoji（`[\U0001F300-\U0001FAFF\u2600-\u27BF]` 命中数为 0）**。
3. **ADR-11 移动端身体基础状况与用药影响指标曲线（前移至 M1）**：在桌面端「总览与趋势」与 Android 移动 H5/PWA「概况」视图中同步提供**身体基础状况四态卡 + 指标趋势曲线叠加用药计划（`plan_started` / `plan_stopped`）与服药打卡事件（`dose_taken` / `dose_backfilled` / `dose_skipped` / `dose_unknown`）**，严格按 `series_key = metric_code|unit_raw|source_device` 分轨（绝不混画 `mmol/L` 与 `mg/dL`），绝不自动建议调整剂量，保持 `unknown` ≠ 漏服。

### 2. M1 交付物范围

- **文档、契约与零 Emoji 线框图**：
  - 删除 `clients/miniprogram/`，更新 [AGENTS.md](../AGENTS.md)、[README.md](../README.md)、[clients/mobile/README.md](../clients/mobile/README.md) 与 [docs/requirements.md](requirements.md)（ADR-01–ADR-11）；
  - 对齐 [docs/api/openapi.yaml](api/openapi.yaml) 至 `0.2.0-m1`（新增 `/v1/persons/{personId}`、`/v1/persons/{personId}/overview`、`PATCH /v1/persons/{personId}/encounters/{encounterId}`，全部 32 个 M1 操作标记 `x-implementation-status: m1-implemented`，移除 `wechat_subscribe`）；
  - 清除 `docs/wireframes/01`–`05*.svg` 全部 Emoji/符号为单色 SVG 矢量路径，新增 [docs/wireframes/06-mobile-body-trends.svg](wireframes/06-mobile-body-trends.svg) 并嵌入 [docs/ui-flows.md](ui-flows.md)；
  - 扩充 [docs/m1-test-checklist.md](m1-test-checklist.md) 至 `M1-01`–`M1-33`。
- **后端 Go 服务（`server/`，`CGO_ENABLED=0`）**：`00002_m1_auth_sessions.sql` 迁移与回滚、`LocalAuthProvider` + bcrypt + 立即吊销会话、私有附件存储与可选 AES-256-GCM 加密、按人查重与人名冲突拦截（409）、`overview` 身体基础状况与分轨指标/用药标记、体征去重与停药留史、按人 ZIP 导出、SQLite `VACUUM INTO` 在线一致性备份与全新空目录三项强校验、`-seed-synthetic` 可选合成演示数据。
- **前端 Web + Android 移动 H5 / PWA（`clients/web/`）**：浅/暗双主题、零 Emoji Lucide 矢量图标、PWA Manifest、双档案全局同步切换、移动四标签（`速记 / 概况 / 记录 / 复查`）与三大快捷入口、自定义 SVG 分轨趋势与用药影响叠加曲线、原件核对人名冲突阻断、鉴权 Blob 原件回看抽屉、复查管理、最小权限 `Grant` 与按人 ZIP 导出。

### 3. 验证环境

- **操作系统 / Shell**：Windows（PowerShell 5.1）
- **Go 工具链**：Go 1.26.2（`CGO_ENABLED=0`，纯 Go `modernc.org/sqlite`，无 GCC/Clang）
- **Node / 包管理器**：Node v24.13.1 · pnpm 10.33.0

### 4. M1 独立验证汇总（5/5 项全通过）

#### 4.1 后端 Go 校验、集成测试、实机 HTTP 探测与备份恢复演练（`server/`）

| 检查项 | 运行命令 | 实际结果 |
|---|---|---|
| 格式与静态检查 | `$env:CGO_ENABLED="0"; gofmt -l .; go vet ./...` | 通过（0 个未格式化文件；`go vet` exit 0） |
| 全量单测与 M1 集成测试 | `$env:CGO_ENABLED="0"; go test -count=1 -v ./...` | **16/16 PASS**（`internal/api` 9、`internal/auth` 2、`internal/compute` 1、`internal/config` 2、`internal/storage` 2；覆盖 `00001+00002` 17 表 `Up -> Down -> Up` 回滚、全矩阵跨人 403、`ops_admin` 零权限、跨人 SHA-256 查重隔离、撤权即时生效、幂等重放与 409 冲突、0 字节 422、`林明渊` 人名冲突 409->200、停药留史、观察值去重、ZIP 按人隔离、备份恢复重开路由与零 PHI 日志断言） |
| 二进制构建 | `$env:CGO_ENABLED="0"; go build -o $env:TEMP\healthd-m1-verify.exe ./cmd/healthd` | 通过（exit 0，探测后彻底清理临时目录） |
| 实机 HTTP 全链路烟雾探测 | 启动 `healthd`（`127.0.0.1:18091`，`-seed-synthetic`，`HEALTHD_JWT_SECRET` + `HEALTHD_ATTACHMENT_KEY` AES-256-GCM） | - `GET /healthz` -> **200** `{"status":"ok","db":"ok"}`<br>- `GET /v1/meta` -> **200**（`version=0.2.0-m1`、`synthetic_seed_enabled=true`、18 项 capabilities、零 `wechat_subscribe`）<br>- `POST /v1/auth/login` + `GET /v1/persons`：`lin_family`=2（`林明远`/`林小禾`）、`zhou_isolated`=1（`周启航`）、`ops_admin`=0<br>- `GET /v1/persons/person_lin_mingyuan/overview` -> **200**（6 个 `body_regions`，`metabolic=report_abnormal`；4 条按单位/设备分轨的 `metric_series`：`glucose\|mmol/L\|fingerstick_meter`、`uric_acid\|μmol/L\|hospital_lab`、`glucose\|mg/dL\|cgm_sensor`、`uric_acid\|mg/dL\|home_uric_meter`；9 个 `medication_markers`）<br>- `GET /v1/persons/person_lin_mingyuan/timeline` -> **200**（31 项）；`GET /v1/persons/person_lin_xiaohe/timeline?body_region=respiratory` -> **200**（鼻喷剂计划与 2 条打卡 3/3 正确归属 `respiratory`）<br>- `GET /v1/persons/person_lin_mingyuan/imports` -> **200**（`imp_lin_name_mismatch` 含 `name_mismatch_detected=true`、`extracted_patient_name="林明渊"` 与嵌入式 `att_lin_mismatch_scan`）<br>- `GET /v1/persons/person_lin_mingyuan/attachments/att_lin_mismatch_scan` -> **200**（`Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`，1528 bytes）<br>- **跨人越权矩阵**（`zhou_isolated` 与 `ops_admin` x 6 个端点含 `/v1/imports/imp_lin_name_mismatch` 与 `/export`）：**12/12 返回 `403`**<br>- **实机幂等与人名冲突拦截**：`POST /grants` 幂等 `201 -> 201`（同 ID）、负载冲突 `409`、`DELETE` 撤权 `200`；`POST /imports/imp_lin_name_mismatch/confirm` 未确认返回 `409 name_mismatch_confirmation_required`，确认后 `200 -> 200` 幂等重放<br>- `POST /v1/persons/person_lin_mingyuan/export` -> **200**（有效 ZIP `PK` 签名，7548 bytes，5 个条目，零 `周启航`/`林小禾` 泄漏） |
| CLI 在线备份与空目录恢复演练 | `-backup-out $env:TEMP\healthd-m1-bak`；`-restore-from ... -restore-to $env:TEMP\healthd-m1-restored` | 均 exit 0：`verified_disk_files=5`、`verified_attachment_rows=5`（AES-256-GCM 解密后明文 SHA-256 逐件匹配）、`verified_follow_up_links=3`、`foreign_key_violations=0`、数据库 SHA-256 一致 |
| 实机日志零 PHI / 零凭据扫描 | 扫描实机烟雾全过程 36 行结构化日志 | **0 命中**（搜索 `林明远`、`林小禾`、`周启航`、`DemoPass`、`AdminPass`、`verify-jwt-secret-999`、`verify-att-key-999` 全为 0）；临时文件清理残留 0 |

#### 4.2 前端 Web / Android 移动 H5 校验、PWA 与零 Emoji 审计（`clients/web/`）

| 检查项 | 运行命令 | 实际结果 |
|---|---|---|
| TypeScript 检查与生产构建 | `pnpm --dir clients/web typecheck; pnpm --dir clients/web build` | 均通过（exit 0；产出 `dist/index.html 1.55 kB`、CSS `34.24 kB`、JS `469.50 kB`） |
| PWA 清单与图标校验 | 校验 `clients/web/public/manifest.webmanifest` 与 `clients/web/public/icon.svg` | JSON 合法（`display=standalone`）；SVG 合法 XML |
| 全仓前端与线框图零 Emoji 扫描 | 正则 `[\U0001F300-\U0001FAFF\u2600-\u27BF]` 扫描 38 个文件（Web 源码/HTML/public、6 张 SVG、文档、AGENTS/README） | **0 命中** |
| `wechat_subscribe` 退出审计 | 扫描 `clients/web/`、`docs/api/openapi.yaml`、`server/` 生产代码 | **0 命中**（仅 `server/internal/api/router_test.go:108-109` 保留反向回归断言确保永不复现）；`clients/miniprogram/` 已确认彻底删除 |

#### 4.3 跨层契约对齐、静态资产与五条上线暂停红线核查

| 红线 / 核查项 | 自动化/实测证据摘要 | 结论 |
|---|---|---|
| 1. 零越权或串人（含 `system_admin` 隔离与跨人查重零泄露） | 集成测试 + 实机 HTTP 跨人拒绝 **12/12 `403`**；`ops_admin` 档案列表为 `[]`；同字节跨人查重 `duplicate_in_person=false` 独立落盘 | 通过 |
| 2. 零数据明文公开（私有附件隔离与禁止缓存） | 私有附件按 `attachments_dir/<person_id>/<id>.bin` 落盘，支持 AES-256-GCM 加密，无静态目录暴露；下载头强制 `Cache-Control: private, no-store` 与 `X-Content-Type-Options: nosniff` | 通过 |
| 3. 空目录一致性备份恢复三项强校验 | CLI `VACUUM INTO` 在线备份 + 全新空目录恢复：`verified_disk_files=5`、`verified_attachment_rows=5`、DB & 附件 SHA-256 100% 匹配、`foreign_key_violations=0`、`verified_follow_up_links=3` | 通过 |
| 4. 全部已确认记录可回看原件且修订保留 `Revision` | 导入确认与就诊/复查/用药变更均写入 `source_refs` 与 `revisions`，时间线携带三日期及原件定位信息 | 通过 |
| 5. 外部模型默认关闭、日志零 PHI/零凭据 | `compute_enabled=false` 全流程可用；36 行实机日志 + 单测捕获日志均 **0 PHI / 0 密钥命中** | 通过 |
| 6. 跨层契约、原型与链接零漂移（含 ADR-09/10/11） | `docs/api/openapi.yaml` 合法 YAML 3.1.0（`0.2.0-m1`，29 路径 / 38 操作 / 329 `$ref` 零断链），与 Go/TS 100% 零漂移；6 张 SVG 合法 XML 且全部嵌入 [docs/ui-flows.md](ui-flows.md)；3 份合成 JSON 合法；全仓 13 个 `.md` 文件 69/69 相对链接有效；`git diff docs/baseline/` 为空 | 通过 |

#### 4.4 校验过程发现并修复的问题记录（Pass #1 -> Pass #2 闭环）

首轮独立验证（Pass #1）在实机 HTTP 探测中捕获 3 处后端问题，已由后端当轮彻底修复并补充回归单测，二轮独立验证（Pass #2）全量通过：
1. **单连接 SQLite 嵌套查询死锁修复（`server/internal/imports/store.go` `ListForPerson`）**：在 `MaxOpenConns(1)` 约束下将循环内 `GetAttachmentMeta` 改为先扫描全部 `ImportJob`、显式 `rows.Close()` 并检查 `rows.Err()` 后再查询附件元数据，并审计清理 `server/internal/` 全部 `rows.Next()` 循环；补充带附件导入列表回归断言。
2. **补齐两条写接口幂等中间件（`server/internal/api/router.go`）**：为 `POST /v1/persons/{personId}/grants` 与 `POST /v1/imports/{importId}/confirm` 挂载 `withIdempotency`，使弱网重试按契约重放 `201`/`200` 且负载冲突返回 `409`；补充回归测试。
3. **时间线用药归属部位精确解析（`server/internal/records/overview.go`）**：提取共享 `resolveMedicationPlanBodyRegion` 替代硬编码 `"metabolic"`，修正儿童档案 `林小禾` 鼻喷雾剂与打卡记录在 `body_region=respiratory` 下正确归位并补充测试。

#### 4.5 诚实待办声明（需用户现场视觉与真机签核）

- 上述自动化单测、实机 HTTP 全链路探测、AES-256-GCM 备份恢复、零 PHI 日志扫描、TypeScript/Vite 构建、PWA 清单与全仓零 Emoji 审计均已 100% 实测通过；
- **尚未由自动化替代的人工体验签核项**：桌面浏览器（浅色/暗色双主题视觉精细度、1px 边框与趋势曲线交互手感）以及 Android 移动真机访问本地开发服务（`http://127.0.0.1:5173` / 局域网或 Tailscale 受控通道，核验单手操作与 PWA 添加主屏体验）已完全就绪，待用户亲自验收签核。

### 5. M1 可复跑本地演示路径

1. **启动带合成数据的本地 `healthd`（仅开发演示）**：
   ```powershell
   cd server
   Copy-Item config.example.json config.local.json
   $env:CGO_ENABLED="0"; $env:HEALTHD_CONFIG="./config.local.json"
   go run ./cmd/healthd -seed-synthetic
   ```
2. **启动桌面与 Android 移动 H5 前端**：
   ```powershell
   cd clients/web
   pnpm dev
   ```
3. **打开 `http://127.0.0.1:5173` 进行双人设与双视口体验**：
   - 使用合成账号 `lin_family` / `DemoPass#2026` 登录，体验 `林明远` 与 `林小禾` 双档案同步切换、浅/暗双主题、身体基础状况四态卡、叠加用药起止与打卡标记的分轨指标曲线（`指尖血糖 mmol/L` vs `CGM mg/dL` vs `血清尿酸 μmol/L`）、`林明渊` 人名冲突拦截与原件回看、复查闭环及按人 ZIP 导出；
   - 切换合成账号 `zhou_isolated` / `DemoPass#2026` 与 `ops_admin` / `AdminPass#2026` 验证跨人隔离与运维账号零病历权限。

### 6. 下阶段范围

- M1 用户交互与 Android 真机评审签核通过后，进入 **M2 病历与慢病闭环**（批量 PDF/OCR 核对增强、日常照护 `care_goals` 1–3 件生活目标与饮食医嘱隔离、限定时段一页就医摘要 `summary`、完整 2D SVG 人体正反面热点联动）。
