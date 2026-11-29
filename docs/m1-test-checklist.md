# OwnCore.Health｜M1 首个纵向切片验收测试清单

> **适用范围**：本清单用于在 M1 编码完成后执行可复跑的端到端验收放行（对应 [docs/requirements.md](requirements.md) 第 10.2 节与基线 v0.2 第 5、6 节）。
> **核心原则**：**禁止用截图证明权限有效**，**禁止用模拟回调证明设备联通**，**严禁在测试中使用任何真实病历或个人隐私数据**。所有用例均使用 [tests/fixtures/synthetic/](../tests/fixtures/synthetic/README.md) 提供的合成数据。

---

## 0. 合成测试人设与前置准备

### 0.1 固定合成账号与档案（与 `tests/fixtures/synthetic/profiles.json` 一致）

| 测试账号 | 角色 / 权限配置 | 关联档案（`person_id`） | 用途 |
|---|---|---|---|
| **Account A**（主力家庭账号） | 对 `林明远` 为 `owner`；对 `林小禾` 为 `guardian` | `person_lin_mingyuan`（成年人：林明远）<br>`person_lin_xiaohe`（受监护儿童：林小禾） | 验证双档案切换、移动采集、桌面查看、原件回看、手动复查与按人导出 |
| **Account B**（隔离第三方成年人） | 对 `周启航` 为 `owner`；**对 Account A 旗下档案零 `Grant`** | `person_zhou_qihang`（成年人：周启航） | 验证跨人 API 拒绝、附件下载拒绝、导出拒绝与跨人查重零泄露 |
| **Account C**（受限临时账号，按需创建） | 由 Account A 临时授予 `林明远` `viewer` 或 `caregiver` 权限，随后撤销 | `person_lin_mingyuan` | 验证最小权限限制（不可委托/不可删档）及撤权即时生效 |
| **Account SysAdmin**（运维账号） | `is_system_admin = 1`，**对任何成年人档案零 `Grant`** | 无健康档案授权 | 验证 `system_admin` 不可越权查看成年人病历或原件 |

### 0.2 测试环境隔离与启动前置

- [ ] 使用独立测试数据目录（如 `./tmp-m1-test-data`，与开发/生产目录完全隔离）。
- [ ] 配置 `compute_enabled: false`（关闭所有 AI/模型），验证 M1 全链路在无模型、无外网模型依赖下完整可用。
- [ ] 密钥仅通过环境变量注入（`HEALTHD_JWT_SECRET`、`HEALTHD_ATTACHMENT_KEY`），确认 `config.local.json` 中零密钥明文。
- [ ] 后端编译与单测通过（Windows PowerShell）：
  ```powershell
  cd server
  $env:CGO_ENABLED="0"
  go vet ./...; go test -v ./...
  ```
- [ ] 前端类型检查与构建通过：
  ```powershell
  cd clients/web
  pnpm typecheck; pnpm build
  ```

---

## 1. 服务启动基线与健康检查

| 编号 | 检查项 | 操作步骤 / 运行命令 | 通过标准 | 状态 |
|---|---|---|---|---|
| M1-01 | `healthd` 无 CGO 启动与迁移 | 设置 `HEALTHD_DATA_DIR=./tmp-m1-test-data` 后运行 `go run ./cmd/healthd` | 启动无报错，自动创建 SQLite 并应用 `goose` 迁移；日志确认 `PRAGMA foreign_keys = ON` 与 `WAL` | [ ] |
| M1-02 | `/healthz` 与 `/v1/meta` 校验 | `Invoke-RestMethod http://127.0.0.1:8080/healthz`<br>`Invoke-RestMethod http://127.0.0.1:8080/v1/meta` | `/healthz` 返回 `status: "ok", db: "ok"`；`/v1/meta` 返回 `auth_mode: "local"`, `compute_enabled: false`，外部未就绪能力仍明确标为 `external-unready` | [ ] |
| M1-03 | 前端离线态诚实展示 | 暂不启动 `healthd`，打开桌面/移动 Web | 页面显示中性/琥珀色「未连接本地 healthd」，**严禁显示绿色健康状态徽章** | [ ] |

---

## 2. 本地登录与双虚构档案上下文隔离

| 编号 | 检查项 | 操作步骤 | 通过标准 | 状态 |
|---|---|---|---|---|
| M1-04 | Account A 登录与双档案建立 | 以 Account A 登录，确认或创建 `林明远`（`owner`）与 `林小禾`（`guardian`）两份档案 | `GET /v1/auth/me` 返回 Account A；`GET /v1/persons` 仅返回这两份档案，不包含 `周启航` | [ ] |
| M1-05 | 顶部上下文标识明确 | 桌面端与移动端分别查看 `林明远` 与 `林小禾` | 顶部栏清晰显示「当前查看/记录：林明远 · 资料更新至：…」；空白档案显示中性「暂无资料」（图标 + 文字，**无健康绿灯**） | [ ] |
| M1-06 | 成员切换全局同步 | 在 `林明远` 与 `林小禾` 间切换（含同日就诊合成记录） | 卡片、时间线、复查列表与附件下载权限同步切换，绝不出现前一位成员的残留数据或缓存串屏 | [ ] |

---

## 3. Android 移动 Web 采集、幂等防重与断网诚实提示

> 请在验收签核表中如实记录真机 Android 机型、系统版本与浏览器版本（经局域网或 Tailscale 受控通道访问测试 `healthd`）。

| 编号 | 检查项 | 操作步骤 | 通过标准 | 状态 |
|---|---|---|---|---|
| M1-07 | 移动采集极速入口布局 | 在 Android 手机浏览器打开移动 Web | 首页突出显示选人栏与快捷入口（「拍资料」/手填记录），**非缩小版桌面仪表盘**；单手可达 | [ ] |
| M1-08 | 拍照/上传合成报告并手填 | 选中 `林明远`，通过手机拍摄或选择合成报告文件，同时录入就诊日期（`occurred_at`）、检测日（`sampled_at`）与简短症状自述，点击提交 | 返回 `201/202` 与 `import_id`，上传成功后即可离开，无需填写长表；页面记录整理日（`recorded_at`） | [ ] |
| M1-09 | `Idempotency-Key` 重试防重 | 使用**相同 `Idempotency-Key`** 重复发送同一上传或记录创建请求 2 次（可用 `Invoke-RestMethod` 或 Playwright 模拟弱网重放） | 服务端返回幂等结果，SQLite 中**仅存在 1 条记录与 1 份附件**，不产生重复行 | [ ] |
| M1-10 | 断网态诚实提示 | 在 Android 浏览器开启飞行模式或断开与 `healthd` 连接后尝试提交 | 前端显式提示「未上传 / 未连接服务」，保留待重试提示，**绝不显示“已保存”假成功** | [ ] |

---

## 4. 人名冲突强制拦截与人工核对发布

| 编号 | 检查项 | 操作步骤 | 通过标准 | 状态 |
|---|---|---|---|---|
| M1-11 | 人名冲突阻断测试 | 使用合成错名样本（原件姓名「林明渊」，目标档案「林明远」）发起导入 | `ImportJob` 标记 `name_mismatch` 告警，界面强制弹窗/横幅拦截并要求人工核对，**绝不自动归档或静默发布** | [ ] |
| M1-12 | 人工核对发布与三日期留痕 | 在原件核对页对照原件确认归属人、`occurred_at`、`sampled_at` 与关键摘要后点击「确认并发布」 | `POST /v1/imports/{importId}/confirm` 成功，`ImportJob.status` 由 `needs_review` 变为 `confirmed`，生成 `SourceRef` 与 `confirmation_status: confirmed` 的结构化记录；修订后原版保留在 `revisions` | [ ] |
| M1-13 | 损坏文件容错测试 | 尝试上传 0 字节损坏 PDF 合成样本 | 单件明确报错（可读错误码）且支持重试/放弃，不导致 `healthd` 崩溃，不影响其他正常记录 | [ ] |

---

## 5. 跨端查看、原件精准回看与重启持久化

| 编号 | 检查项 | 操作步骤 | 通过标准 | 状态 |
|---|---|---|---|---|
| M1-14 | 桌面端查看手机提交内容 | 在桌面浏览器以 Account A 打开 `林明远` 时间线 | 完整展示刚才手机端提交的就诊、记录、三个区分日期、`confirmation_status` 与来源标注 | [ ] |
| M1-15 | 重启持久化验证 | 完全终止 `healthd` 进程并重新启动，强制刷新桌面浏览器（Ctrl+F5） | 全部档案、就诊、原件与复查记录完整保留，无内存丢失 | [ ] |
| M1-16 | 原件精准回看与私有保护 | 1) 在时间线条目点击「查看原件」，调用 `GET /v1/persons/person_lin_mingyuan/attachments/{attachmentId}`<br>2) 剥离 `Authorization` 头或直接尝试静态路径访问该附件 | 1) 鉴权请求正常返回原件流，响应头含 `Cache-Control: private, no-store`，展示页码/定位信息<br>2) 未鉴权请求返回 `401`，且无任何公开静态 URL 可直接访问附件 | [ ] |

---

## 6. 手动复查事项生命周期

| 编号 | 检查项 | 操作步骤 | 通过标准 | 状态 |
|---|---|---|---|---|
| M1-17 | 创建两类来源复查 | 在 `林明远` 下分别手动创建：1) `doctor_explicit`（医生明确意见，关联上述就诊 `SourceRef`）；2) `user_set`（本人设置复查） | 两条复查在列表与详情中清晰区分来源标签，不与推测日期混淆 | [ ] |
| M1-18 | 状态区分与完成关联新报告 | 演示复查状态（`due` / `overdue` / `completed` / `cancelled`），将其中一条标记 `completed` 并关联一份新上传的合成报告 | 复查状态更新为 `completed` 并永久保留与新报告 `attachment_id`/`encounter_id` 的外键关联 | [ ] |

---

## 7. 跨人越权拒绝、查重隔离与系统管理员隔离（上线红线）

> **强制要求**：本节每一项均必须通过自动化测试（`go test` / Playwright / 脚本请求）留存实际 HTTP 状态码与响应体摘要，**不得仅凭前端页面截图宣称通过**。

| 编号 | 检查项 | 执行方式（示例） | 通过标准（红线） | 状态 |
|---|---|---|---|---|
| M1-19 | Account B 跨人读取记录被拒 | 使用 Account B（`周启航`）的 Token 请求：<br>- `GET /v1/persons/person_lin_mingyuan/timeline`<br>- `GET /v1/persons/person_lin_mingyuan/encounters`<br>- `GET /v1/persons/person_lin_mingyuan/follow-ups` | 全部返回 **`403 Forbidden`**（或按策略返回 `404` 且零元数据泄露），响应体不含任何 `林明远` 数据 | [ ] |
| M1-20 | Account B 跨人查看导入与下载附件被拒 | 使用 Account B Token 请求：<br>- `GET /v1/imports/{lin_import_id}`<br>- `GET /v1/persons/person_lin_mingyuan/attachments/{lin_attachment_id}`<br>- `POST /v1/persons/person_lin_mingyuan/export` | 全部返回 **`403`**（或 `404`），绝不返回文件字节、文件名、摘要或任务状态 | [ ] |
| M1-21 | **跨人附件查重隔离** | 1) Account A 在 `林明远` 下上传合成报告 `blood_test_2026-09-12.pdf`<br>2) Account A 再次向 `林明远` 上传同字节文件<br>3) Account B 向 `周启航` 上传**完全同字节（相同 SHA-256）**的文件 | 2) 同一档案触发档案内重复提示<br>3) Account B 上传**正常成功**并独立存盘，**绝不提示重复，绝不暴露 Account A 是否拥有该文件** | [ ] |
| M1-22 | **`system_admin` 零成人病历访问权** | 使用无 `Grant` 的 `Account SysAdmin` Token 访问 `林明远` 的时间线与附件端点 | 全部返回 **`403 Forbidden`**；审计表记录越权尝试且无 PHI | [ ] |
| M1-23 | 角色最小权限与撤权即时生效 | Account A 授予 Account C `viewer`（或 `caregiver`）权限 -> 验证受限能力（`caregiver` 不可授权他人或删档；`viewer` 不可写记录） -> Account A 撤销该 `Grant` -> 立即用 Account C 原 Token 再次读取 | 撤销后**立即返回 `403`**，无法继续读取原档案或下载附件 | [ ] |

---

## 8. 隐私日志与零未授权外部模型验证（上线红线）

| 编号 | 检查项 | 操作步骤 | 通过标准（红线） | 状态 |
|---|---|---|---|---|
| M1-24 | 日志零 PHI、零凭据扫描 | 完成上述全部操作后，检查 `healthd` 完整日志输出，搜索合成人名（`林明远`、`林小禾`、`周启航`）、症状文本、JWT 密钥、Bearer Token | 命中数必须为 **0**；日志仅含 `request_id`、`method`、`path`、`status`、`duration` 与错误码 | [ ] |
| M1-25 | 无外部 LLM 外发流量验证 | 在 `compute_enabled: false` 下执行全部 M1 流程并检查出站网络/适配器调用计数 | 外部模型请求数严格为 **0**，所有功能完整可用 | [ ] |

---

## 9. 按人导出与空目录一致性备份恢复演练（上线红线）

| 编号 | 检查项 | 操作步骤 | 通过标准（红线） | 状态 |
|---|---|---|---|---|
| M1-26 | 按人导出完整性 | Account A 调用 `POST /v1/persons/person_lin_mingyuan/export` | 生成导出包，包含 `林明远` 的结构化数据、全部私有附件与 `manifest.json`（含每个附件的 `sha256` 校验值）；**不包含** `林小禾` 或 `周启航` 的任何记录 | [ ] |
| M1-27 | 一致性备份并还原到**全新空目录** | 1) 对当前运行中的 SQLite 执行一致性在线备份（如 `VACUUM INTO` 或 SQLite backup API）并连同附件目录及 SHA-256 清单归档<br>2) 新建全新空目录 `./tmp-m1-restore-verify/`，仅将备份还原至此目录<br>3) 以 `HEALTHD_DATA_DIR=./tmp-m1-restore-verify/` 启动全新 `healthd` 实例 | 新实例正常启动，`/healthz` 返回 `ok` | [ ] |
| M1-28 | 恢复后三项强校验 | 在恢复后的实例上依次验证：<br>1) **附件摘要校验**：逐件重算还原目录内所有附件 SHA-256 并与清单及数据库比对<br>2) **业务关联校验**：验证 `林明远` 的就诊 -> 原件（`SourceRef`）-> 复查（含完成关联新报告）全部完整打开<br>3) **权限隔离校验**：Account B 再次尝试读取 `林明远` 记录与附件 | 1) 全部 SHA-256 100% 匹配<br>2) 全部关联与原件回看完整无损<br>3) Account B 仍被 `403` 拒绝 | [ ] |
| M1-29 | 迁移回滚演练 | 在可还原副本上执行 `goose down` -> `goose up` 演练并记录旧版本恢复步骤 | 回滚与重升均零报错，恢复步骤记录于 [docs/progress.md](progress.md) | [ ] |

---

## 10. M1 验收签核记录模板（执行时填写）

- **验收日期**：`YYYY-MM-DD`
- **执行人 / 评审人**：`<姓名>`
- **后端环境**：OS `<Windows / Linux>` · Go `<版本>`（`CGO_ENABLED=0`）· SQLite 驱动 `modernc.org/sqlite`
- **前端与真机环境**：Node `<版本>` · pnpm `<版本>` · 桌面浏览器 `<名称/版本>` · Android 真机 `<品牌机型 / Android 版本 / 浏览器版本>`
- **自动化验证命令与输出摘要**：
  - `go test -v ./...`：`待运行`
  - `pnpm typecheck; pnpm build`：`待运行`
  - `playwright test tests/e2e/health-flow.spec.ts`：`待运行`
- **五条上线暂停红线核查**：
  - [ ] 无越权或串人（含跨人查重隔离与 `system_admin` 隔离）
  - [ ] 无数据明文公开与公网网关混部
  - [ ] 已完成空目录一致性恢复演练并通过三项强校验
  - [ ] 全部已确认记录可回看原件且保留修订版本
  - [ ] 外部模型默认关闭且未经同意零外发
- **最终结论**：`[ ] 通过，放行进入 M2` / `[ ] 阻塞，需修复以下问题：...`
