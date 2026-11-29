# OwnCore.Health 服务端开发规范（`server/AGENTS.md`）

本文档约束 `server/`（Go 模块 `owncore.health/server`，二进制 `healthd`）的所有后端架构、数据访问、鉴权、日志与测试规范。开发前须同步遵守仓库根目录 `AGENTS.md` 与 `docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md`。

## 1. 运行环境与技术栈硬约束

- **纯 Go 零 CGO（Mandatory `CGO_ENABLED=0`）**：
  - 开发环境（Windows）不依赖 GCC/Clang，生产目标为家庭 Linux 服务器 / NAS。
  - 所有编译、静态检查与测试必须通过 `CGO_ENABLED=0` 验证。
  - SQLite 驱动统一采用纯 Go 实现的 `modernc.org/sqlite`（驱动名 `"sqlite"`），**严禁引入依赖 CGO 的驱动（如 `mattn/go-sqlite3`）**。
- **单权威数据源（Single Source of Truth）**：
  - `healthd` 是唯一允许读写 SQLite 权威数据库与私有附件目录的进程。
  - 禁止客户端直连 SQLite，禁止经网盘同步活动数据库文件。
  - 客户端形态为桌面 Web、Android 移动 H5/PWA（`clients/web/`）与 M3 Android 原生客户端（`clients/mobile/`）；不建设微信小程序端，避免第三方审核与托管链路带来隐私暴露。
- **显式 SQL（Explicit SQL via `database/sql`）**：
  - 统一使用标准库 `database/sql` 与显式参数化 SQL，禁用隐藏查询条件的 ORM，确保每条健康记录查询都显式带入 `person_id` 边界与权限过滤。
- **SQLite 必选 PRAGMA**：
  - 每次打开数据库连接必须确保生效：
    - `PRAGMA foreign_keys = ON;`
    - `PRAGMA journal_mode = WAL;`
    - `PRAGMA busy_timeout = 5000;`
- **嵌入式数据库迁移（Embedded Migrations）**：
  - 统一使用 `github.com/pressly/goose/v3` 与 `//go:embed *.sql`（见 `server/migrations/`）。
  - 每个迁移脚本必须包含完整的 `-- +goose Up` 与 `-- +goose Down`，且在合入前必须在临时目录/副本库验证「升级 → 回滚 → 再次升级」全流程无错。
- **HTTP 路由**：
  - 使用 `github.com/go-chi/chi/v5`，保持中间件精简、可测试、无隐式全局状态。

## 2. 授权边界与跨人隔离（上线红线）

- **账户不等于档案（Account ≠ Person）**：
  - `Account` 是操作者身份，`Person` 是健康资料所属人。
  - 成年人之间默认零可见性，所有跨成员访问必须来自显式 `grants` 记录，且支持随时撤销与过期失效。
- **服务端强制 Grant 校验**：
  - 所有 `/v1/persons/{id}/*` 以及按 `importId`、`attachmentId` 访问资源的接口，**必须在服务端解析并校验当前操作者的有效 `Grant`**（校验 `person_id`、`role`、`scopes_json`、`expires_at`、`revoked_at`）。
  - 任何前端传入的过滤参数都不能替代服务端鉴权；撤销或过期后必须立即拒绝后续读取与新上下文装载。
- **`system_admin` 严格最小权限**：
  - `accounts.is_system_admin` 仅限运维与账户生命周期管理，**绝不赋予对成年人医疗档案、附件或导入任务的隐式访问权**。
- **最小权限角色（Least-Privilege Roles）**：
  - `owner`：本人档案完全管理与授权/撤权。
  - `guardian`：受监护成员管理与授权。
  - `caregiver`：可记录照护与打卡，**不可转授权限或删除档案**。
  - `viewer`：限定范围与有效期的只读访问。
  - `agent`：独立作用域，默认仅可读取已确认摘要（confirmed summaries）；读取原件（raw attachment）与写入候选（candidate write）必须单独显式授权；严禁外部 Agent 直连数据库。
- **按人去重隔离（Per-Person Dedup Only）**：
  - 附件哈希唯一约束严格为 `UNIQUE(person_id, sha256)`，**严禁在 `sha256` 上建立全局唯一约束或跨人查重**，防止不同档案通过重复上传提示探知他人文件是否存在。

## 3. 附件存储、配置与日志安全

- **私有附件目录（Private Attachment Storage）**：
  - 原始图片、PDF、音频统一存放在 `attachments_dir` 私有目录，**严禁使用静态文件服务器公开暴露**（不得挂载 `http.FileServer` 到附件目录）。
  - 附件下载必须经过身份认证、目标 `person_id` 的 `Grant` 校验、路径穿越防护以及审计日志记录。
- **结构化日志零 PHI / 零密钥**：
  - 使用标准库 `log/slog` 输出结构化日志。
  - HTTP 访问日志**仅允许记录** `request_id`、`method`、`path`、`status`、`duration_ms` 等非敏感元数据。
  - **严禁在日志中打印**：病历正文、化验指标、患者姓名、查询参数（Query String）、请求体/响应体、附件内容、JWT 密钥、加密密钥或访问令牌。
- **配置与凭据分离**：
  - 非敏感应用配置集中存放于 JSON 配置文件（参见 `server/config.example.json`），**严禁在 JSON 配置文件或代码中存放任何密钥/凭据**。
  - 敏感凭据（`HEALTHD_JWT_SECRET`、`HEALTHD_ATTACHMENT_KEY` 等）仅通过环境变量注入，并禁止通过日志、`fmt.Stringer` 或 `/v1/meta` 泄露。
- **备份与还原演练红线（Launch-Stop Redline #3）**：
  - 启用真实病历前，必须完成「SQLite 一致性备份 + 私有附件 SHA-256 清单 → 恢复至全新空目录 → 校验全部附件 SHA-256 摘要、记录/复查关联与跨人权限隔离」完整闭环演练；未验证成功还原前，**严禁上线真实健康资料**。
  - 备份与加密密钥必须分离存放，严禁将明文数据库或解密密钥随异机备份一并存储。

## 4. 医疗数据契约与离线/无模型可用性

- **三类时间严格区分**：
  - `occurred_at`（事件发生时间）、`sampled_at` + `sampled_tz`（检测/采样时间及原时区）、`recorded_at`（资料录入/整理时间）禁止混用。
- **观察值与设备导入保真**：
  - 完整保留 `value_raw`、`unit_raw`、`ref_range_raw`、`source_device`、`context_tag`（如 `fasting` / `postprandial` / `unknown`）。
  - 不同来源或未可靠换算的单位禁止静默合并；设备去重严格使用部分唯一索引 `UNIQUE(person_id, source_device, dedup_key) WHERE dedup_key IS NOT NULL`，不按同一分钟合并真实读数。
- **用药、复查与生活目标边界**：
  - `dose_events.status` 严格区分 `taken` / `skipped` / `snoozed` / `backfilled` / `unknown`；未打卡记录为 `unknown`，不等于漏服；不自动生成补服建议；停药仅终止未来计划，不删除历史记录。
  - `follow_ups.date_source` 严格区分 `doctor_explicit` / `user_set` / `inferred_pending`；推测日期未经本人确认不得视为正式医嘱。
  - `care_goals.is_medical_order` 默认 `0`；无医生依据的饮食忌口或生活约定不得标为医嘱。
- **原件溯源与版本化**：
  - 原件与结构化结果分别版本化；事实通过 `source_refs` 定位至页码（`page_number`）、图片区域（`bbox_json`）或录音时间段（`audio_start_ms` / `audio_end_ms`）；修改记录写入 `revisions` 保留历史版本。
- **默认离线与算力隔离**：
  - 算力调用统一经 `internal/compute.ComputeAdapter` 适配，默认注入 `DisabledAdapter`；关闭所有模型时，录入、查阅、趋势、提醒与导出仍须完整可用。
  - 算力凭据严禁下发给客户端；未经用户明确同意，严禁向外部模型外发真实病历资料。

## 5. 本地验证与提交流程

- 在 `server/` 目录下执行自检（Windows PowerShell 5.1）：
  ```powershell
  $env:CGO_ENABLED="0"; go vet ./...; go test -v ./...; go build -o ./tmp-healthd.exe ./cmd/healthd; Remove-Item ./tmp-healthd.exe
  ```
- 测试必须使用 `t.TempDir()` 与合成数据（Synthetic Data），严禁将真实病历、真实个人身份信息或生产库文件写入仓库。
