package seed

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"time"

	"owncore.health/server/internal/auth"
	"owncore.health/server/internal/imports"
)

// SeedSynthetic idempotently populates 100% synthetic M1 development & verification personas:
//   - lin_family (DemoPass#2026): owner of 林明远, guardian of 林小禾
//   - zhou_isolated (DemoPass#2026): owner of 周启航 (zero cross-person grants)
//   - ops_admin (AdminPass#2026): is_system_admin=1, ZERO grants
//   - caregiver_demo (DemoPass#2026): ZERO grants by default (ready for live grant/revoke demos)
//
// Opt-in ONLY via CLI flag `-seed-synthetic`; NEVER run on real personal medical databases.
func SeedSynthetic(ctx context.Context, db *sql.DB, attStore *imports.FSAttachmentStore) error {
	if db == nil {
		return fmt.Errorf("database is nil")
	}

	const baseTS = "2026-09-01T08:00:00Z"

	// 1. Synthetic Accounts (idempotent by id/username).
	accounts := []struct {
		id          string
		username    string
		displayName string
		password    string
		isAdmin     int
	}{
		{"acc_lin_family", "lin_family", "林明远（家庭主账号）", "DemoPass#2026", 0},
		{"acc_zhou_isolated", "zhou_isolated", "周启航（独立成年账号）", "DemoPass#2026", 0},
		{"acc_ops_admin", "ops_admin", "系统运维管理员（无病历默认权限）", "AdminPass#2026", 1},
		{"acc_caregiver_demo", "caregiver_demo", "家庭照护协作者（示例账号）", "DemoPass#2026", 0},
	}

	for _, a := range accounts {
		var exists int
		if err := db.QueryRowContext(ctx, "SELECT 1 FROM accounts WHERE id = ?", a.id).Scan(&exists); err == nil {
			continue
		}
		hash, err := auth.HashPassword(a.password)
		if err != nil {
			return fmt.Errorf("hash synthetic password: %w", err)
		}
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO accounts (id, username, display_name, password_hash, is_system_admin, status, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, 'active', ?, ?)
		`, a.id, a.username, a.displayName, hash, a.isAdmin, baseTS, baseTS); err != nil {
			return fmt.Errorf("seed account %s: %w", a.id, err)
		}
	}

	// 2. Synthetic Persons.
	persons := []struct {
		id        string
		name      string
		relation  string
		birthDate string
		sex       string
		isMinor   int
		creator   string
	}{
		{"person_lin_mingyuan", "林明远", "本人", "1988-05-14", "male", 0, "acc_lin_family"},
		{"person_lin_xiaohe", "林小禾", "受监护儿童", "2018-09-22", "female", 1, "acc_lin_family"},
		{"person_zhou_qihang", "周启航", "本人", "1985-11-03", "male", 0, "acc_zhou_isolated"},
	}
	for _, p := range persons {
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO persons (id, display_name, relation_label, birth_date, biological_sex, is_minor, created_by_account_id, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
		`, p.id, p.name, p.relation, p.birthDate, p.sex, p.isMinor, p.creator, baseTS, baseTS); err != nil {
			return fmt.Errorf("seed person %s: %w", p.id, err)
		}
	}

	// 3. Explicit Grants (ZERO grants for ops_admin, ZERO grants for caregiver_demo, ZERO cross-person grants).
	ownerScopes, _ := json.Marshal(auth.DefaultScopesForRole(auth.RoleOwner))
	guardianScopes, _ := json.Marshal(auth.DefaultScopesForRole(auth.RoleGuardian))
	grants := []struct {
		id      string
		person  string
		grantee string
		role    string
		scopes  string
	}{
		{"grant_lin_mingyuan_owner", "person_lin_mingyuan", "acc_lin_family", "owner", string(ownerScopes)},
		{"grant_lin_xiaohe_guardian", "person_lin_xiaohe", "acc_lin_family", "guardian", string(guardianScopes)},
		{"grant_zhou_qihang_owner", "person_zhou_qihang", "acc_zhou_isolated", "owner", string(ownerScopes)},
	}
	for _, g := range grants {
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO grants (id, person_id, grantee_account_id, granted_by_account_id, role, scopes_json, notes, created_at, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, 'synthetic_seed', ?, ?)
		`, g.id, g.person, g.grantee, g.grantee, g.role, g.scopes, baseTS, baseTS); err != nil {
			return fmt.Errorf("seed grant %s: %w", g.id, err)
		}
	}

	// 4. Synthetic Encounters.
	encounters := []struct {
		id, person, encType, title, facility, dept, clinician, complaint, summary, region, occurred, sampled, recorded, origin, actor string
	}{
		{
			"enc_lin_metabolic_01", "person_lin_mingyuan", "outpatient", "内分泌代谢科首诊与方案建立",
			"市中心医院（合成样例）", "内分泌科", "陈医生（合成）",
			"体检发现空腹血糖与血尿酸偏高", "启动二甲双胍缓释片 500mg 与非布司他片 20mg，结合指尖血糖及医院复查观察趋势。",
			"metabolic", "2026-09-12T09:15:00Z", "2026-09-12T07:50:00Z", "2026-09-12T12:00:00Z", "clinician_document", "acc_lin_family",
		},
		{
			"enc_lin_thyroid_01", "person_lin_mingyuan", "physical_exam", "甲状腺彩超随访检查",
			"市中心医院（合成样例）", "超声医学科", "赵医生（合成）",
			"年度例行甲状腺结节随访", "右侧叶低回声结节 TI-RADS 3 类，边界清，建议 2026-11-05 复查超声。",
			"thyroid", "2026-10-05T10:30:00Z", "2026-10-05T10:20:00Z", "2026-10-05T14:00:00Z", "clinician_document", "acc_lin_family",
		},
		{
			"enc_lin_metabolic_02", "person_lin_mingyuan", "outpatient", "代谢指标阶段复评",
			"市中心医院（合成样例）", "内分泌科", "陈医生（合成）",
			"规律服药满 1 个月复诊评估", "指尖空腹血糖由 7.6 降至 6.0 mmol/L，血尿酸由 512 降至 408 μmol/L，继续原方案随访。",
			"metabolic", "2026-10-18T09:30:00Z", "2026-10-18T07:40:00Z", "2026-10-18T11:20:00Z", "clinician_document", "acc_lin_family",
		},
		{
			"enc_xiaohe_ent_01", "person_lin_xiaohe", "outpatient", "儿童耳鼻喉科过敏性鼻炎复诊",
			"妇幼保健院（合成样例）", "儿童耳鼻喉科", "刘医生（合成）",
			"换季晨起打喷嚏、轻度鼻塞", "继续糠酸莫米松鼻喷雾剂每晚规律使用，4 周后耳鼻喉科复诊。",
			"respiratory", "2026-10-18T10:30:00Z", "2026-10-18T09:50:00Z", "2026-10-18T13:00:00Z", "clinician_document", "acc_lin_family",
		},
		{
			"enc_zhou_exam_01", "person_zhou_qihang", "physical_exam", "年度综合体检与血压评估",
			"仁和体检中心（合成样例）", "健康管理科", "孙医生（合成）",
			"例行年度体检", "血压 122/78 mmHg，心肺听诊未见异常（隔离成年人合成档案）。",
			"cardiovascular", "2026-10-18T09:00:00Z", "2026-10-18T08:15:00Z", "2026-10-18T15:00:00Z", "clinician_document", "acc_zhou_isolated",
		},
	}

	for _, e := range encounters {
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO encounters (
				id, person_id, encounter_type, title, facility_name, department_name, clinician_name,
				chief_complaint, summary, body_region, occurred_at, sampled_at, recorded_at,
				source_origin, confirmation_status, version, created_by_account_id,
				confirmed_by_account_id, confirmed_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 1, ?, ?, ?, ?, ?)
		`, e.id, e.person, e.encType, e.title, e.facility, e.dept, e.clinician,
			e.complaint, e.summary, e.region, e.occurred, e.sampled, e.recorded,
			e.origin, e.actor, e.actor, e.recorded, e.recorded, e.recorded); err != nil {
			return fmt.Errorf("seed encounter %s: %w", e.id, err)
		}
	}

	// 5. Private Synthetic Attachments (saved through FSAttachmentStore so AES-256-GCM & SHA-256 match).
	type seedAtt struct {
		id, person, encID, filename, mime, kind, actor, recorded string
		svgBody                                                  []byte
	}
	seedAtts := []seedAtt{
		{
			"att_lin_metabolic_report", "person_lin_mingyuan", "enc_lin_metabolic_01",
			"lin_mingyuan_metabolic_lab_2026-09-12.svg", "image/svg+xml", "image", "acc_lin_family", "2026-09-12T12:00:00Z",
			buildSyntheticReportSVG("SYNTHETIC LAB REPORT", "林明远", "2026-09-12", []string{
				"Fasting Glucose (Fingerstick): 7.3 mmol/L  [Ref: 3.9 - 6.1] HIGH",
				"Serum Uric Acid (Hospital Lab): 512 umol/L [Ref: 208 - 428] HIGH",
				"Facility: Synthetic Central Hospital / Endocrinology",
			}),
		},
		{
			"att_lin_thyroid_ultrasound", "person_lin_mingyuan", "enc_lin_thyroid_01",
			"lin_mingyuan_thyroid_ultrasound_2026-10-05.svg", "image/svg+xml", "image", "acc_lin_family", "2026-10-05T14:00:00Z",
			buildSyntheticReportSVG("SYNTHETIC ULTRASOUND REPORT", "林明远", "2026-10-05", []string{
				"Right Thyroid Lobe Nodule: 6.2 x 4.5 mm, TI-RADS 3",
				"Borders regular, no suspicious microcalcification",
				"Doctor Explicit Follow-Up: Re-scan on 2026-11-05",
			}),
		},
		{
			"att_lin_mismatch_scan", "person_lin_mingyuan", "",
			"lin_mingyuan_name_mismatch_sample.svg", "image/svg+xml", "image", "acc_lin_family", "2026-10-19T08:40:00Z",
			buildSyntheticReportSVG("SYNTHETIC LAB REPORT (NAME MISMATCH)", "林明渊", "2026-10-19", []string{
				"Printed Patient Name: 林明渊 (Target Archive: 林明远)",
				"Fasting Glucose: 6.1 mmol/L  [Ref: 3.9 - 6.1]",
				"REQUIRES EXPLICIT HUMAN VERIFICATION BEFORE CONFIRM",
			}),
		},
		{
			"att_xiaohe_cbc_report", "person_lin_xiaohe", "enc_xiaohe_ent_01",
			"lin_xiaohe_ent_visit_2026-10-18.svg", "image/svg+xml", "image", "acc_lin_family", "2026-10-18T13:00:00Z",
			buildSyntheticReportSVG("SYNTHETIC PEDIATRIC ENT NOTE", "林小禾", "2026-10-18", []string{
				"Topic: Allergic Rhinitis Routine Follow-Up",
				"Regimen: Mometasone Nasal Spray 50 ug nightly",
				"Next Follow-Up: 2026-11-12 Pediatric ENT",
			}),
		},
		{
			"att_zhou_annual_exam", "person_zhou_qihang", "enc_zhou_exam_01",
			"zhou_qihang_annual_exam_2026-10-18.svg", "image/svg+xml", "image", "acc_zhou_isolated", "2026-10-18T15:00:00Z",
			buildSyntheticReportSVG("SYNTHETIC ISOLATED EXAM", "周启航", "2026-10-18", []string{
				"Blood Pressure: 122 / 78 mmHg",
				"Isolated Adult Archive (Zero Grants to Account A)",
				"Verification Fixture Only",
			}),
		},
	}

	for _, a := range seedAtts {
		var exists int
		if err := db.QueryRowContext(ctx, "SELECT 1 FROM attachments WHERE id = ?", a.id).Scan(&exists); err == nil {
			continue
		}
		sum := sha256.Sum256(a.svgBody)
		shaHex := hex.EncodeToString(sum[:])
		relPath, err := attStore.SavePrivateBytes(ctx, a.person, a.id, a.svgBody)
		if err != nil {
			return fmt.Errorf("save synthetic attachment %s: %w", a.id, err)
		}
		var encArg any
		if a.encID != "" {
			encArg = a.encID
		}
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO attachments (
				id, person_id, encounter_id, original_filename, mime_type, media_kind, size_bytes,
				sha256, storage_rel_path, encryption_scheme, consent_recorded, version,
				uploaded_by_account_id, recorded_at, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?, ?)
		`, a.id, a.person, encArg, a.filename, a.mime, a.kind, len(a.svgBody),
			shaHex, relPath, attStore.EncryptionScheme(), a.actor, a.recorded, a.recorded, a.recorded); err != nil {
			return fmt.Errorf("insert synthetic attachment %s: %w", a.id, err)
		}
	}

	// 6. Pending Name-Mismatch ImportJob ("林明渊" vs target "林明远") ready in review queue!
	candMismatch, _ := json.Marshal(map[string]any{
		"title":            "待核对门诊检验单（原件姓名林明渊）",
		"encounter_type":   "outpatient",
		"body_region":      "metabolic",
		"occurred_at":      "2026-10-19T08:30:00Z",
		"sampled_at":       "2026-10-19T07:45:00Z",
		"chief_complaint":  "例行空腹复测",
		"summary":          "扫描单打印姓名为「林明渊」，与当前目标档案「林明远」存在 1 字差异，须人工对照原件核实。",
		"attribution_role": "lab_report",
	})
	if _, err := db.ExecContext(ctx, `
		INSERT OR IGNORE INTO import_jobs (
			id, person_id, attachment_id, job_type, status, candidate_payload_json,
			name_mismatch_detected, extracted_patient_name, warning_flags_json,
			error_code, error_message, retry_count, compute_provider,
			created_by_account_id, created_at, updated_at
		) VALUES (
			'imp_lin_name_mismatch', 'person_lin_mingyuan', 'att_lin_mismatch_scan', 'ocr_image', 'needs_review',
			?, 1, '林明渊', '["name_mismatch"]', '', '', 0, 'none',
			'acc_lin_family', '2026-10-19T08:40:00Z', '2026-10-19T08:40:00Z'
		)
	`, string(candMismatch)); err != nil {
		return fmt.Errorf("seed name mismatch import_job: %w", err)
	}

	// 7. SourceRefs linking encounters & import job to attachments.
	sourceRefs := []struct {
		id, person, attID, jobID, tType, tID, role, label, created string
	}{
		{"sr_lin_metabolic_01", "person_lin_mingyuan", "att_lin_metabolic_report", "", "encounter", "enc_lin_metabolic_01", "lab_report", "2026-09-12 内分泌检验原件", "2026-09-12T12:00:00Z"},
		{"sr_lin_thyroid_01", "person_lin_mingyuan", "att_lin_thyroid_ultrasound", "", "encounter", "enc_lin_thyroid_01", "clinician_opinion", "2026-10-05 甲状腺彩超原件", "2026-10-05T14:00:00Z"},
		{"sr_lin_mismatch_01", "person_lin_mingyuan", "att_lin_mismatch_scan", "imp_lin_name_mismatch", "import_job", "imp_lin_name_mismatch", "lab_report", "待核对检验单（姓名差异）", "2026-10-19T08:40:00Z"},
		{"sr_xiaohe_ent_01", "person_lin_xiaohe", "att_xiaohe_cbc_report", "", "encounter", "enc_xiaohe_ent_01", "clinician_opinion", "2026-10-18 儿童耳鼻喉复诊原件", "2026-10-18T13:00:00Z"},
		{"sr_zhou_exam_01", "person_zhou_qihang", "att_zhou_annual_exam", "", "encounter", "enc_zhou_exam_01", "lab_report", "2026-10-18 年度体检原件", "2026-10-18T15:00:00Z"},
	}
	for _, sr := range sourceRefs {
		var jobArg any
		if sr.jobID != "" {
			jobArg = sr.jobID
		}
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO source_refs (
				id, person_id, attachment_id, import_job_id, target_entity_type, target_entity_id,
				attribution_role, page_number, excerpt_label, created_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
		`, sr.id, sr.person, sr.attID, jobArg, sr.tType, sr.tID, sr.role, sr.label, sr.created); err != nil {
			return fmt.Errorf("seed source_ref %s: %w", sr.id, err)
		}
	}

	// 8. Observations (strictly separated by metric_code + unit_raw + source_device).
	type seedObs struct {
		id, person, encID, srID, cat, code, name, region, valRaw string
		valNum                                                   float64
		unit, refRange, flag, sampled, device, ctxTag, dedupKey  string
		actor                                                    string
	}
	observations := []seedObs{
		// 林明远: 8 fasting fingerstick glucose (mmol/L) improving from 7.6 -> 6.0 after starting Metformin on 2026-09-14
		{"obs_lin_fg_01", "person_lin_mingyuan", "", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "7.6", 7.6, "mmol/L", "3.9 - 6.1", "high", "2026-09-02T07:30:00Z", "fingerstick_meter", "fasting", "fg-20260902", "acc_lin_family"},
		{"obs_lin_fg_02", "person_lin_mingyuan", "", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "7.4", 7.4, "mmol/L", "3.9 - 6.1", "high", "2026-09-09T07:25:00Z", "fingerstick_meter", "fasting", "fg-20260909", "acc_lin_family"},
		{"obs_lin_fg_03", "person_lin_mingyuan", "enc_lin_metabolic_01", "sr_lin_metabolic_01", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "7.3", 7.3, "mmol/L", "3.9 - 6.1", "high", "2026-09-12T07:50:00Z", "fingerstick_meter", "fasting", "fg-20260912", "acc_lin_family"},
		{"obs_lin_fg_04", "person_lin_mingyuan", "", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "6.9", 6.9, "mmol/L", "3.9 - 6.1", "high", "2026-09-20T07:30:00Z", "fingerstick_meter", "fasting", "fg-20260920", "acc_lin_family"},
		{"obs_lin_fg_05", "person_lin_mingyuan", "", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "6.6", 6.6, "mmol/L", "3.9 - 6.1", "high", "2026-09-28T07:20:00Z", "fingerstick_meter", "fasting", "fg-20260928", "acc_lin_family"},
		{"obs_lin_fg_06", "person_lin_mingyuan", "", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "6.4", 6.4, "mmol/L", "3.9 - 6.1", "high", "2026-10-05T07:35:00Z", "fingerstick_meter", "fasting", "fg-20261005", "acc_lin_family"},
		{"obs_lin_fg_07", "person_lin_mingyuan", "", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "6.2", 6.2, "mmol/L", "3.9 - 6.1", "high", "2026-10-12T07:30:00Z", "fingerstick_meter", "fasting", "fg-20261012", "acc_lin_family"},
		{"obs_lin_fg_08", "person_lin_mingyuan", "enc_lin_metabolic_02", "", "metabolic", "glucose", "指尖空腹血糖", "metabolic", "6.0", 6.0, "mmol/L", "3.9 - 6.1", "normal", "2026-10-18T07:40:00Z", "fingerstick_meter", "fasting", "fg-20261018", "acc_lin_family"},

		// 林明远: 3 separate CGM readings (mg/dL) - NEVER mixed with mmol/L!
		{"obs_lin_cgm_01", "person_lin_mingyuan", "", "", "metabolic", "glucose", "动态血糖 CGM", "metabolic", "156", 156, "mg/dL", "70 - 140", "high", "2026-09-16T13:30:00Z", "cgm_sensor", "postprandial", "cgm-20260916", "acc_lin_family"},
		{"obs_lin_cgm_02", "person_lin_mingyuan", "", "", "metabolic", "glucose", "动态血糖 CGM", "metabolic", "138", 138, "mg/dL", "70 - 140", "normal", "2026-10-01T13:20:00Z", "cgm_sensor", "postprandial", "cgm-20261001", "acc_lin_family"},
		{"obs_lin_cgm_03", "person_lin_mingyuan", "", "", "metabolic", "glucose", "动态血糖 CGM", "metabolic", "124", 124, "mg/dL", "70 - 140", "normal", "2026-10-15T13:15:00Z", "cgm_sensor", "postprandial", "cgm-20261015", "acc_lin_family"},

		// 林明远: 4 hospital serum uric acid (μmol/L) improving from 512 -> 408 after starting Febuxostat on 2026-09-14
		{"obs_lin_ua_01", "person_lin_mingyuan", "enc_lin_metabolic_01", "sr_lin_metabolic_01", "metabolic", "uric_acid", "医院血清尿酸", "metabolic", "512", 512, "μmol/L", "208 - 428", "high", "2026-09-12T07:55:00Z", "hospital_lab", "fasting", "ua-hosp-20260912", "acc_lin_family"},
		{"obs_lin_ua_02", "person_lin_mingyuan", "", "", "metabolic", "uric_acid", "医院血清尿酸", "metabolic", "476", 476, "μmol/L", "208 - 428", "high", "2026-09-26T08:10:00Z", "hospital_lab", "fasting", "ua-hosp-20260926", "acc_lin_family"},
		{"obs_lin_ua_03", "person_lin_mingyuan", "", "", "metabolic", "uric_acid", "医院血清尿酸", "metabolic", "438", 438, "μmol/L", "208 - 428", "high", "2026-10-08T08:05:00Z", "hospital_lab", "fasting", "ua-hosp-20261008", "acc_lin_family"},
		{"obs_lin_ua_04", "person_lin_mingyuan", "enc_lin_metabolic_02", "", "metabolic", "uric_acid", "医院血清尿酸", "metabolic", "408", 408, "μmol/L", "208 - 428", "normal", "2026-10-18T07:45:00Z", "hospital_lab", "fasting", "ua-hosp-20261018", "acc_lin_family"},

		// 林明远: 2 separate home uric acid (mg/dL) - NEVER mixed with μmol/L!
		{"obs_lin_hua_01", "person_lin_mingyuan", "", "", "metabolic", "uric_acid", "家用尿酸仪", "metabolic", "8.1", 8.1, "mg/dL", "3.5 - 7.2", "high", "2026-09-22T07:40:00Z", "home_uric_meter", "fasting", "ua-home-20260922", "acc_lin_family"},
		{"obs_lin_hua_02", "person_lin_mingyuan", "", "", "metabolic", "uric_acid", "家用尿酸仪", "metabolic", "6.9", 6.9, "mg/dL", "3.5 - 7.2", "normal", "2026-10-14T07:35:00Z", "home_uric_meter", "fasting", "ua-home-20261014", "acc_lin_family"},

		// 周启航: isolated cardiovascular observation
		{"obs_zhou_bp_01", "person_zhou_qihang", "enc_zhou_exam_01", "sr_zhou_exam_01", "cardiovascular", "systolic_bp", "收缩压", "cardiovascular", "122", 122, "mmHg", "90 - 139", "normal", "2026-10-18T08:15:00Z", "hospital_lab", "resting", "zhou-bp-20261018", "acc_zhou_isolated"},
	}

	for _, o := range observations {
		var encArg, srArg any
		if o.encID != "" {
			encArg = o.encID
		}
		if o.srID != "" {
			srArg = o.srID
		}
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO observations (
				id, person_id, encounter_id, source_ref_id, category, metric_code, metric_name,
				body_region, value_raw, value_num, unit_raw, ref_range_raw, abnormal_flag,
				sampled_at, sampled_tz, source_device, context_tag, dedup_key, occurred_at,
				recorded_at, confirmation_status, notes, version, created_by_account_id,
				created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '+08:00', ?, ?, ?, ?, ?, 'confirmed', '', 1, ?, ?, ?)
		`, o.id, o.person, encArg, srArg, o.cat, o.code, o.name, o.region, o.valRaw, o.valNum,
			o.unit, o.refRange, o.flag, o.sampled, o.device, o.ctxTag, o.dedupKey,
			o.sampled, o.sampled, o.actor, o.sampled, o.sampled); err != nil {
			return fmt.Errorf("seed observation %s: %w", o.id, err)
		}
	}

	// 9. Active Medication Plans.
	plans := []struct {
		id, person, encID, srID, name, dose, unit, route, freq, schedJSON, instr, prescriber, startDate, occ, actor string
	}{
		{
			"med_lin_metformin", "person_lin_mingyuan", "enc_lin_metabolic_01", "sr_lin_metabolic_01",
			"二甲双胍缓释片", "500", "mg", "oral", "daily", `{"times":["19:30"],"body_region":"metabolic"}`,
			"晚餐后随餐整片吞服，每日 1 次", "陈医生（合成）", "2026-09-14", "2026-09-14T11:30:00Z", "acc_lin_family",
		},
		{
			"med_lin_febuxostat", "person_lin_mingyuan", "enc_lin_metabolic_01", "sr_lin_metabolic_01",
			"非布司他片", "20", "mg", "oral", "daily", `{"times":["08:30"],"body_region":"metabolic"}`,
			"每日早餐后口服 1 次，注意规律饮水", "陈医生（合成）", "2026-09-14", "2026-09-14T00:30:00Z", "acc_lin_family",
		},
		{
			"med_xiaohe_nasal", "person_lin_xiaohe", "enc_xiaohe_ent_01", "sr_xiaohe_ent_01",
			"糠酸莫米松鼻喷雾剂", "50", "μg", "nasal", "daily", `{"times":["21:00"],"body_region":"respiratory"}`,
			"每晚睡前每侧鼻孔各 1 喷", "刘医生（合成）", "2026-10-01", "2026-10-01T13:00:00Z", "acc_lin_family",
		},
	}
	for _, p := range plans {
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO medication_plans (
				id, person_id, encounter_id, source_ref_id, medication_name, dose_amount, dose_unit,
				route, frequency_type, schedule_json, instructions, prescriber_name, is_prescription,
				status, start_date, occurred_at, recorded_at, confirmation_status, version,
				created_by_account_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 'active', ?, ?, ?, 'confirmed', 1, ?, ?, ?)
		`, p.id, p.person, p.encID, p.srID, p.name, p.dose, p.unit, p.route, p.freq, p.schedJSON,
			p.instr, p.prescriber, p.startDate, p.occ, p.occ, p.actor, p.occ, p.occ); err != nil {
			return fmt.Errorf("seed medication_plan %s: %w", p.id, err)
		}
	}

	// 10. Dose Events (taken / backfilled / skipped / unknown — unlogged never called missed).
	doses := []struct {
		id, person, planID, actualTime, dose, unit, status, notes, occ, actor string
	}{
		{"dose_lin_01", "person_lin_mingyuan", "med_lin_metformin", "2026-09-15T11:40:00Z", "500", "mg", "taken", "晚餐后按时服用", "2026-09-15T11:40:00Z", "acc_lin_family"},
		{"dose_lin_02", "person_lin_mingyuan", "med_lin_metformin", "2026-09-25T12:10:00Z", "500", "mg", "backfilled", "次日补记", "2026-09-25T12:10:00Z", "acc_lin_family"},
		{"dose_lin_03", "person_lin_mingyuan", "med_lin_metformin", "", "", "", "skipped", "外出未随身携带，当次跳过", "2026-10-03T11:30:00Z", "acc_lin_family"},
		{"dose_lin_04", "person_lin_mingyuan", "med_lin_metformin", "2026-10-10T11:35:00Z", "500", "mg", "taken", "规律服用", "2026-10-10T11:35:00Z", "acc_lin_family"},
		{"dose_lin_05", "person_lin_mingyuan", "med_lin_febuxostat", "2026-09-18T00:35:00Z", "20", "mg", "taken", "早餐后服用", "2026-09-18T00:35:00Z", "acc_lin_family"},
		{"dose_lin_06", "person_lin_mingyuan", "med_lin_febuxostat", "", "", "", "unknown", "当日尚未打卡", "2026-10-16T00:30:00Z", "acc_lin_family"},
		{"dose_lin_07", "person_lin_mingyuan", "med_lin_febuxostat", "2026-10-18T00:30:00Z", "20", "mg", "taken", "复诊日按时服用", "2026-10-18T00:30:00Z", "acc_lin_family"},
		{"dose_xiaohe_01", "person_lin_xiaohe", "med_xiaohe_nasal", "2026-10-15T13:05:00Z", "50", "μg", "taken", "睡前已完成", "2026-10-15T13:05:00Z", "acc_lin_family"},
		{"dose_xiaohe_02", "person_lin_xiaohe", "med_xiaohe_nasal", "", "", "", "unknown", "待家长晚间确认", "2026-10-18T13:00:00Z", "acc_lin_family"},
	}
	for _, d := range doses {
		var actualArg any
		if d.actualTime != "" {
			actualArg = d.actualTime
		}
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO dose_events (
				id, person_id, medication_plan_id, actual_time, actual_dose, actual_dose_unit,
				status, notes, occurred_at, recorded_at, confirmation_status, version,
				recorded_by_account_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 1, ?, ?, ?)
		`, d.id, d.person, d.planID, actualArg, d.dose, d.unit, d.status, d.notes,
			d.occ, d.occ, d.actor, d.occ, d.occ); err != nil {
			return fmt.Errorf("seed dose_event %s: %w", d.id, err)
		}
	}

	// 11. Follow-Ups (doctor_explicit due + user_set pending + 林小禾 ENT follow-up).
	followUps := []struct {
		id, person, encID, srID, title, desc, region, dueDate, dateSource, status, occ, actor string
	}{
		{
			"fu_lin_thyroid_due", "person_lin_mingyuan", "enc_lin_thyroid_01", "sr_lin_thyroid_01",
			"甲状腺结节彩超复查", "按 2026-10-05 超声医生明确建议复查右侧叶结节", "thyroid",
			"2026-11-05", "doctor_explicit", "due", "2026-10-05T14:00:00Z", "acc_lin_family",
		},
		{
			"fu_lin_metabolic_pending", "person_lin_mingyuan", "enc_lin_metabolic_02", "sr_lin_metabolic_01",
			"内分泌复诊复查空腹血糖与血清尿酸", "本人设置的 1 个月阶段复评提醒", "metabolic",
			"2026-11-18", "user_set", "pending", "2026-10-18T11:20:00Z", "acc_lin_family",
		},
		{
			"fu_xiaohe_ent_due", "person_lin_xiaohe", "enc_xiaohe_ent_01", "sr_xiaohe_ent_01",
			"儿童耳鼻喉科鼻炎随访复查", "按医生建议 4 周后评估鼻喷剂疗效", "respiratory",
			"2026-11-12", "doctor_explicit", "due", "2026-10-18T13:00:00Z", "acc_lin_family",
		},
	}
	for _, f := range followUps {
		if _, err := db.ExecContext(ctx, `
			INSERT OR IGNORE INTO follow_ups (
				id, person_id, encounter_id, source_ref_id, title, description, body_region,
				due_date, date_source, status, occurred_at, recorded_at, confirmation_status,
				version, created_by_account_id, created_at, updated_at
			) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', 1, ?, ?, ?)
		`, f.id, f.person, f.encID, f.srID, f.title, f.desc, f.region, f.dueDate, f.dateSource,
			f.status, f.occ, f.occ, f.actor, f.occ, f.occ); err != nil {
			return fmt.Errorf("seed follow_up %s: %w", f.id, err)
		}
	}

	_ = time.UTC
	return nil
}

// buildSyntheticReportSVG generates a crisp, emoji-free synthetic document preview SVG for private storage.
func buildSyntheticReportSVG(header string, patientName string, dateStr string, lines []string) []byte {
	rows := ""
	for i, line := range lines {
		y := 156 + i*34
		rows += fmt.Sprintf(`<text x="36" y="%d" font-family="Inter, PingFang SC, Microsoft YaHei, sans-serif" font-size="14" fill="#1F2937">%s</text>`, y, line)
	}
	svg := fmt.Sprintf(`<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="640" height="320" viewBox="0 0 640 320">
  <rect width="640" height="320" fill="#FFFFFF" stroke="#D1D5DB" stroke-width="2" rx="12"/>
  <rect x="0" y="0" width="640" height="56" fill="#F8FAFC" rx="12"/>
  <line x1="0" y1="56" x2="640" y2="56" stroke="#E5E7EB" stroke-width="1"/>
  <text x="36" y="34" font-family="Inter, sans-serif" font-size="14" font-weight="600" fill="#0F766E">%s</text>
  <text x="520" y="34" font-family="Inter, sans-serif" font-size="12" fill="#64748B">%s</text>
  <text x="36" y="96" font-family="Inter, PingFang SC, Microsoft YaHei, sans-serif" font-size="18" font-weight="600" fill="#111827">Patient: %s</text>
  <line x1="36" y1="116" x2="604" y2="116" stroke="#E5E7EB" stroke-width="1"/>
  %s
  <text x="36" y="294" font-family="Inter, sans-serif" font-size="11" fill="#9CA3AF">OwnCore.Health Synthetic Fixture Only - Not Real Medical Data</text>
</svg>`, header, dateStr, patientName, rows)
	return []byte(svg)
}
