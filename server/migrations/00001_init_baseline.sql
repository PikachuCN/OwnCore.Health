-- +goose Up
-- OwnCore.Health M0 SQLite Baseline Schema
-- All timestamps use RFC3339 / ISO-8601 UTC strings unless paired with explicit timezone columns (e.g. sampled_tz).
-- Enforces Account != Person isolation, per-person attachment dedup, strict source traceability, and auditability.

-- 1. accounts: Operator identities (Account != Person).
CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL DEFAULT '',
    external_subject TEXT UNIQUE,
    -- Ops-only flag for server/account lifecycle management; NEVER grants implicit access to adult medical records.
    is_system_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_system_admin IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'locked')),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- 2. persons: Health archive subjects (owned by self or managed under guardianship).
CREATE TABLE persons (
    id TEXT PRIMARY KEY,
    display_name TEXT NOT NULL,
    relation_label TEXT NOT NULL DEFAULT '',
    birth_date TEXT,
    biological_sex TEXT NOT NULL DEFAULT 'unknown' CHECK (biological_sex IN ('female', 'male', 'other', 'unknown')),
    is_minor INTEGER NOT NULL DEFAULT 0 CHECK (is_minor IN (0, 1)),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    archived_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- 3. grants: Explicit least-privilege authorization bindings from Person to Account.
CREATE TABLE grants (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    grantee_account_id TEXT NOT NULL REFERENCES accounts(id),
    granted_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    role TEXT NOT NULL CHECK (role IN ('owner', 'guardian', 'caregiver', 'viewer', 'agent')),
    scopes_json TEXT NOT NULL DEFAULT '[]',
    valid_from TEXT,
    expires_at TEXT,
    revoked_at TEXT,
    revoked_by_account_id TEXT REFERENCES accounts(id),
    notes TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_grants_person_grantee ON grants (person_id, grantee_account_id);
CREATE INDEX idx_grants_grantee_active ON grants (grantee_account_id, revoked_at, expires_at);

-- 4. encounters: Clinical visits or grouped capture sessions.
CREATE TABLE encounters (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_type TEXT NOT NULL DEFAULT 'outpatient' CHECK (
        encounter_type IN ('outpatient', 'inpatient', 'emergency', 'physical_exam', 'home_visit', 'telehealth', 'self_record', 'other')
    ),
    title TEXT NOT NULL,
    facility_name TEXT NOT NULL DEFAULT '',
    department_name TEXT NOT NULL DEFAULT '',
    clinician_name TEXT NOT NULL DEFAULT '',
    chief_complaint TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    body_region TEXT NOT NULL DEFAULT '',
    occurred_at TEXT NOT NULL,
    sampled_at TEXT,
    recorded_at TEXT NOT NULL,
    source_origin TEXT NOT NULL DEFAULT 'user_manual' CHECK (
        source_origin IN ('clinician_document', 'user_manual', 'device_import', 'audio_transcript', 'model_candidate')
    ),
    confirmation_status TEXT NOT NULL DEFAULT 'draft' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    confirmed_by_account_id TEXT REFERENCES accounts(id),
    confirmed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_encounters_person_occurred ON encounters (person_id, occurred_at DESC);

-- 5. attachments: Immutable raw source files stored in private attachments_dir (NEVER public static).
CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_id TEXT REFERENCES encounters(id),
    original_filename TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'pdf', 'audio', 'csv', 'document', 'other')),
    size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
    sha256 TEXT NOT NULL,
    storage_rel_path TEXT NOT NULL,
    encryption_scheme TEXT NOT NULL DEFAULT 'none',
    page_count INTEGER,
    duration_ms INTEGER,
    consent_recorded INTEGER NOT NULL DEFAULT 0 CHECK (consent_recorded IN (0, 1)),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    uploaded_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    recorded_at TEXT NOT NULL,
    deleted_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    -- Strictly per-person dedup; NEVER enforce a global UNIQUE(sha256) across persons.
    UNIQUE (person_id, sha256)
);

CREATE INDEX idx_attachments_person_encounter ON attachments (person_id, encounter_id);

-- 6. import_jobs: Per-item async ingestion, extraction, conflict check, and confirmation pipeline state.
CREATE TABLE import_jobs (
    id TEXT PRIMARY KEY,
    batch_id TEXT,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_id TEXT REFERENCES encounters(id),
    attachment_id TEXT REFERENCES attachments(id),
    job_type TEXT NOT NULL CHECK (
        job_type IN ('pdf_text', 'ocr_image', 'ocr_pdf', 'audio_transcript', 'csv_device', 'manual_capture')
    ),
    status TEXT NOT NULL DEFAULT 'queued' CHECK (
        status IN ('queued', 'processing', 'needs_review', 'partially_confirmed', 'confirmed', 'failed', 'cancelled', 'duplicate_skipped')
    ),
    candidate_payload_json TEXT NOT NULL DEFAULT '{}',
    name_mismatch_detected INTEGER NOT NULL DEFAULT 0 CHECK (name_mismatch_detected IN (0, 1)),
    extracted_patient_name TEXT NOT NULL DEFAULT '',
    warning_flags_json TEXT NOT NULL DEFAULT '[]',
    error_code TEXT NOT NULL DEFAULT '',
    error_message TEXT NOT NULL DEFAULT '',
    retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
    compute_provider TEXT NOT NULL DEFAULT 'none',
    external_consent_id TEXT,
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    confirmed_by_account_id TEXT REFERENCES accounts(id),
    confirmed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_import_jobs_person_status ON import_jobs (person_id, status, created_at DESC);
CREATE INDEX idx_import_jobs_batch ON import_jobs (batch_id);

-- 7. source_refs: Exact source anchors linking structured facts back to PDF pages, image regions, or audio segments.
CREATE TABLE source_refs (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    attachment_id TEXT REFERENCES attachments(id),
    import_job_id TEXT REFERENCES import_jobs(id),
    target_entity_type TEXT NOT NULL DEFAULT '',
    target_entity_id TEXT NOT NULL DEFAULT '',
    attribution_role TEXT NOT NULL DEFAULT 'clinician_opinion' CHECK (
        attribution_role IN ('patient_self_report', 'clinician_opinion', 'lab_report', 'device_reading', 'model_summary')
    ),
    page_number INTEGER CHECK (page_number IS NULL OR page_number >= 1),
    bbox_json TEXT,
    audio_start_ms INTEGER CHECK (audio_start_ms IS NULL OR audio_start_ms >= 0),
    audio_end_ms INTEGER CHECK (audio_end_ms IS NULL OR audio_end_ms >= 0),
    excerpt_label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
);

CREATE INDEX idx_source_refs_person_attachment ON source_refs (person_id, attachment_id);
CREATE INDEX idx_source_refs_target ON source_refs (target_entity_type, target_entity_id);

-- 8. observations: Lab results, vitals, and home measurements preserving raw value/unit/timezone/device/context.
CREATE TABLE observations (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_id TEXT REFERENCES encounters(id),
    source_ref_id TEXT REFERENCES source_refs(id),
    category TEXT NOT NULL,
    metric_code TEXT NOT NULL,
    metric_name TEXT NOT NULL,
    body_region TEXT NOT NULL DEFAULT 'metabolic',
    value_raw TEXT NOT NULL,
    value_num REAL,
    unit_raw TEXT NOT NULL DEFAULT '',
    ref_range_raw TEXT NOT NULL DEFAULT '',
    abnormal_flag TEXT NOT NULL DEFAULT 'unknown' CHECK (
        abnormal_flag IN ('normal', 'high', 'low', 'critical', 'abnormal', 'unknown')
    ),
    sampled_at TEXT NOT NULL,
    sampled_tz TEXT NOT NULL DEFAULT 'UTC',
    source_device TEXT NOT NULL DEFAULT 'manual',
    context_tag TEXT NOT NULL DEFAULT 'unknown' CHECK (
        context_tag IN ('fasting', 'postprandial', 'pre_meal', 'bedtime', 'resting', 'post_exercise', 'random', 'unknown')
    ),
    dedup_key TEXT,
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    confirmation_status TEXT NOT NULL DEFAULT 'draft' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    notes TEXT NOT NULL DEFAULT '',
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- Device/import dedup strictly scoped to (person_id, source_device, dedup_key); never merge distinct readings by minute.
CREATE UNIQUE INDEX idx_observations_device_dedup
    ON observations (person_id, source_device, dedup_key)
    WHERE dedup_key IS NOT NULL;
CREATE INDEX idx_observations_person_metric_sampled
    ON observations (person_id, metric_code, sampled_at DESC);

-- 9. conditions: Diagnoses, findings, and tracked health topics (self-reported never masquerades as doctor diagnosis).
CREATE TABLE conditions (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_id TEXT REFERENCES encounters(id),
    source_ref_id TEXT REFERENCES source_refs(id),
    name TEXT NOT NULL,
    body_region TEXT NOT NULL DEFAULT '',
    clinical_status TEXT NOT NULL DEFAULT 'active' CHECK (
        clinical_status IN ('active', 'monitoring', 'resolved', 'ruled_out', 'unknown')
    ),
    assertion_source TEXT NOT NULL DEFAULT 'user_reported' CHECK (
        assertion_source IN ('clinician_diagnosis', 'report_finding', 'user_reported', 'model_candidate')
    ),
    severity TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    confirmation_status TEXT NOT NULL DEFAULT 'draft' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_conditions_person_region ON conditions (person_id, body_region, clinical_status);

-- 10. medication_plans: Prescribed or tracked medication regimens; stopping terminates future doses without erasing history.
CREATE TABLE medication_plans (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_id TEXT REFERENCES encounters(id),
    condition_id TEXT REFERENCES conditions(id),
    source_ref_id TEXT REFERENCES source_refs(id),
    medication_name TEXT NOT NULL,
    dose_amount TEXT NOT NULL,
    dose_unit TEXT NOT NULL,
    route TEXT NOT NULL DEFAULT 'oral',
    frequency_type TEXT NOT NULL CHECK (frequency_type IN ('daily', 'weekly', 'prn', 'custom')),
    schedule_json TEXT NOT NULL DEFAULT '{}',
    instructions TEXT NOT NULL DEFAULT '',
    prescriber_name TEXT NOT NULL DEFAULT '',
    is_prescription INTEGER NOT NULL DEFAULT 1 CHECK (is_prescription IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'stopped', 'completed')),
    start_date TEXT NOT NULL,
    end_date TEXT,
    stopped_at TEXT,
    stop_reason TEXT NOT NULL DEFAULT '',
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    confirmation_status TEXT NOT NULL DEFAULT 'draft' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_medication_plans_person_status ON medication_plans (person_id, status);

-- 11. dose_events: Actual medication adherence records (unlogged = unknown, never treated as missed or auto-taken).
CREATE TABLE dose_events (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    medication_plan_id TEXT NOT NULL REFERENCES medication_plans(id),
    scheduled_time TEXT,
    actual_time TEXT,
    actual_dose TEXT NOT NULL DEFAULT '',
    actual_dose_unit TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'unknown' CHECK (
        status IN ('taken', 'skipped', 'snoozed', 'backfilled', 'unknown')
    ),
    snoozed_until TEXT,
    notes TEXT NOT NULL DEFAULT '',
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    confirmation_status TEXT NOT NULL DEFAULT 'confirmed' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    recorded_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_dose_events_person_plan_time ON dose_events (person_id, medication_plan_id, occurred_at DESC);

-- 12. follow_ups: Scheduled clinical follow-ups distinguishing explicit doctor dates, user dates, and inferred pending dates.
CREATE TABLE follow_ups (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    encounter_id TEXT REFERENCES encounters(id),
    condition_id TEXT REFERENCES conditions(id),
    source_ref_id TEXT REFERENCES source_refs(id),
    completed_encounter_id TEXT REFERENCES encounters(id),
    completed_attachment_id TEXT REFERENCES attachments(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    body_region TEXT NOT NULL DEFAULT '',
    due_date TEXT,
    date_source TEXT NOT NULL CHECK (date_source IN ('doctor_explicit', 'user_set', 'inferred_pending')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (
        status IN ('pending', 'due', 'overdue', 'completed', 'cancelled')
    ),
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    confirmation_status TEXT NOT NULL DEFAULT 'draft' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_follow_ups_person_status_due ON follow_ups (person_id, status, due_date);

-- 13. care_goals: Daily care goals and family agreements (non-doctor dietary notes must have is_medical_order = 0).
CREATE TABLE care_goals (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    condition_id TEXT REFERENCES conditions(id),
    source_ref_id TEXT REFERENCES source_refs(id),
    category TEXT NOT NULL DEFAULT 'lifestyle' CHECK (
        category IN ('weekly_care', 'diet_restriction', 'lifestyle', 'routine', 'family_agreement')
    ),
    title TEXT NOT NULL,
    agreed_action TEXT NOT NULL DEFAULT '',
    responsible_label TEXT NOT NULL DEFAULT '',
    next_review_at TEXT,
    progress_note TEXT NOT NULL DEFAULT '',
    is_medical_order INTEGER NOT NULL DEFAULT 0 CHECK (is_medical_order IN (0, 1)),
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'paused', 'archived')),
    occurred_at TEXT NOT NULL,
    recorded_at TEXT NOT NULL,
    confirmation_status TEXT NOT NULL DEFAULT 'confirmed' CHECK (
        confirmation_status IN ('draft', 'pending_review', 'confirmed', 'rejected', 'superseded')
    ),
    version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE INDEX idx_care_goals_person_status ON care_goals (person_id, status);

-- 14. revisions: Immutable historical versions whenever structured medical facts are corrected.
CREATE TABLE revisions (
    id TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES persons(id),
    entity_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    version INTEGER NOT NULL CHECK (version >= 1),
    change_reason TEXT NOT NULL DEFAULT '',
    snapshot_json TEXT NOT NULL,
    changed_by_account_id TEXT NOT NULL REFERENCES accounts(id),
    created_at TEXT NOT NULL,
    UNIQUE (entity_type, entity_id, version)
);

CREATE INDEX idx_revisions_person_entity ON revisions (person_id, entity_type, entity_id, version DESC);

-- 15. audits: Security, access, grant change, and export audit trail (strictly free of PHI/secrets).
CREATE TABLE audits (
    id TEXT PRIMARY KEY,
    actor_account_id TEXT REFERENCES accounts(id),
    actor_role TEXT NOT NULL DEFAULT '',
    person_id TEXT REFERENCES persons(id),
    action TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id TEXT NOT NULL DEFAULT '',
    outcome TEXT NOT NULL CHECK (outcome IN ('allowed', 'denied', 'error')),
    request_id TEXT NOT NULL DEFAULT '',
    metadata_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
);

CREATE INDEX idx_audits_person_created ON audits (person_id, created_at DESC);
CREATE INDEX idx_audits_actor_created ON audits (actor_account_id, created_at DESC);

-- 16. idempotency_keys: Prevents duplicate mutations on retries (uploads, observations, dose check-ins).
CREATE TABLE idempotency_keys (
    account_id TEXT NOT NULL REFERENCES accounts(id),
    person_id TEXT NOT NULL DEFAULT '',
    idempotency_key TEXT NOT NULL,
    request_method TEXT NOT NULL,
    request_path TEXT NOT NULL,
    request_hash TEXT NOT NULL,
    response_status INTEGER NOT NULL,
    response_body_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    PRIMARY KEY (account_id, person_id, idempotency_key)
);

CREATE INDEX idx_idempotency_keys_expires ON idempotency_keys (expires_at);

-- +goose Down
-- Dropped strictly in reverse foreign-key dependency order for clean rollback drills.
DROP TABLE IF EXISTS idempotency_keys;
DROP TABLE IF EXISTS audits;
DROP TABLE IF EXISTS revisions;
DROP TABLE IF EXISTS care_goals;
DROP TABLE IF EXISTS follow_ups;
DROP TABLE IF EXISTS dose_events;
DROP TABLE IF EXISTS medication_plans;
DROP TABLE IF EXISTS conditions;
DROP TABLE IF EXISTS observations;
DROP TABLE IF EXISTS source_refs;
DROP TABLE IF EXISTS import_jobs;
DROP TABLE IF EXISTS attachments;
DROP TABLE IF EXISTS encounters;
DROP TABLE IF EXISTS grants;
DROP TABLE IF EXISTS persons;
DROP TABLE IF EXISTS accounts;
