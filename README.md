# OwnCore.Health｜个人与家庭健康档案

> **产品目标：平时记得快，就医时找得全。**
> 手机在一次操作里把一份资料归给正确的人；过几个月仍能回答「当时医生怎么说、我实际上怎么做、有没有到复查时间」，点一下就能回到原件。即使关闭所有 AI 模型，录入、查阅、趋势、提醒、导出仍完整可用。

**当前里程碑：`M1 首个纵向切片`（含移动端身体基础状况与用药影响指标曲线、Linear/Notion/Apple Health 极简零 Emoji 浅/暗双主题）**

---

## 1. 架构概览

- **单一权威数据源（Single Authoritative Source）**：在家庭 Linux 服务器 / NAS（开发阶段为 Windows 本地）运行单一 Go 后端服务 `healthd`，使用本地 SQLite 持久化数据库 + 受保护的私有附件目录存储报告、照片与录音。客户端统一调用版本化 HTTP API，不经网盘共享活动数据库。
- **跨端复用与隐私优先终端策略**：
  - **Web（桌面 & Android 移动 H5 / PWA）**：`clients/web/`（`@owncore-health/web`），使用 React 19 + TypeScript + Vite 6 + Tailwind CSS v4 + shadcn/ui 约定 + TanStack Query + pnpm。遵循 **Linear / Notion / Apple Health** 极简生产力美学（默认浅色主题 + 一键切换暗色主题、1px 发丝边框、`tabular-nums` 等宽数字、1.5px 单色矢量图标搭配中文文本、严格零 Emoji）。M1/M2 先用 Android 移动 H5/PWA 实测极速采集、身体基础状况与用药影响指标曲线；M3 桌面端由 Rust + Tauri 2 直接复用此 Web 页面，原生端由 `clients/mobile/` 承接 Android 原生增强。
  - **明确放弃微信小程序（ADR-09）**：出于第三方平台审核、合规接口与托管通道的健康隐私外泄风险考虑，本仓库不提供微信小程序薄入口。
  - **后端服务**：`server/`（`owncore.health/server`），使用 Go 1.26 + `chi` + `modernc.org/sqlite`（纯 Go，`CGO_ENABLED=0`，Windows 无需 GCC）+ `database/sql` 显式 SQL + `goose` 嵌入式迁移。
- **身份授权与算力解耦**：OwnCore 身份与受控算力服务当前处于**未就绪（`external-unready`）**状态。M0/M1 采用独立本地认证与显式 `Grant` 授权表（`owner` / `guardian` / `caregiver` / `viewer` / `agent`；`system_admin` 仅限运维、零成人病历隐式访问权），同时在服务端预留 `AuthProvider` 与 `ComputeAdapter` 接口。
- **安全与网络隔离**：支持跨平台 `data_dir`、磁盘级加密与可选应用层附件加密（AES-256-GCM）；远程访问通过受控 HTTPS 或私有隧道（如 Tailscale），严禁挂载至公网博客网关。

---

## 2. 仓库目录结构

| 路径 | 职责说明 |
|---|---|
| [AGENTS.md](AGENTS.md) | 仓库级 AI Agent 与工程协作铁律（含 5 条上线暂停红线与 ADR-09/10/11） |
| [docs/requirements.md](docs/requirements.md) | 活需求与架构基线规格（整合 v0.2 与 ADR-01 至 ADR-11 评审决策） |
| [docs/api/openapi.yaml](docs/api/openapi.yaml) | OpenAPI 3.1.0 接口契约（`0.2.0-m1`，含 `x-implementation-status` 阶段标记） |
| [docs/ui-flows.md](docs/ui-flows.md) | 低保真交互流程说明与双成员验收演示脚本（嵌入 6 张零 Emoji SVG 原型图） |
| [docs/m1-test-checklist.md](docs/m1-test-checklist.md) | M1 首个纵向切片可复跑验收测试清单（M1-01 至 M1-33） |
| [docs/progress.md](docs/progress.md) | 标准化里程碑进度与验证日志 |
| [docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md](docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md) | 原始需求与交接书 v0.2 归档（只读） |
| [server/](server/AGENTS.md) | Go 后端服务 `healthd`（M1 本地认证、Grant 隔离、导入核对、私有附件、体征与用药趋势、按人 ZIP 导出与一致性备份恢复） |
| [clients/web/](clients/web/AGENTS.md) | 响应式 Web 前端 `@owncore-health/web`（桌面 Web + Android 移动 H5/PWA，浅/暗双主题，零 Emoji） |
| [clients/desktop/README.md](clients/desktop/README.md) | M3 Rust + Tauri 2 桌面端职责边界（当前未构建） |
| [clients/mobile/README.md](clients/mobile/README.md) | M3 Android 原生 App 职责边界（当前未构建） |
| [tests/fixtures/synthetic/README.md](tests/fixtures/synthetic/README.md) | 合成测试数据说明（`林明远` / `林小禾` / `周启航`） |
| [tests/e2e/README.md](tests/e2e/README.md) | M1/M2 Playwright 跨端 E2E 测试蓝图 |

---

## 3. 本地环境与快速启动（M1）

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
# 正常启动（默认不注入测试数据）
go run ./cmd/healthd
# 本地开发演示可选：注入纯合成测试档案与曲线（林明远 / 林小禾 / 周启航）
go run ./cmd/healthd -seed-synthetic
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

> **提示**：应用配置保存在 `config.local.json`（已被 `.gitignore` 忽略），切勿在 JSON 中写入真实密钥；密钥通过环境变量（`HEALTHD_JWT_SECRET`、`HEALTHD_ATTACHMENT_KEY`）注入。运维备份与空目录恢复演练可通过 `-backup-out <dir>` 与 `-restore-from <backupDir> -restore-to <emptyDir>` 执行。

### 启动前端 Web（`clients/web/`）

```powershell
cd clients/web
pnpm install
pnpm typecheck
pnpm build
pnpm dev
```

Vite 开发服务器自动将 `/healthz` 与 `/v1` 代理至 `http://127.0.0.1:8080`。打开浏览器即可体验桌面端与 Android 移动 H5/PWA（支持浅色/暗色主题切换、双档案同步切换、身体基础状况四态卡、叠加用药计划与打卡标记的分轨指标曲线、拍照/文件导入与原件核对回看、手动复查及按人 ZIP 导出；后端离线时诚实提示「未连接本地 healthd / 未上传」，绝不显示虚假绿灯）。

---

## 4. 隐私与安全声明

- 本仓库**严禁提交任何真实个人健康资料、真实病历影像、录音或密钥**，所有开发与演示统一使用 `tests/fixtures/synthetic/` 中的虚构合成数据。
- 真实病历上线前必须 100% 满足 [AGENTS.md](AGENTS.md) 中的五条上线暂停红线：零越权串人、零明文公开、空目录恢复演练通过、原件完整可溯源、外部模型未经同意零外发。
