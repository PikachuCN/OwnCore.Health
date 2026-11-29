# 合成测试夹具说明（`tests/fixtures/synthetic/`）

> **严禁提交任何真实病历数据（Prohibited Real Data Policy）**
> 本目录及整个仓库内的所有人物姓名、出生日期、就诊机构、检验数值、音频片段元信息与文件哈希**均为 100% 虚构的合成测试数据**。严禁向仓库提交任何真实个人或家庭成员的化验单、体检报告、处方、照片、PDF、录音、截图或可识别的医疗信息（PHI）。

## 1. 夹具设计原则

本目录数据与低保真原型图（`docs/wireframes/*.svg`）、接口规范（`docs/api/openapi.yaml`）及 M1 验收清单（`docs/m1-test-checklist.md`）保持完全一致，覆盖需求基线第 4、6 节定义的关键边界场景：

- **统一虚构角色（3 人 / 2 普通账户 + 1 运维账户）**：
  - `person_lin_mingyuan`（`林明远`）：成年人，由 Account A 以 `owner` 角色持有。
  - `person_lin_xiaohe`（`林小禾`）：受监护儿童，由 Account A 以 `guardian` 角色持有。
  - `person_zhou_qihang`（`周启航`）：隔离成年人，由 Account B 以 `owner` 角色持有，**对 Account A 零授权**，专门用于跨人越权拦截与跨人查重隔离测试。
  - `acc_ops_admin`（可选运维账号，`is_system_admin: true`）：**对上述档案零 Grant**，专门用于验证系统管理员无权隐式查看成年人病历。

## 2. 文件清单与覆盖场景

| 文件 | 用途 | 关键验证点 |
|---|---|---|
| `profiles.json` | 虚构账户、人员档案、Grant 授权矩阵与预期访问结果 | 成年人本人/监护人隔离、零授权跨人 403 拒绝、`system_admin` 无隐式读病历权限 |
| `encounters_and_observations.json` | 就诊、观察值、核对冲突、复查日期、日常照护与用药事件样本 | 同日双人就诊、血糖/尿酸多设备与多单位隔离、参考范围缺失与 `unknown` 餐次、人名冲突（`林明渊` vs `林明远`）、OCR 异常拦截、非医嘱忌口 vs 医生明确复查日 vs 推测待确认日、未打卡 `unknown` ≠ 漏服 |
| `sample_files_manifest.json` | 混合导入批次清单与流水线预期行为（不存放真实二进制病历） | 文本 PDF 优先抽取、扫描 JPG 走 OCR 与无模型回退、相似文件名（`blood_test_2026-09-12.pdf` / `blood_test_2026-09-12_copy.pdf`）不误合并、同人同哈希去重提示、**跨人同哈希完全独立且不泄露他人存在性**、0 字节坏 PDF 隔离失败且批次部分成功、合成录音知情同意与时间戳溯源 |

## 3. M1 / M2 测试如何消费夹具

1. **后端 Go 集成测试（`server/`）**：
   - 使用 `t.TempDir()` 创建完全隔离的临时 `data_dir` 与 SQLite 数据库（**绝不指向开发或生产数据目录**）。
   - 解析 `profiles.json` 初始化账户、档案与 `grants`，针对 `expected_access_matrix` 断言每个受保护 API（记录、附件下载、时间线、摘要、导入去重）均返回正确的 `200` 或 `403`。
   - 依据 `sample_files_manifest.json` 的 `materialization_spec` 在临时目录动态生成合成测试字节流（占位 PDF 文本、最小合成 JPEG/音频字节或 0 字节文件），按清单断言各件导入状态与 `source_refs`。
2. **Playwright 端到端测试（`tests/e2e/health-flow.spec.ts`）**：
   - 启动隔离临时目录的本地 `healthd`（默认 `compute_enabled: false`），通过夹具脚本注入或通过 UI/API 提交 `林明远`、`林小禾` 与 `周启航` 的合成记录。
   - 验证手机端快捷采集、桌面端跨人切换、重启持久性、原件定位回看、复查日期来源区分及跨人权限拒绝。
3. **JSON 格式快速自检**：
   ```powershell
   python -c "import json, glob; files=sorted(glob.glob('tests/fixtures/synthetic/*.json')); assert len(files)==3; [json.load(open(p, encoding='utf-8')) for p in files]; print('VALID FIXTURES:', files)"
   ```
