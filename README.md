# OwnCore.Health｜个人与家庭健康档案

> **产品目标：平时记得快，就医时找得全。**
> 手机在一次操作里把一份资料归给正确的人；过几个月仍能回答「当时医生怎么说、我实际上怎么做、有没有到复查时间」，点一下就能回到原件。即使关闭所有 AI 模型，录入、查阅、趋势、提醒、导出仍完整可用。

**当前里程碑：`M0 确认基线`（评审门禁阶段，尚未开始 M1 业务编码）**

---

## 1. 架构概览

- **单一权威数据源（Single Authoritative Source）**：在家庭 Linux 服务器 / NAS（开发阶段为 Windows 本地）运行单一 Go 后端服务 `healthd`，使用本地 SQLite 持久化数据库 + 受保护的私有附件目录存储报告、照片与录音。客户端统一调用版本化 HTTP API，不经网盘共享活动数据库。
- **跨端复用而非强求一套代码**：
  - **Web（桌面 & Android 移动 Web）**：`clients/web/`（`@owncore-health/web`），使用 React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + shadcn/ui 约定 + TanStack Query + pnpm。M1/M2 先用移动 Web 实测 Android 采集体验；M3 桌面端由 Rust + Tauri 2 直接复用此 Web 页面。
  - **后端服务**：`server/`（`owncore.health/server`），使用 Go 1.26 + `chi` + `modernc.org/sqlite`（纯 Go，`CGO_ENABLED=0`，Windows 无需 GCC）+ `database/sql` 显式 SQL + `goose` 嵌入式迁移。
- **身份授权与算力解耦**：OwnCore 身份与受控算力服务当前处于**未就绪（`external-unready`）**状态。M0/M1 采用独立本地认证与显式 `Grant` 授权表（`owner` / `guardian` / `caregiver` / `viewer` / `agent`；`system_admin` 仅限运维、零成人病历隐式访问权），同时在服务端预留 `AuthProvider` 与 `ComputeAdapter` 接口。
- **安全与网络隔离**：支持跨平台 `data_dir`、磁盘级加密与可选应用层附件加密；远程访问通过受控 HTTPS 或私有隧道（如 Tailscale），严禁挂载至公网博客网关。

---

## 2. 仓库目录结构

| 路径 | 职责说明 |
|---|---|
| [AGENTS.md](AGENTS.md) | 仓库级 AI Agent 与工程协作铁律（含 5 条上线暂停红线） |
| [docs/requirements.md](docs/requirements.md) | M0 活需求与架构基线规格（综合 v0.2 与 M0 评审决策） |
| [docs/api/openapi.yaml](docs/api/openapi.yaml) | OpenAPI 3.1.0 接口契约（含 `x-implementation-status` 阶段标记） |
| [docs/ui-flows.md](docs/ui-flows.md) | 低保真交互流程说明与双成员验收演示脚本（嵌入 5 张 SVG 原型图） |
| [docs/m1-test-checklist.md](docs/m1-test-checklist.md) | M1 首个纵向切片可复跑验收测试清单 |
| [docs/progress.md](docs/progress.md) | 标准化里程碑进度与验证日志 |
| [docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md](docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md) | 原始需求与交接书 v0.2 归档（只读） |
| [server/](server/AGENTS.md) | Go 后端服务 `healthd`（M0 骨架含 SQLite 迁移、`/healthz`、`/v1/meta`） |
| [clients/web/](clients/web/AGENTS.md) | 响应式 Web 前端 `@owncore-health/web`（M0 基线壳层） |
| [clients/desktop/README.md](clients/desktop/README.md) | M3 Rust + Tauri 2 桌面端职责边界（当前未构建） |
| [clients/mobile/README.md](clients/mobile/README.md) | M3 Android 原生能力与本地通知职责边界（当前未构建） |
| [clients/miniprogram/README.md](clients/miniprogram/README.md) | M3 微信小程序薄入口职责边界（当前未构建） |
| [tests/fixtures/synthetic/README.md](tests/fixtures/synthetic/README.md) | 合成测试数据说明（`林明远` / `林小禾` / `周启航`） |
| [tests/e2e/README.md](tests/e2e/README.md) | M1/M2 Playwright 跨端 E2E 测试蓝图 |

---

## 3. 本地环境与快速启动（M0 骨架）

### 前置依赖

- **Go 1.26+**（纯 Go SQLite，设置 `CGO_ENABLED=0`，Windows 无需安装 GCC/Clang）
- **Node.js 24+** 与 **pnpm 10+**

### 启动后端 `healthd`（`server/`）

**Windows PowerShell：**

```powershell
cd server
Copy-Item config.example.json config.local.json
$env:CGO_ENABLED="0"
$env:HEALTHD_CONFIG="./config.local.json"
go vet ./...; go test -v ./...
go run ./cmd/healthd
```

**Linux / macOS：**

```bash
cd server
cp config.example.json config.local.json
CGO_ENABLED=0 HEALTHD_CONFIG=./config.local.json go test -v ./...
CGO_ENABLED=0 HEALTHD_CONFIG=./config.local.json go run ./cmd/healthd
```

默认监听 `http://127.0.0.1:8080`。验证健康检查与元数据端点：

```powershell
Invoke-RestMethod http://127.0.0.1:8080/healthz
Invoke-RestMethod http://127.0.0.1:8080/v1/meta
```

> **提示**：应用配置保存在 `config.local.json`（已被 `.gitignore` 忽略），切勿在 JSON 中写入真实密钥；密钥通过环境变量（`HEALTHD_JWT_SECRET`、`HEALTHD_ATTACHMENT_KEY`）注入。

### 启动前端 Web（`clients/web/`）

```powershell
cd clients/web
pnpm install
pnpm typecheck
pnpm build
pnpm dev
```

Vite 开发服务器自动将 `/healthz` 与 `/v1` 代理至 `http://127.0.0.1:8080`。打开浏览器后可查看 M0 基线壳层、实时 `healthd` 连接状态（离线时明确提示「未连接本地 healthd」，不显示虚假绿灯）与各模块能力就绪看板。

---

## 4. 隐私与安全声明

- 本仓库**严禁提交任何真实个人健康资料、真实病历影像、录音或密钥**，所有开发与演示统一使用 `tests/fixtures/synthetic/` 中的虚构合成数据。
- 真实病历上线前必须 100% 满足 [AGENTS.md](AGENTS.md) 中的五条上线暂停红线：零越权串人、零明文公开、空目录恢复演练通过、原件完整可溯源、外部模型未经同意零外发。
