# AGENTS.md｜OwnCore.Health 仓库级协作与工程约束

本文件是 `OwnCore.Health`（个人与家庭健康档案）仓库的权威 AI Agent 与开发者协作规范。所有在本仓库工作的代理与工程师在修改代码、文档或测试前，必须阅读并严格遵守本规范。

> **子目录专项规范**（修改对应目录前必读）：
> - 后端 Go 服务规范：[server/AGENTS.md](server/AGENTS.md)
> - 前端 Web 工程规范：[clients/web/AGENTS.md](clients/web/AGENTS.md)
>
> **核心基线文档**：
> - 活需求与架构基线（含 ADR-01–ADR-11）：[docs/requirements.md](docs/requirements.md)
> - OpenAPI 3.1.0 契约：[docs/api/openapi.yaml](docs/api/openapi.yaml)
> - 低保真交互与原型流程：[docs/ui-flows.md](docs/ui-flows.md)
> - M1 验收测试清单：[docs/m1-test-checklist.md](docs/m1-test-checklist.md)
> - 里程碑进度日志：[docs/progress.md](docs/progress.md)
> - 原始交接基线归档（只读，禁止修改）：[docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md](docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md)

---

## 1. 架构铁律：单一权威数据源

1. **单一权威 Go + SQLite 服务**：整个系统只在权威主机（生产目标为家庭 Linux 服务器 / NAS，开发阶段在 Windows 本地运行）上部署一套 Go 服务（`server/cmd/healthd`），使用本地持久化 SQLite 数据库与受保护的私有附件目录存储照片、PDF 与音频。
2. **禁止多权威库与网盘同步数据库**：所有客户端（桌面 Web、Android 移动 H5/PWA、未来 M3 Tauri 桌面端与 Android 原生 App）统一通过版本化 HTTP API 与 `healthd` 通信；严禁通过网盘同步活动 SQLite 数据库，严禁在桌面或移动端另起第二套权威健康库。
3. **无外网网关混部与拒绝第三方托管薄端（ADR-09）**：远程访问必须经受控 HTTPS 入口或私有隧道（如 Tailscale），健康库严禁挂载至公网博客或公开内容网关；明确放弃微信小程序（规避第三方审核与宿主托管导致的健康隐私外泄风险），移动端薄入口统一采用自托管 Android 移动 H5/PWA（`clients/web/`）+ M3 Android 原生 App（`clients/mobile/`）。
4. **OwnCore 当前未就绪的显式隔离**：M0/M1 使用独立本地认证与显式 `Grant` 授权表，服务端预留 `AuthProvider` 与 `ComputeAdapter` 抽象接口。任何代码与文档不得假定 OwnCore 身份或算力服务已上线。

---

## 2. 五条不可协商的上线暂停红线（Launch-Stop Redlines）

触发以下任意一条，**严禁真实病历上线**，必须立即停止推进并修复验证：

1. **越权或串人（Cross-Person Access）**：任意普通账户、受限角色或无 `Grant` 的 `system_admin` 能够读取、搜索、下载或修改未授权 `Person` 的记录、附件、导入任务、摘要或导出包。
2. **数据明文公开（Plaintext Exposure）**：SQLite 数据库、私有附件或异机备份未采用加密/访问隔离即暴露；私有附件被放入公开静态目录可免鉴权访问；或服务被误挂到公网网关。
3. **备份未成功还原（Unverified Backup Restore）**：未演练“SQLite 一致性备份 + 附件清单 -> 恢复到全新空目录 -> 校验全部附件 SHA-256 摘要、记录关联与权限隔离”全闭环，不得启用真实数据。
4. **无法回看原件（Broken Source Traceability）**：结构化就诊、观察值、诊断、用药或复查记录丢失 `source_ref_id` 溯源链，无法定位到原件页码、图片区域或录音时间戳，或修改记录时覆盖销毁了前版（`Revision`）。
5. **外部模型未经同意收到资料（Unauthorized External LLM Transmission）**：默认必须关闭外部模型调用（`compute_enabled: false`）；在用户未明确阅读服务方、资料范围与目的并显式同意前，严禁将任何健康资料或录音发往外部模型/算力服务。

---

## 3. 隐私、安全与日志规则

1. **仓库内绝对禁止真实病历与敏感凭据**：
   - 开发与测试**只能使用合成资料**（集中存放于 `tests/fixtures/synthetic/`），严禁提交任何真实病历、真实个人姓名/身份证/医保号、真实检查图片/PDF/录音或真实账号凭据。
   - 合成测试基准人设统一为：`林明远`（Account A `owner`）、`林小禾`（Account A `guardian`）、`周启航`（Account B `owner`，对 Account A 零授权）。
2. **日志零 PHI、零凭据**：
   - 应用日志、HTTP 访问日志与错误堆栈只能记录请求 ID、方法、路径模板、状态码、耗时与错误码，**严禁输出病历正文、人名、检验数值、备注、OCR/转写文本、JWT/加密密钥或令牌**。
3. **按人隔离去重（Per-Person Dedup Isolation）**：
   - 附件哈希查重必须严格限定在单个 `person_id` 范围内（`UNIQUE(person_id, sha256)`），严禁全局 `UNIQUE(sha256)`，防止任何账号通过上传相同文件探测他人是否持有某份病历。
4. **凭据与配置分离**：
   - 应用配置统一放在 JSON 文件（参考 `server/config.example.json`），密钥与凭据（如 `HEALTHD_JWT_SECRET`、`HEALTHD_ATTACHMENT_KEY`）只允许通过环境变量注入，严禁写入配置文件、提交到 Git 或下发至任何前端客户端。
5. **Account 与 Person 严格分离，最小权限原则**：
   - `Account` 是操作者，`Person` 是健康资料所属人，绝不能等同；成年人独立授权，不默认家庭成员彼此可见。
   - `Grant` 角色严格限定为：`owner`、`guardian`、`caregiver`（可记录打卡/体征，不可委托权限或删除档案）、`viewer`（限范围+有效期只读）、`agent`（独立作用域，默认仅读已确认摘要；原件阅读与候选写入须单独显式授权，禁止直连数据库）。
   - `system_admin` 仅负责系统运维与账号生命周期，对成年人健康档案**没有任何隐式访问权限**。

---

## 4. 医疗安全与交互红线

1. **缺失数据绝不标“健康绿灯”**：无数据时显示中性「暂无资料」，禁止用绿色徽章或“正常”误导用户。
2. **颜色不是唯一信号**：所有状态（有关联记录、需复查、报告标注异常、暂无资料、待核对等）必须同时配图标/符号与明确中文文案。
3. **用药状态语义不可混淆**：
   - 未打卡 = `unknown`（未知），**不等于漏服**；已发送通知 **不等于已服药**。
   - 漏服时**绝不自动给出补服剂量建议**。
   - 停药操作只终止未来计划，**绝不删除或篡改历史用药计划与实际执行记录**。
4. **医嘱与家庭自记严格区分**：
   - 没有医生依据的饮食/忌口或生活约定（`is_medical_order = false`）**绝不可展示为医嘱**。
   - 本人录入与患者自述**不可冒充医生诊断**；文档与录音摘要必须区分患者自述、医生意见与模型摘要。
   - 日常生活目标（`CareGoal`）默认每人先选 1 件、最多 3 个活跃目标，此上限不适用于处方、就医与复查提醒。
5. **导入核对与单位安全**：
   - 人名冲突（例如原件姓名「林明渊」与目标档案「林明远」不符）必须**强制人工复核**，严禁按相似姓名自动分档。
   - OCR 误读小数点、药量、单位存疑时必须高亮拦截，**绝不静默发布**；缺失字段留空，不得臆测补全。
   - 不同测量来源与单位（如指尖血糖 `mmol/L` vs CGM `mg/dL`，医院血清尿酸 `μmol/L` vs 家用仪器 `mg/dL`）保存原值与原单位，未经可靠换算不得混画；不按“同一分钟”合并两个真实设备读数。
   - 全身性指标（血糖、尿酸等）归入「代谢专区」，不得错误映射为胰腺等单一器官病变。
6. **无模型/断网完全可用与急症边界**：
   - 关闭所有 AI/模型能力时，录入、查阅、趋势、提醒、导出必须 100% 正常工作。
   - 客户端断网时必须显式提示「未上传」，严禁冒充已保存。
   - 遇到急症或危险体征仅提示及时就医，绝不以 Agent 或推送通知替代医护人员。
7. **顶级生产力视觉美学与严格零 Emoji 铁律（ADR-10）**：
   - 桌面端与移动端 UI（含全部线框图）必须遵循 **Linear / Notion / Apple Health** 级精炼设计：默认 Apple/Notion 清晰浅色主题，支持一键切换 Linear 精炼暗色主题并持久化；采用 1px 发丝边框（hairline borders）与克制留白；所有医学数值、剂量、日期与计数强制使用等宽数字（`tabular-nums`）；使用 1.5px 描边单色矢量图标（Lucide / SVG）搭配明确中文文本。
   - **严格零 Emoji（Strict Zero Emojis）**：前端 UI、渲染文本、SVG 图标与全部线框图中严禁出现任何 Emoji 或杂项符号/装饰符号（正则 `[\U0001F300-\U0001FAFF\u2600-\u27BF]` 命中数必须严格为 0）。
8. **移动端身体基础状况与用药影响指标曲线（ADR-11）**：
   - Android 移动 H5/PWA（`clients/web/`）与未来 M3 Android 原生 App（`clients/mobile/`）均在「概况」视图展示**身体基础状况四态卡 + 指标趋势曲线叠加用药计划/服药打卡标记**，帮助用户直观观察用药前后指标变化的时间关联。
   - 曲线必须严格按 `(metric_code, unit_raw, source_device)` 分轨（绝不混画 `mmol/L` 与 `mg/dL`），显式声明仅作时间关联参考、**绝不自动建议调整剂量**，并坚守 `unknown` 不等于漏服的语义红线。

---

## 5. 目录边界与阶段自律

| 目录 / 文件 | 当前状态与职责 | 禁止事项 |
|---|---|---|
| `docs/baseline/` | 原始 v0.2 交接基线归档 | **只读归档，禁止覆盖或修改** |
| `docs/` | 活需求规格、OpenAPI 3.1.0、交互原型（含 6 张零 Emoji SVG）、验收清单与进度日志 | 禁止将未实测接口标为“已联调” |
| `server/` | Go 1.26 (`owncore.health/server`)，纯 Go SQLite (`CGO_ENABLED=0`) | 禁止引入 CGO 依赖；禁止日志输出 PHI 或明文密钥 |
| `clients/web/` | React 19 + TS + Vite + Tailwind v4 (`@owncore-health/web`)，覆盖桌面 Web 与 Android 移动 H5/PWA | 禁止内嵌模型密钥；禁止用缩小桌面端充当手机采集页；严禁出现 Emoji |
| `tests/` | 合成测试数据（`fixtures/synthetic/`）与 E2E 蓝图 | 严禁放入任何真实医疗文档或个人隐私 |
| `clients/desktop/`、`clients/mobile/` | M3 阶段端侧能力规划占位（当前仅保留边界 README；微信小程序已按 ADR-09 永久放弃并移除） | **M0/M1/M2 阶段禁止提前编写 M3 客户端工程代码** |

- **未实测不宣称**：凡未在真机/真实服务跑通的能力（OwnCore 身份与算力、Android 原生后台通知、蓝牙/厂商健康接口），统一标注为 `external-unready` 或“未联调”，严禁以模拟回调充当连通证明。

---

## 6. 开发工作流、Git 规范与里程碑门禁

1. **分支与提交规范**：
   - 默认主分支为 `main`。
   - 所有提交必须遵循 **Conventional Commits**（例如：`feat(m1): implement local auth and person grants`、`docs(api): align openapi 3.1 schema`、`fix(auth): enforce per-person grant check`）。
   - 文档、注释与界面文案以**中文为主、关键技术术语保留英文**（如 `Person`、`Grant`、`SourceRef`、`Idempotency-Key`）。
2. **本地开发环境约束**：
   - 后端 Go 命令在 Windows 下固定使用 `CGO_ENABLED=0`（无需 GCC/Clang）；PowerShell 5.1 中使用 `;` 分隔命令。
   - SQLite 迁移变更必须先在可还原副本演练 `goose up` -> `goose down` -> `goose up` 回滚闭环。
3. **按验收门禁放行（不按页面数量报完成）**：
   - 每阶段完成后必须在 [docs/progress.md](docs/progress.md) 如实记录：运行命令、实际输出、失败原因、验证环境、可复跑演示路径与下阶段范围。
   - **禁止用截图证明权限有效**；权限隔离、跨人拒绝、备份恢复必须有可复跑的自动化测试或明确 HTTP 状态码与校验结果支撑。
   - 每阶段放行前必须完成自动化校验并经用户评审确认，严禁跳过安全与空目录恢复演练直接上线真实病历。
