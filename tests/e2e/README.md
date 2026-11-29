# OwnCore.Health 端到端验收测试蓝图（`tests/e2e/`）

本文件定义 M1 / M2 阶段 Playwright 端到端测试套件 `tests/e2e/health-flow.spec.ts` 的设计蓝图、环境隔离规则与验收用例清单。

> **状态说明**：M0 阶段仅确立测试蓝图与合成夹具（`tests/fixtures/synthetic/`），不提前编写依赖 M1 业务表单的 Playwright 脚本。进入 M1 实现并打通纵向切片后，按本蓝图落地 `tests/e2e/health-flow.spec.ts`。

## 1. 运行前提与隔离红线

1. **零真实病历数据**：所有用例仅读取 `tests/fixtures/synthetic/{profiles,encounters_and_observations,sample_files_manifest}.json`，并在临时目录按 `materialization_spec` 动态生成占位测试文件。
2. **数据目录严格隔离**：测试启动器必须为每次运行创建独立临时 `HEALTHD_DATA_DIR`（含独立 `health.db` 与私有 `attachments/`），严禁读写开发者日常目录或生产目录。
3. **关闭模型默认验证**：M1 与 M2 核心闭环必须在 `compute_enabled: false` 下 100% 通过，验证无大模型时所有录入、查阅、趋势、复查与导出仍完整可用。
4. **不以截图替代权限证明**：权限隔离必须由 HTTP 状态码（`403`）、响应体断言及附件/查重 API 探测结果实证，截图仅用于辅助定位 UI 故障，且测试报告与 trace 禁止提交至 Git（已由 `.gitignore` 忽略）。

## 2. 计划中的 `tests/e2e/health-flow.spec.ts` 用例结构

### 套件 A：M1 首个纵向切片验收（放行门禁）

| 用例编号 | 视角 / 端 | 核心流程与断言 |
|---|---|---|
| `M1-01` | Desktop (`1280x800`) | 本地登录 Account A，确认存在/创建 `林明远`（`owner`）与 `林小禾`（`guardian`）两份档案；顶部上下文栏准确显示「当前查看谁 · 资料更新至何时」。 |
| `M1-02` | Mobile Web (`390x844`, Android UA) | 打开手机端首页，验证独立快捷入口（「拍资料」「记数值」「记用药」，非缩小桌面仪表盘）；选择 `林明远` 上传合成检查报告并手填观察值，携带 `Idempotency-Key` 重放同一请求不产生重复行。 |
| `M1-03` | Mobile Web (`390x844`) | 模拟断网（`context.setOffline(true)`），验证页面明确显示「断网 / 未上传」状态，绝不冒充已保存或显示绿色正常标识。 |
| `M1-04` | Desktop (`1280x800`) | 重启本地 `healthd` 后刷新桌面端，验证 `林明远` 的记录与私有附件依然存在，点击原件可正确回看，且附件无法经由未授权公开静态路径读取。 |
| `M1-05` | Desktop (`1280x800`) | 切换成员至 `林小禾`（`guardian`），验证卡片、时间线、任务、复查与下载链接同步切换且零残留 `林明远` 数据；为 `林明远` 与 `林小禾` 分别设置手动复查日（`doctor_explicit` / `user_set`）。 |
| `M1-06` | API + UI（**上线止损红线**） | 使用 Account A 会话直接请求 `person_zhou_qihang`（Account B）的档案、时间线、观察值、摘要、导出与附件下载接口，**全部必须返回 403 且不泄露存在性**；用 `acc_ops_admin` 同样验证无法读取成年人病历。 |
| `M1-07` | CLI / API 恢复演练 | 导出 `林明远` 完整归档（SQLite 一致性备份 + 附件清单），恢复至全新空目录并启动新实例，验证附件 SHA-256、原件关联、复查日期与权限边界完整一致。 |

### 套件 B：M2 病历批量导入与慢病闭环验收

| 用例编号 | 视角 / 端 | 核心流程与断言 |
|---|---|---|
| `M2-01` | Desktop (`1280x800`) | 批量导入 `sample_files_manifest.json` 定义的混合批次（文本 PDF、扫描 JPG、相似文件名 `blood_test_2026-09-12.pdf` & `_copy.pdf`、同人重复件、0 字节坏 PDF、人名冲突 `林明渊`）：验证部分成功、坏件不中断批次、相似文件名不误合并、同人重复件弹窗提示、人名冲突与 OCR 小数点异常强制拦截禁止静默发布。 |
| `M2-02` | API（跨人查重隔离） | Account B 为 `person_zhou_qihang` 上传与 `林明远` 相同 SHA-256 的文件，验证独立入库成功且不返回任何“已存在他人文件”的提示。 |
| `M2-03` | Desktop (`1280x800`) | 验证多单位与多设备观察值隔离：指尖空腹血糖（`mmol/L`）与 CGM（`mg/dL`）、医院血尿酸（`μmol/L`）与家用仪（`mg/dL`）分开展示不混画；同分钟不同 `dedup_key` 不合并；缺参考范围且 `context_tag: "unknown"` 的记录绝不渲染绿色健康徽章。 |
| `M2-04` | Desktop + Mobile Web | 录入 `林小禾` 用药计划并验证 `taken` / `skipped` / `snoozed` / `backfilled` / `unknown` 状态；确认未打卡显示为「未知」且无任何自动补服建议；停药后未来计划终止但历史执行记录完整保留；网页内待办独立验收，不冒充 M3 Android 系统本地通知。 |
| `M2-05` | Desktop (`1280x800`) | 2D SVG「身体关注总览 → 单部位详情 → 返回总览」全链路：验证血糖/尿酸归入「代谢专区」而非胰腺、点击热点保留其他专题摘要、详情页展示三类日期（事件发生日/检测日/整理日）与原件跳页、返回后保留原筛选。 |
| `M2-06` | Desktop (`1280x800`) | 「日常照护」验收：验证活跃生活目标最多 3 件（不影响处方/复查）、非医生依据的饮食记录（`is_medical_order: false`）绝不展示为医嘱、新资料确认后刷新摘要不覆盖已有家庭约定或用药计划。 |

## 3. M1 落地后的计划执行方式

进入 M1 后，在 `tests/e2e/`（或前端 devDependencies）引入 `@playwright/test`，通过隔离脚本启动本地 `healthd` 与 `@owncore-health/web`：

```powershell
# 计划中的 M1/M2 执行入口（M0 阶段尚未安装 Playwright）
# 1. 启动指向临时目录的 healthd（compute_enabled=false）
# 2. 启动 clients/web (vite --port 5173)
# 3. 执行 Playwright 验收套件
npx playwright test tests/e2e/health-flow.spec.ts
```

每次运行完成后，将实际命令、执行环境、通过/失败结果记录到 `docs/progress.md`。
