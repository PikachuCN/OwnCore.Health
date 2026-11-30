# OwnCore.Health｜需求与架构基线规格（活文档）

> **文档状态**：`M1 活需求基线（含 ADR-01 至 ADR-13 确认决策）` · 建议中文展示名：**个人与家庭健康档案**
> **溯源关系**：本文档以只读归档的原始交接书 [docs/baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md](baseline/OwnCore.Health_产品需求与开发交接书_v0.2.md) 为起点，整合 M0/M1 评审已确认决策，作为 M1–M5 研发、接口契约（[docs/api/openapi.yaml](api/openapi.yaml)）、交互设计（[docs/ui-flows.md](ui-flows.md)）与验收清单（[docs/m1-test-checklist.md](m1-test-checklist.md)）的统一活基线。

---

## 1. 产品目标与业务边界

### 1.1 核心目标：平时记得快，就医时找得全

- 手机在一次操作里把一份检查报告、处方单、症状口述或体征数值归给正确的人；上传成功即可离开，不必现场填写长表。
- 过几个月仍能准确回答：**「当时医生怎么说、我实际上怎么做、有没有到复查时间」**，点一下就能回到原件对应页码、图片区域或录音时间戳。
- 健康分支持有健康事实，OwnCore 负责未来身份与授权衔接，受控算力负责可选推理，Agent 只是访问入口之一。**即使关闭所有 AI 模型，录入、查阅、趋势、提醒、导出仍 100% 可用。**

### 1.2 服务对象与严格非范围（Out of Scope）

- **首版服务对象**：本人、家庭受监护成员（如未成年子女、需照护长辈）以及经本人明确授权的其他人。
- **身份与档案解耦**：`Account`（账户）是操作者，`Person`（健康档案）是健康资料所属人，绝不能等同。**成年人独立授权、可随时撤销，不默认家庭成员彼此可见。**
- **严禁越界场景**：不做公共患者社区平台、医院 HIS、在线互联网诊疗或急危重症监护；任何面向公众开放计划须另行评估隐私法规、平台合规与医疗业务资质。

---

## 2. 已确认架构决策（ADR-01 至 ADR-13 汇总）

| 编号 | 决策主题 | 确认方案 | 约束与影响 |
|---|---|---|---|
| ADR-01 | 权威数据源与部署拓扑 | **单一 Go 服务（`healthd`）+ 本地持久化 SQLite + 私有附件目录**。生产目标为家庭 Linux 服务器 / NAS；开发阶段运行在 Windows 本地。 | 跨平台 `data_dir`；禁止网盘同步活动 SQLite；禁止桌面/移动端另起第二权威库。 |
| ADR-02 | 网络暴露与静态存储隔离 | 远程访问经**受控 HTTPS 入口或私有隧道（如 Tailscale）**；磁盘级加密 + 可选应用层附件加密（AES-256-GCM）。 | **严禁挂载到公网博客网关**；原件严禁放公开静态目录。 |
| ADR-03 | 服务端技术栈（`server/`） | Go 1.26、模块 `owncore.health/server`、`chi` 路由、`modernc.org/sqlite`（纯 Go，`CGO_ENABLED=0`，无 GCC 依赖）、`database/sql` 显式 SQL、`goose` 嵌入式迁移。 | 开启 `PRAGMA foreign_keys = ON`、`WAL`、`busy_timeout = 5000`；迁移变更须演练 `up -> down -> up`。 |
| ADR-04 | Web 前端技术栈（`clients/web/`） | React 19、TypeScript、Vite 6、Tailwind CSS v4、shadcn/ui 约定、TanStack Query、Three.js（`three`，纯离线 3D 人体图谱，WebGL 不可用自动降级 2D SVG）、pnpm、包名 `@owncore-health/web`（附 PWA Manifest）。 | 共享响应式页面服务桌面 Web、Android 移动 H5/PWA 与未来 M3 Tauri 2 桌面；手机采集页绝不能做成缩小版桌面仪表盘。 |
| ADR-05 | OwnCore 身份与算力状态 | **OwnCore 当前未就绪（`external-unready`）**。M0/M1 使用独立本地认证 + 显式 `Grant` 授权表；服务端预留 `AuthProvider` 与 `ComputeAdapter` 接口。 | 默认 `compute_enabled: false`；严禁假定 OwnCore 契约已上线或把外部凭据下发前端。 |
| ADR-06 | 首测移动设备与通知策略 | **Android 为首要移动设备**。M1/M2 先用自托管 Android 移动 H5/PWA 实测采集、概况与用药曲线；M2 独立验收网页内待办；原生本地用药通知留在 M3（若试用刚需允许前移真机小样）。 | 绝不用浏览器关闭后不可达的网页提示冒充系统级后台通知。 |
| ADR-07 | 授权模型（`Grant`） | 严格最小权限：`owner`、`guardian`、`caregiver`、`viewer`、`agent`；账号级 `system_admin` 仅限运维与账号生命周期。 | `system_admin` 对成年人健康档案**零隐式访问权限**；所有 `/v1/persons/{id}/*` 与 `/v1/imports/{id}` 必须服务端强制鉴权。 |
| ADR-08 | 仓库、文档与测试人设规范 | `main` 分支、Conventional Commits、中文为主+英文关键术语；v0.2 归档至 `docs/baseline/`；统一合成测试人设：`林明远`（Account A `owner`）、`林小禾`（Account A `guardian`）、`周启航`（Account B `owner`，对 A 零授权）。 | 仓库内零真实病历、零敏感凭据；日志零 PHI。 |
| ADR-09 | **放弃微信小程序薄入口** | **明确拒绝微信小程序及 `wechat_subscribe` 能力**：因第三方审核机制、宿主平台合规要求及外部托管通道存在健康隐私外泄与数据主权风险，彻底删除 `clients/miniprogram/` 及全部微信能力声明。 | 移动端薄入口统一为自托管受控访问的 **Android 移动 H5 / PWA（`clients/web/`）** + M3 阶段的 **Android 原生 App（`clients/mobile/`）**。 |
| ADR-10 | **温润粉彩编辑级视觉美学与严格零 Emoji 铁律** | 桌面端与移动端 UI 遵循**温润粉彩编辑级现代主义（Warm Pastel Editorial Modernism，汲取北欧 / Apple / Halden 审美）**：默认柔和微光薄雾画布（`#FAFAFC`）、柔彩环境晕染主卡（薰衣草雾、暖杏桃、柔腮红玫瑰；克制鼠尾草绿仅用于正向趋势）搭配纯白悬浮内卡（`rounded-[22px]` / `rounded-2xl`）、丝绒深梅主操作胶囊（`#231E30`）、轻字重超大主指标数字（`font-light`、`tabular-nums`）与宽舒空气感留白，配对称的温润深梅暗色主题（`#111017` / `#191722`）及 1.5px 单色矢量图标（Lucide / SVG）搭配明确中文文本。 | **严格零 Emoji**：前端代码、UI 文案、文档与全部 SVG 线框图中禁止出现任何 `[\U0001F300-\U0001FAFF\u2600-\u27BF]` 字符；颜色绝不是唯一信号；`暂无资料` 保持中性暖灰（`#F3F2F7` / `#7C788B`），**严禁标绿**。 |
| ADR-11 | **移动端身体基础状况与用药影响指标曲线（前移至 M1）** | Android 移动 H5/PWA（`clients/web/`）与未来 M3 Android 原生 App（`clients/mobile/`）均提供**身体基础状况四态卡 + 指标趋势曲线叠加用药计划/服药打卡事件标记**（`plan_started` / `plan_stopped` / `dose_taken` / `dose_backfilled` / `dose_skipped` / `dose_unknown`），方便观察用药前后指标变化趋势。 | 严格按 `series_key = metric_code\|unit_raw\|source_device` 分轨，绝不混画 `mmol/L` 与 `mg/dL` 或不同设备来源（仅共享同 `(unit_raw, source_device)` 的高压/低压可自动同轴联绘）；绝不自动建议调整剂量；未打卡保持 `unknown` 不等于漏服；相关后端 `overview` / `observations` / `medication-plans` / `dose-events` 接口前移至 M1 实现。 |
| ADR-12 | **分指标定制低摩擦输入工效学与快捷记录去噪** | 确立**严禁所有数值采用单一通用控件**、按指标特性定制最低摩擦录入器的核心原则：1) **`记数值` 仅精选 5 类居家高频日常自测**：**血糖**（测量时段优先动态切换参考区间：空腹 `3.9–6.1` vs 餐后 `3.9–7.8 mmol/L`，分色滑动条 + 微调 + 轻点直输 + 角落 `mmol/L \| mg/dL` 分轨）、**血压**（收缩压高压 + 舒张压低压 + 可选脉搏 `bpm` 同卡复合联动录入，强制高压 > 低压、联合分级标签、一次保存同步写入，绝不拆页）、**家用血尿酸**（默认中国家用仪常用 `μmol/L`，角落可切 `mg/dL`，均标 `home_uric_meter` 与医院 `hospital_lab` 分轨；按 `biological_sex` 显示参考线：女性 `≤360 μmol/L`、男性/成人 `≤420 μmol/L`；大号直输 + 粗步进色带滑块 `step=5` + 两级精密步进 `±50 / ±10 / ±1` 混合交互）、**体温**（`35.0–41.0 ℃` 发热分带滑动条 + 部位/退热快捷标签）、**体重**（`kg` 步进与滑动混合 + 与上次对比趋势提示，不误标异常红灯）；医院抽血化验、彩超与体检单统一引导至「拍资料」归档，不占用日常手录入口；2) **快捷记录页去噪**：顶部 4 Tab（`记数值 \| 记用药 \| 拍资料 \| 待核对`）将待核对队列从速记底部独立，隐藏十六进制幂等键与英文设备 code 等底层术语，默认单行紧凑时间选择（`刚刚 ▾`）；3) **`记用药` & `药品库`**：内置 8 大类可搜索家用药品库 + 本档案在用/曾用药物一键复用 + 一键 `已用 / 跳过 / 补记` 打卡；4) **`拍资料`**：首屏一键拍照/选文件投递区 + 快捷类型胶囊，采样日期、原件姓名核对与备注收纳在可展开抽屉中。 | 上次值记忆严格按 `personId` 隔离且登出即清，绝不跨人串值；底层仍静默携带 `Idempotency-Key`（血压复合写入采用确定性派生键）并保留原值、原单位与 `(metric_code, unit_raw, source_device)` 分轨纪律；严守 `unknown` ≠ 漏服、绝不自动建议补服、停药留史及原件人名冲突强制拦截等全部医疗安全红线。 |
| ADR-13 | **3D 交互式半透明人体图谱与 WebGL 自动降级（升级人体总览基线）** | 将人体总览从纯 2D SVG 升级为 **Three.js 3D 半透明温润瓷釉人体图谱**（`clients/web/src/components/BodyAtlas3D.tsx`，纯 `three`，100% 离线零版权程序化有机瓷釉建模 + 可选本地 `public/models/human.glb` 槽位，默认零外网/零 404 请求）：支持 360° 轨道旋转、`正面 / 背面 / 侧面` 快捷视角切换、平滑镜头聚焦（`全身 / 部位聚焦`）、射线点选与 3D 投影四态「1.5px 图标 + 中文文案」热点，并以弯曲引导线直连右侧详情卡。 | 全身代谢指标固定独立为 **`代谢专区`** 胶囊，**严禁映射至胰腺等单一器官**；严格零 Emoji、颜色绝非唯一信号、`暂无资料` 保持中性暖灰绝不标绿；设备不支持 WebGL 或发生上下文丢失时，自动无缝降级为 2D `BodyAtlasSvg`。 |

---

## 3. 角色与最小权限矩阵（Grant RBAC/ABAC）

所有数据读取、写入、导入任务查询、原件流式下载、搜索、摘要与导出，**均必须在服务端基于 `(caller_account, target_person_id)` 校验有效且未过期、未撤销的 `Grant`**（支持 `scopes_json` 细粒度范围、`expires_at` 有效期、`revoked_at` 即时撤销）。

| 能力 / 操作 | `owner`（成年本人） | `guardian`（受监护人监护人） | `caregiver`（照护者） | `viewer`（限时受限只读） | `agent`（健康 Agent 独立作用域） | `system_admin`（系统运维标志） |
|---|---|---|---|---|---|---|
| 管理账号生命周期 / 备份运维 | 仅本人账号 | 仅本人账号 | 仅本人账号 | 仅本人账号 | 否 | **是（运维专用）** |
| 默认访问成年人健康档案 | 是（本人档案） | 否（仅受监护人） | 否（须显式 Grant） | 否（须显式 Grant） | 否（须显式 Grant） | **否（零隐式权限）** |
| 授予 / 撤销他人 `Grant` | 是 | 是（限受监护档案） | **否** | **否** | **否** | **否** |
| 删除档案 / 按人全量导出 | 是 | 是（限受监护档案） | **否** | **否** | **否** | **否**（系统级加密整库运维备份 ≠ 解密查病历） |
| 查看已确认时间线与摘要 | 是 | 是 | 是（按授权范围） | 是（限 `scopes` + `expires_at`） | **默认仅此项**（限人、时段与类别） | **否** |
| 读取/下载原始附件（PDF/图片/录音） | 是 | 是 | 按显式范围 | 仅当 `scopes` 显式允许 | **需单独显式授权**（`attachment:raw_read`） | **否** |
| 上传导入文件 / 提交核对候选 | 是 | 是 | 是（限创建待确认候选） | **否** | **需单独显式授权**（`candidate:write`） | **否** |
| 确认并发布候选为正式健康事实 | 是 | 是 | 否（默认须 `owner`/`guardian` 确认） | **否** | **否（严禁自发确认）** | **否** |
| 记录体征观察值 / 用药打卡 / 记近况 | 是 | 是 | **是** | **否** | **否（严禁写入已执行记录）** | **否** |
| 修改用药计划 / 复查 / 照护目标 | 是 | 是 | 仅照护约定进展（不可改处方计划） | **否** | **否（严禁改剂量/开处方）** | **否** |
| 家庭回看（日常照护协作区） | 是 | 是 | 是（经授权） | 是（经授权） | 否 | **否** |

> **关键约束**：
> - `agent` 绝不可跨 `person_id` 检索、不可直连 SQLite 数据库、不可自动确诊、改剂量、开处方或代写已执行用药记录。
> - 撤销 `Grant` 或退出登录后，服务端立即拒绝后续所有读取与新上下文装载（诚实声明：不承诺追回此前已导出到外部介质的副本）。

---

## 4. 核心领域模型（14 个核心实体 + `CareGoal` + 幂等键）

对应后端 SQLite 基线迁移（`server/migrations/00001_init_baseline.sql`），完整包含以下实体：

### 4.1 14 个核心实体与扩展表

| # | 实体（表名） | 核心职责与关键不变式 |
|---|---|---|
| 1 | `Account`（`accounts`） | 操作者登录账号；包含 `is_system_admin`（运维标志，**不赋予病历访问权**）与外部身份预留槽位。 |
| 2 | `Person`（`persons`） | 健康档案主体（如成年人 `林明远`、未成年人 `林小禾`）；所有健康事实强制携带 `person_id`。 |
| 3 | `Grant`（`grants`） | `Account -> Person` 的显式授权；约束 `role IN ('owner','guardian','caregiver','viewer','agent')`，支持 `scopes_json`、`expires_at`、`revoked_at`。 |
| 4 | `Encounter`（`encounters`） | 一次就诊、体检或集中健康事件容器；可将手机现场拍照、录音、回家后拖入的 PDF/出院小结全部挂在同一次就诊下。 |
| 5 | `Attachment`（`attachments`） | 原始私存文件（照片、PDF、音频）；**强制 `UNIQUE(person_id, sha256)`**（严格按人查重，绝不全局查重），原件不放公开静态目录。 |
| 6 | `ImportJob`（`import_jobs`） | 批次/单件导入解析与核对流水线状态机；记录解析状态、告警标志（`name_mismatch`、`ocr_suspect` 等）、候选载荷与重试/恢复进度。 |
| 7 | `Observation`（`observations`） | 结构化体征与检验指标；保留 `value_raw`、`unit_raw`、`sampled_at`、`sampled_tz`、`source_device`、`context_tag`、`ref_range_raw`、`dedup_key`。 |
| 8 | `Condition`（`conditions`） | 关注问题 / 诊断 / 专题条目；区分医生正式诊断与本人自记关注，关联人体区域/系统分类（全身指标归「代谢专区」）。 |
| 9 | `MedicationPlan`（`medication_plans`） | 用药计划（每日口服、每周注射等）；支持生效期与停药时间，**停药只终止未来计划，绝不抹除历史计划与打卡记录**。 |
| 10 | `DoseEvent`（`dose_events`） | 实际服药执行事件；`status IN ('taken','skipped','snoozed','backfilled','unknown')`，支持修改 `actual_time` 与 `actual_dose`。 |
| 11 | `FollowUp`（`follow_ups`） | 复查与随访事项；区分 `date_source IN ('doctor_explicit','user_set','inferred_pending')` 与 `status IN ('pending','due','overdue','completed','cancelled')`，完成可关联新报告/新就诊。 |
| 12 | `SourceRef`（`source_refs`） | 精准溯源定位指针；记录 `attachment_id`、`page_number`（PDF 页码）、`bbox_json`（图片高亮框选区域）、`audio_start_ms` / `audio_end_ms`（录音片段起止毫秒）及发言归属（患者自述 / 医生意见 / 模型摘要）。 |
| 13 | `Revision`（`revisions`） | 版本留痕；原件与结构化结果分别版本化，任何更正/修订都保留修订前快照与修订原因，不覆盖销毁历史。 |
| 14 | `Audit`（`audits`） | 不可抵赖的访问、授权、导出、撤权与关键变更审计日志；**审计元数据严禁包含病历正文或明文 PHI**。 |
| 15 | `CareGoal`（`care_goals`） | **日常照护生活目标**（落位 v0.2 第 3A 节）；`status IN ('active','completed','paused','archived')`，显式字段 `is_medical_order`（默认 `0`），记录负责者、约定做法、下次回看时间与进展。每人默认先选 1 件、最多 3 个活跃生活目标（不限制处方/就医/复查）。 |
| 16 | `IdempotencyKey`（`idempotency_keys`） | 写入幂等控制表；主键 `PRIMARY KEY (account_id, person_id, idempotency_key)`，并在重放时校验 `request_method`、`request_path` 与 `request_hash` 一致性，保障移动弱网重试、上传与服药打卡不产生重复记录。 |
| 17 | `AuthSession`（`auth_sessions`） | **本地认证会话表**（`00002_m1_auth_sessions.sql`）；仅存储 Bearer 令牌的 HMAC-SHA256 哈希（`token_hash`）、`expires_at` 与 `revoked_at`，保障 `POST /v1/auth/logout` 后令牌即时失效且数据库不落明文令牌。 |

### 4.2 三个严格区分的时间字段

所有核心健康记录与详情视图必须严格区分并清晰展示三个不同含义的时间字段，绝不混用：

1. **`occurred_at`（事件发生日）**：临床事件实际发生的日期/时间（例如就诊日、症状出现日、实际服药日）。
2. **`sampled_at` + `sampled_tz`（检测/采样日及时区）**：标本采集、化验采样、指尖测糖或动态血糖读数的实际采样时间与时区偏移（跨时区或夜间检查不因时区丢失错位）。
3. **`recorded_at`（资料整理/入库日）**：资料拍照上传、回家补扫 PDF、人工手填或核对发布入库的系统时间。

### 4.3 通用事实返回约定

所有结构化健康事实响应均携带：
- `person_id`（所属档案 ID）
- `source_ref_id`（原件定位 ID；纯手填无附件时显式标注来源类型为人工录入）
- `confirmation_status`（`draft` | `pending_review` | `confirmed` | `rejected` | `superseded`）
- `updated_at`（最新更新时间，RFC 3339）

---

## 5. 观察值（Observation）单位、来源与去重规范

1. **原值与原单位永久保留**：每条观察值必须同时存储 `value_raw`、`unit_raw`、`sampled_at`、`sampled_tz`、`source_device`（测量设备或来源方式）、`context_tag`（`fasting` 空腹 / `postprandial` 餐后 / `random` 随机 / `bedtime` 睡前 / `unknown` 未知）以及 `ref_range_raw`（报告参考范围，缺失时保持为空）。
2. **不同来源与场景严禁盲目合并**：
   - 指尖毛细血管血糖（通常 `mmol/L`）与连续动态血糖 CGM（常见 `mg/dL` 或 `mmol/L`）分轨记录与展示。
   - 医院静脉血清尿酸（`hospital_lab`，通常 `μmol/L`）与家用血尿酸仪（`home_uric_meter`，中国家用仪器默认 `μmol/L`，亦支持角落切换 `mg/dL`）严禁混为同一序列。
   - 空腹、餐后、睡前、随机与 `unknown` 场景分开标识与筛选，绝不把 `unknown` 默认当空腹；血糖参考区间须按测量时段动态适配（如空腹 `3.9–6.1` vs 餐后 `3.9–7.8 mmol/L`）。
3. **跨单位可视化安全**：在未配置经验证的可靠换算公式（且同时在浮层展示原值与原单位）前，**不同单位严禁混画在同一 Y 轴趋势图上**；仅当 `systolic_bp`（高压）与 `diastolic_bp`（低压）共享同一 `(unit_raw, source_device)`（`mmHg`）时，自动成对同轴联绘 `血压（高压/低压） mmHg` 联合曲线。
4. **设备导入精准去重**：采用部分唯一索引 `UNIQUE(person_id, source_device, dedup_key) WHERE dedup_key IS NOT NULL`。同一厂商导出重复导入两次不增加重复行；**严禁按“同一分钟”粗暴合并两条真实读数**（例如一分钟内复测两次指尖血糖）。

---

## 6. 导入流水线（Import Pipeline）与原件核对规范

### 6.1 标准七步流水线

```text
1. 显式选择目标 Person
   ↓
2. 私有目录落盘 + 计算 SHA-256（仅在当前 person_id 内查重，跨人完全隔离）
   ↓
3. 批次创建 ImportJob，逐件进入状态队列（支持部分成功、失败重试、中断恢复）
   ↓
4. 内容提取（可选且受控）：
   - 文本型 PDF -> 优先本地文本解析
   - 扫描件 / 照片 -> OCR（受控算力开启且已同意时）
   - 录音 -> 取得参与者同意后先存原件，再异步转写并保留时间戳
   - 模型关闭或不可用时 -> 直接进入手填/人工核对，流程绝不阻塞
   ↓
5. 生成结构化候选（附字段置信度与风险告警标记）
   ↓
6. 原件左右对照人工核对（核对归属人、三个日期、关键项、发言归属）
   ↓
7. 确认发布为 confirmed 事实（保留 Revision 与 SourceRef，更新总览摘要但不覆写家庭约定与用药计划）
```

### 6.2 强制风控与容错规则

- **字段缺失留空**：原件未写参考范围、未写空腹/餐后或未写具体复查日期时，候选字段保持空值或 `unknown`，严禁臆测补全。
- **人名冲突强制复核**：当提取文本中的姓名（如合成样本中的「林明渊」）与当前目标档案（「林明远」）不一致时，系统必须触发 `name_mismatch` 强制阻断告警，**严禁按相似姓名自动分档或静默通过**；须由操作者显式确认原因或改挂档案。
- **OCR 数值高危拦截**：当 OCR 识别的小数点位置、药物剂量、浓度单位存在异常或低置信度时，高亮标记 `ocr_suspect`，**绝不静默发布**。
- **录音同意与归属区分**：录音上传前需确认已取得现场参与者同意；转写对照时间戳核对，明确区分「患者自述」「医生意见」与「模型摘要」，并支持单独删除录音原件。
- **跨人查重零信息泄露**：不同 `Person` 之间即使上传字节完全相同的 PDF/图片，系统各自独立存储并正常通过，**绝不暴露“系统内其他档案已存在该文件”**。
- **坏文件与批量隔离**：批次中若同时包含文本 PDF、扫描图片、相似文件名（如 `blood_test_2026-09-12.pdf` 与 `blood_test_2026-09-12_copy.pdf`）、同档案重复件以及 0 字节损坏 PDF，坏件单件报错并可重试/移除，不影响同批其余有效文件继续核对。

---

## 7. 用药、复查、人体总览与日常照护安全规则

### 7.1 用药计划与执行（从处方到真实用药）

- 支持每日口服、每周注射、按需等多种频次计划；复诊导出时**处方计划（`MedicationPlan`）与实际执行记录（`DoseEvent`）分别呈现**。
- 打卡状态枚举：`taken`（已用）、`skipped`（跳过）、`snoozed`（稍后提醒）、`backfilled`（补记）、`unknown`（未知）；允许修改 `actual_time` 与 `actual_dose`。
- **医疗安全红线**：
  - 未打卡 = `unknown`，**不等于漏服**；已发送通知 **不等于已服药**。
  - 漏服时**绝不自动建议补服剂量**。
  - 停药操作仅终止未来计划，**历史用药计划与实际打卡永久保留**。

### 7.2 复查与随访生命周期

- 日期来源严格三分：`doctor_explicit`（医生明确意见）、`user_set`（本人/监护人设置）、`inferred_pending`（系统或模型推测，**必须处于待确认状态，不可直接当作正式医嘱复查日**）。
- 状态严格区分：`pending`（待确认/未到期）、`due`（已到期）、`overdue`（已逾期）、`completed`（已完成，可关联新检查报告或新就诊）、`cancelled`（已取消）。

### 7.3 视觉美学、分指标低摩擦采集、3D 半透明人体图谱、移动端概况曲线与核心页面规范（详见 [docs/ui-flows.md](ui-flows.md)）

- **温润粉彩编辑级视觉美学与零 Emoji 铁律（ADR-10）**：桌面端与移动端 UI 均采用温润粉彩编辑级现代主义（Warm Pastel Editorial Modernism）——默认柔和微光薄雾画布（`#FAFAFC`）、柔彩环境晕染主卡（薰衣草雾、暖杏桃、柔腮红玫瑰）搭配纯白悬浮内卡（`rounded-[22px]` / `rounded-2xl`）、丝绒深梅主操作胶囊（`#231E30`）、轻字重超大等宽数字（`font-light`、`tabular-nums`）与宽舒空气感留白，并支持一键切换持久化温润深梅暗色主题；统一使用 1.5px 单色矢量图标（Lucide / SVG）配明确中文文案，**界面与原型图中严格禁止出现任何 Emoji**，`暂无资料` 保持中性暖灰绝不标绿。
- **分指标定制低摩擦输入工效学与快捷记录去噪（ADR-12）**：坚决避免冗长繁琐的纯文本表单墙，亦严禁所有体征套用单一通用控件——`记数值` 仅精选 5 类居家高频日常自测并使用各自专属录入器：**血糖**（测量时段优先动态切换参考区间：空腹 `3.9–6.1` vs 餐后 `3.9–7.8 mmol/L` + 分色滑动条与微调 + 轻点直输 + 角落 `mmol/L | mg/dL` 分轨）、**血压**（收缩压高压 + 舒张压低压 + 可选脉搏 `bpm` 同卡复合联动录入，强制高压 > 低压、联合分级标签、一次保存同步写入，绝不拆页）、**家用血尿酸**（默认中国家用仪常用 `μmol/L`，角落可切 `mg/dL`，均标 `home_uric_meter` 与医院 `hospital_lab` 分轨；按 `biological_sex` 显示参考线：女性 `≤360 μmol/L`、男性/成人 `≤420 μmol/L`；大号直输 + 粗步进色带滑块 `step=5` + 两级精密步进 `±50 / ±10 / ±1`）、**体温**（`35.0–41.0 ℃` 发热分带滑动条 + 部位/退热快捷标签）、**体重**（`kg` 步进与滑动混合 + 与上次对比趋势提示，不误标异常红灯），均叠加按 `personId` 严格隔离的上次值智能记忆；医院抽血化验、彩超与体检单不再占用日常手录入口，统一引导至「拍资料」拍照/上传归档；快捷记录页采用顶部 4 Tab（`记数值 | 记用药 | 拍资料 | 待核对`）独立待核对队列，隐藏十六进制幂等键与英文设备 code 等底层术语，默认单行紧凑时间选择（`刚刚 ▾`）；`记用药` 内置可搜索分类家用药品库及本档案在用/曾用药物一键复用，支持一键 `已用 / 跳过 / 补记`；`拍资料` 采用首屏一键拍照/选文件投递区与折叠补充信息抽屉。
- **3D 交互式半透明人体图谱 + 系统列表 + WebGL 自动降级 2D SVG（ADR-13）**：桌面端与移动端人体总览由纯 2D SVG 升级为 **Three.js 3D 半透明温润瓷釉人体图谱**（`clients/web/src/components/BodyAtlas3D.tsx`，纯 `three`，100% 离线零版权程序化有机瓷釉建模 + 可选本地 `public/models/human.glb` 槽位），支持 360° 轨道旋转、`正面 / 背面 / 侧面` 快捷视角、平滑镜头聚焦（`全身 / 部位聚焦`）、3D 投影四态「图标 + 中文文案」热点与弯曲引导线直连右侧详情卡；当 WebGL 不可用或上下文丢失时，自动平滑降级为 2D `BodyAtlasSvg`；页面顶部常驻「当前查看谁 / 资料更新至何时」。
- **四态双通道展示**：身体区域与系统列表仅展示**有关联记录、需复查、报告标注异常、暂无资料**四类状态，必须同时使用图标 + 中文文字，**颜色绝非唯一信号**，**无数据绝不标健康绿灯**。
- **代谢专区隔离**：血糖、尿酸等全身性指标统一归入独立「代谢专区」胶囊，严禁将单次血糖异常直接映射为胰腺等单一器官病变。
- **移动端「概况与用药曲线」（ADR-11，前移至 M1）**：Android 移动 H5/PWA（`clients/web/`）与未来 M3 Android 原生端在底部四标签（`速记 / 概况 / 记录 / 复查`）的「概况」视图中展示**紧凑 3D 半透明人体图谱（含 2D 自动降级）与身体基础状况四态卡 + 分轨指标趋势曲线叠加用药计划（`起用 / 停用`）与打卡事件标记（`已用 / 补记 / 跳过 / 未知`）**，通过分轨切换器隔离 `指尖血糖 mmol/L`、`CGM mg/dL`、`家用血尿酸 μmol/L` 与 `医院静脉血尿酸 μmol/L`（同设备同单位血压自动成对绘制 `血压（高压/低压） mmHg` 联合曲线），并在曲线下方明确提示仅作时间关联展示、不自动建议调药。
- **页面 1｜身体关注 · 当前关注**：左栏成员与截至日期 + 系统列表，中栏 3D 半透明可旋转人体图谱（360° 轨道旋转、正/背/侧快捷视角、镜头聚焦、弯曲引导线直连右栏，WebGL 不可用自动降级 2D `BodyAtlasSvg`）与独立代谢专区胶囊，右栏并列多个专题摘要（选中单个热点仍保留其他专题可见），底部按年定位事件。
- **页面 2｜身体关注 · 单部位详情**：保留返回总览原筛选；右栏固定「目前情况、记录依据、下一步、复查日期」；可直跳报告原页或录音片段；仅展示与该问题相关的照护事项；显式标出事件发生日、检测日与资料整理日。
- **页面 3｜日常照护 · 从建议变行动**：二级导航为「本周照护 / 饮食与忌口 / 记近况 / 家庭回看 / 作息与用药」；本周为空时提供「从已有建议挑一件」；生活目标默认先选 1 件、最多 3 件活跃（此上限不适用于处方、就医与复查）；**没有医生依据的忌口绝不展示为医嘱（`is_medical_order = false`）**；新资料确认后可刷新摘要，**绝不自动覆盖家庭约定或用药计划**；家庭回看仅限已授权成员。

---

## 8. 算力边界、隐私加密与灾备恢复

1. **算力与 AI 安全边界**：
   - 模型调用一律经服务端 `ComputeAdapter`，**算力密钥严禁下发任何客户端**。
   - 默认不向外部模型发送真实病历；首次开启外部模型前，必须明确告知服务提供方、拟发送资料范围与用途，并取得用户显式同意。
   - 优先发送经授权的最小结构化字段而非整份原件；录音转写须另行单独授权且随时可删除。
   - 模型回答必须引用具体日期与 `SourceRef` 来源，区分记录事实与解释，存在多源冲突时并列呈现，缺少资料时明确回答「未知」；遇到急症征兆仅提示及时就医。
2. **加密、备份与恢复演练**：
   - 数据盘、私有附件与异机备份采用成熟加密机制（磁盘级加密 + 可选应用层附件加密），密钥与备份分开保管。
   - 支持按人导出（结构化数据 + 附件文件 + SHA-256 清单）、按人删除及明确备份保留期。
   - 采用 SQLite 一致性备份 + 对应附件清单；恢复演练必须还原至**全新空目录**并逐项校验附件 SHA-256、记录关联与权限隔离。
3. **五条上线暂停红线**：越权或串人、数据明文公开、备份未成功还原、无法回看原件、外部模型未经同意收到资料——触发任一条均禁止真实病历上线。

---

## 9. 已实现/计划本地接口 vs 未就绪外部契约对照表

下表与 [docs/api/openapi.yaml](api/openapi.yaml) 的 `x-implementation-status` 字段及 `GET /v1/meta`（`version: "0.2.0-m1"`）的 `capabilities` 字段严格对齐；依据 **ADR-09**，原微信小程序及 `wechat_subscribe` 能力已彻底移除：

| 类别 / 能力模块 | 契约/端点示例 | 当前状态标记 | 归属阶段 | 说明与替代/解锁条件 |
|---|---|---|---|---|
| **本地服务探活、元数据与基线迁移** | `GET /healthz`、`GET /v1/meta`（`healthz` / `meta` / `sqlite_baseline_schema`） | `m1-implemented` | **M1 已实现** | 校验 SQLite 连通性（200 `ok` / 503 `degraded`），返回 `version: "0.2.0-m1"`、`synthetic_seed_enabled` 及各能力就绪态。 |
| **独立本地认证与会话** | `POST /v1/auth/login`、`POST /v1/auth/logout`、`GET /v1/auth/me`（`local_auth`） | `m1-implemented` | **M1 已实现** | 基于 `LocalAuthProvider` + `auth_sessions` 表实现 bcrypt 验密、Bearer 会话签发与登出即时吊销，替代未就绪的 OwnCore 身份。 |
| **档案管理与显式授权** | `GET/POST /v1/persons`、`GET /v1/persons/{personId}`、`GET/POST/DELETE /v1/persons/{personId}/grants`（`persons_and_grants`） | `m1-implemented` | **M1 已实现** | 服务端强制执行最小权限矩阵、`system_admin` 零隐式权限隔离与撤权即时生效。 |
| **身体基础状况与用药影响指标总览** | `GET /v1/persons/{personId}/overview`（`person_overview_and_trends`） | `m1-implemented` | **M1 已实现（ADR-11 前移）** | 返回 4 态 `body_regions`、严格按 `metric_code\|unit_raw\|source_device` 分轨的 `metric_series` 与 `medication_markers`。 |
| **就诊、导入、核对与私有附件** | `/v1/persons/{personId}/encounters`（含 `PATCH`）、`/v1/persons/{personId}/imports`、`/v1/imports/{importId}`、`/v1/imports/{importId}/confirm`、`/v1/persons/{personId}/attachments/{attachmentId}`（`encounters_and_imports` / `private_attachments`） | `m1-implemented` | **M1 已实现** | 拍照/文件上传、0 字节损坏拦截（422）、按人 SHA-256 查重（`duplicate_in_person`）、人名冲突强制复核（409）、`Revision` 留痕与 `Cache-Control: private, no-store` 原件流式回看。 |
| **手动复查、时间线与按人导出/恢复** | `/v1/persons/{personId}/follow-ups`（含 `PATCH`）、`/v1/persons/{personId}/timeline`、`POST /v1/persons/{personId}/export`（`follow_ups` / `person_export_and_backup`） | `m1-implemented` | **M1 已实现** | 支持复查创建与完成关联新报告、统一三日期时间线、严格按人 `application/zip` 导出及 SQLite 在线一致性备份与空目录恢复校验。 |
| **结构化体征/化验观察值** | `GET/POST /v1/persons/{personId}/observations`（`observations`） | `m1-implemented` | **M1 已实现（ADR-11 前移）** | 支持血糖/尿酸/心率等手录、`Idempotency-Key` 与 `(person_id, source_device, dedup_key)` 精确去重，严格保留原值、原单位与采样时区。 |
| **用药计划与实际服药执行事件** | `/v1/persons/{personId}/medication-plans`（含 `PATCH`）、`/v1/persons/{personId}/dose-events`（`medication_and_dose_events`） | `m1-implemented` | **M1 已实现（ADR-11 前移）** | 支持起药、停药留史、五态打卡（`taken`/`skipped`/`snoozed`/`backfilled`/`unknown`）并叠加至指标趋势曲线。 |
| **Android 移动 H5 / PWA 与 3D 人体图谱** | `clients/web/`（含 `manifest.webmanifest`、`BodyAtlas3D.tsx`、`VitalRecorders.tsx` 与矢量图标，`mobile_h5_pwa`） | `m1-implemented` | **M1 已实现（ADR-09/10/11/12/13）** | 替代已放弃的微信小程序，支持手机端「速记 / 概况 / 记录 / 复查」四标签、温润粉彩编辑级浅/暗双主题、Three.js 3D 半透明瓷釉人体图谱（WebGL 不可用自动降级 2D `BodyAtlasSvg`）、快捷记录 4 Tab（`记数值 \| 记用药 \| 拍资料 \| 待核对`）与 5 类居家高频自测定制录入器、内置药品库及严格零 Emoji 规范。 |
| **日常照护生活目标与家庭约定** | `/v1/persons/{personId}/care-goals`（含 `PATCH`，`care_goals`） | `m2-planned` | **M2 计划本地实现** | 最多 3 个活跃生活目标、非医嘱饮食忌口标识与每周进度跟进。 |
| **一页就医摘要与批量 OCR 核对** | `GET /v1/persons/{personId}/summary`（`clinical_summary`）、批量 PDF/OCR 队列与单部位详情深度下钻 | `m2-planned` | **M2 计划本地实现** | 限定时段生成一页就医摘要；批量 PDF、扫描件 OCR（可选）与坏件容错；无模型时仍可全流程手录。 |
| **OwnCore 统一身份 / SSO / 授权衔接** | `POST /v1/auth/owncore/exchange`（`owncore_auth`） | `external-unready` | **M5 外部联调** | OwnCore 身份契约尚未就绪；联调前严禁假设存在外部令牌或自动家庭关系。 |
| **OwnCore 受控算力与健康 Agent 推理** | `POST /v1/persons/{personId}/compute/assist`（`owncore_compute`） | `external-unready` | **M5 外部联调** | 默认 `DisabledAdapter`；须等 OwnCore 算力契约就绪 + 显式知情同意流上线后开放，未实测仅标契约测试通过。 |
| **Android 原生本地用药通知与系统分享** | 原生端本地调度（`clients/mobile/`，`android_native_push`） | `external-unready` | **M3（可按刚需前移至 M2）** | 未真机验证前不宣称支持；须记录机型、权限与锁屏实际到达结果。 |
| **穿戴设备/血压血糖仪厂商授权接口与蓝牙同步** | 设备适配器（`server/internal/adapters/`） | `external-unready` | **M4** | M4 先支持 CSV / 厂商正式导出，再按实际品牌试接一个授权接口；未获接口绝不宣称蓝牙或实时同步。 |

---

## 10. M0–M5 里程碑放行门禁与 M1 首个纵向切片范围

### 10.1 里程碑总览（按可演示验收放行，不按页面数量报完成）

| 阶段 | 核心交付路径 | 放行门禁（可演示、可复跑） |
|---|---|---|
| **M0 确认基线** | `AGENTS.md`、`docs/requirements.md`、`docs/api/openapi.yaml`、`docs/ui-flows.md`、`docs/wireframes/*.svg`、`docs/m1-test-checklist.md`、`docs/progress.md`、`server/` 纯 Go 骨架、`clients/web/` 基线壳层、`tests/fixtures/synthetic/` | 权威库位置、首测 Android 手机、授权角色与未就绪接口全部明确；骨架编译测试通过；用户评审确认 M1 范围。 |
| **M1 首个纵向切片（含 ADR-09/10/11/12/13）** | `server/cmd/healthd/`、`server/internal/{auth,records,imports,storage,api,seed}/`、`server/migrations/`、`clients/web/`（桌面 + Android 移动 H5/PWA + 3D 人体图谱） | 无需 AI：双档案切换与最小权限隔离；Three.js 3D 半透明温润瓷釉人体图谱（360° 旋转、正/背/侧快捷视角、镜头聚焦、弯曲引导线、独立代谢专区，WebGL 不可用自动降级 2D `BodyAtlasSvg`）；Android 移动 H5/PWA 与桌面端快捷记录 4 Tab（`记数值 \| 记用药 \| 拍资料 \| 待核对`）去噪体验及 5 类居家高频自测专属录入器（血糖时段动态区间、血压高压/低压+可选脉搏同卡复合录入、家用血尿酸默认 `μmol/L` 与性别参考线及混合快录、体温发热分带、体重趋势提示；医院检验统一引导至「拍资料」）、内置分类药品库与曾用药一键复用、按 `personId` 隔离的上次值记忆；身体基础状况四态卡与叠加用药计划/打卡标记的分轨指标曲线（含成对血压曲线）；人名冲突拦截与原件精准回看；手动复查、停药留史与重启持久化；另一普通账户与 `system_admin` 越权全拒且跨人查重零泄露；按人 ZIP 导出并恢复至全新空目录通过三项强校验；温润粉彩编辑级浅/暗双主题与全仓 UI/线框图零 Emoji。 |
| **M2 病历与慢病闭环** | `server/internal/{extraction,care}/`、`clients/web/` | 同批含文本 PDF、扫描件、相似文件名、重复件与坏文件逐件可核对；日常照护 1–3 件生活目标与饮食医嘱隔离；限定时段一页就医摘要；单部位详情深度下钻工作台（衔接 3D 人体图谱与 2D 降级态）；关闭模型全流程仍可用；网页内待办与系统通知分别验收。 |
| **M3 端侧能力** | `clients/desktop/src-tauri/`、`clients/mobile/`（依据 ADR-09 不含微信小程序） | Windows Tauri 桌面实测多文件拖拽上传；Android 主力真机原生 App 实测拍照、权限拒绝、后台/锁屏通知到达、断网重试不重复与身体概况用药曲线。 |
| **M4 设备与录音** | `server/internal/{adapters,transcripts}/` | 同一设备导出重复导入两遍不增行且保留来源与缺测；合成录音摘要可精准跳回对应原声时间戳；CSV / PDF / 实时同步明确标识。 |
| **M5 健康 Agent 联调** | `server/internal/{agent,compute}/` | 接入 OwnCore 身份与受控算力后，提问「最近一次复查是什么时候，医生怎么说」能回到正确原件，无记录答未知；撤权后同令牌被拒，跨人相似资料不被检索；外部未就绪时仅标契约测试通过。 |

> **优先级弹性约定**：若日常用药提醒在试用期成为刚需，允许将 M3 的 Android 原生本地通知真机小样前移至 M2 单独验收。

### 10.2 M1 首个纵向切片精确范围（含 ADR-09 / ADR-10 / ADR-11 / ADR-12 / ADR-13）

**M1 纳入范围（In Scope）：**
1. **本地认证与最小权限隔离**：支持 Account A（`林明远` `owner`、`林小禾` `guardian`）、Account B（`周启航` `owner`，对 A 零授权）、受限演示账号与无病历权限的 `system_admin`；实现登录/登出（`auth_sessions` 即时吊销）/`/v1/auth/me`、档案创建与查询、`Grant` 授予/撤销与全链路服务端鉴权。
2. **Android 移动 H5 / PWA 与桌面双工艺界面（ADR-09 / ADR-10 / ADR-12）**：遵循温润粉彩编辑级现代主义规范，提供柔和微光薄雾默认浅色 + 温润深梅暗色双主题、柔彩环境晕染主卡与纯白悬浮内卡、丝绒深梅胶囊 CTA、轻字重等宽大数字（`font-light`、`tabular-nums`）、1.5px 单色矢量图标与**严格零 Emoji**；配置 PWA Manifest 替代已放弃的微信小程序；手机端采用专属「速记 / 概况 / 记录 / 复查」四标签，快捷记录采用顶部 4 Tab（`记数值 | 记用药 | 拍资料 | 待核对`）去噪结构（隐藏十六进制幂等键与英文设备 code，默认单行紧凑 `刚刚 ▾` 时间选择），落地 5 类居家高频自测定制录入器（血糖时段动态区间、血压高压/低压+可选脉搏同卡复合录入、家用血尿酸默认 `μmol/L` + 按 `biological_sex` 参考线 + 大号直输/`step=5`/两级步进混合快录、体温发热分带、体重趋势提示；医院检验统一引导至「拍资料」）、内置分类家用药品库 + 本档案曾用药一键复用与「拍资料」渐进披露，底层静默携带 `Idempotency-Key` 防重提交并保留断网显式「未上传」提示。
3. **3D 交互式半透明人体图谱 + 身体基础状况与用药影响指标曲线（ADR-11 / ADR-13）**：实现 `BodyAtlas3D.tsx`（纯 `three` 100% 离线零版权程序化有机瓷釉建模 + 可选本地 `public/models/human.glb` 槽位，支持 360° 旋转、正/背/侧快捷视角、镜头平滑聚焦、3D 投影四态热点与弯曲引导线、独立 `代谢专区` 胶囊及 WebGL 不可用自动降级 2D `BodyAtlasSvg`），以及 `GET /v1/persons/{personId}/overview`、`observations`、`medication-plans` 与 `dose-events`；按 `(metric_code, unit_raw, source_device)` 严格分轨绘制趋势曲线（同设备同单位血压成对联绘 `血压（高压/低压） mmHg`）并叠加起药/停药与服药打卡标记，停药留史、绝不自动建议调药、无数据保持中性灰「暂无资料」。
4. **私有附件存储与人工核对发布**：按 `(person_id, sha256)` 隔离查重、0 字节损坏拦截（422）、可选 AES-256-GCM 落盘加密、人名冲突（「林明渊」vs「林明远」）强制阻断复核（409）、确认归属与三日期后发布为 `confirmed` 事实并保留 `Revision`。
5. **桌面/移动端时间线、原件回看与手动复查闭环**：双档案切换全局同步；统一时间线展示三日期与来源归属；鉴权原件流回看（`Cache-Control: private, no-store`）；手动复查创建、状态流转与完成关联新报告。
6. **按人 ZIP 导出与空目录一致性备份恢复演练**：支持按人导出严格隔离的 `application/zip`（含 `manifest.json` SHA-256 清单、结构化数据与附件），并提供 `VACUUM INTO` 在线一致性备份 + 全新空目录恢复三项强校验。

**M1 明确排除范围（Out of Scope，留待 M2–M5）：**
- 任何 AI / OCR / 语音转写自动抽取与外部模型调用（M1 严格在 `compute_enabled: false` 下完成闭环）；
- 复杂批量多页 PDF 解析队列、完整单部位详情深度下钻工作台、日常照护生活目标面板（`care_goals`）与一页就医摘要（`summary`）（M2）；
- Tauri 桌面打包与 Android 原生 App 本地锁屏通知（M3；微信小程序已按 ADR-09 永久放弃）；
- 厂商健康设备同步与医生录音时间戳转写（M4）；
- OwnCore 远端身份/算力实时联调与健康 Agent 问答（M5）。
