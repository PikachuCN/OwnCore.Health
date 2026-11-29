export type CapabilityStatus =
  | 'm0-scaffold'
  | 'm1-implemented'
  | 'm1-planned'
  | 'm2-planned'
  | 'external-unready'
  | (string & {});

export type HealthzStatus = 'ok' | 'degraded' | (string & {});
export type HealthzDbStatus = 'ok' | 'unconfigured' | 'error' | (string & {});

export interface HealthzResponse {
  status: HealthzStatus;
  db: HealthzDbStatus;
  timestamp?: string | null;
}

export interface MetaResponse {
  service: string;
  version: string;
  auth_mode: string;
  compute_enabled: boolean;
  compute_provider: string;
  synthetic_seed_enabled?: boolean;
  capabilities: Record<string, CapabilityStatus>;
}

export type GrantRole = 'owner' | 'guardian' | 'caregiver' | 'viewer' | 'agent';

export type GrantScope =
  | 'records:read'
  | 'records:write'
  | 'dose:write'
  | 'care:write'
  | 'summary:read'
  | 'attachment:raw_read'
  | 'candidate:write'
  | 'grants:manage'
  | 'person:delete'
  | 'export:read'
  | (string & {});

export type ConfirmationStatus =
  | 'draft'
  | 'pending_review'
  | 'confirmed'
  | 'rejected'
  | 'superseded';

export type ImportJobStatus =
  | 'queued'
  | 'processing'
  | 'needs_review'
  | 'partially_confirmed'
  | 'confirmed'
  | 'failed'
  | 'cancelled'
  | 'duplicate_skipped';

export type ImportJobType =
  | 'pdf_text'
  | 'ocr_image'
  | 'ocr_pdf'
  | 'audio_transcript'
  | 'csv_device'
  | 'manual_capture';

export type MediaKind = 'image' | 'pdf' | 'audio' | 'csv' | 'document' | 'other';

export type AttributionRole =
  | 'patient_self_report'
  | 'clinician_opinion'
  | 'lab_report'
  | 'device_reading'
  | 'model_summary';

export type ContextTag =
  | 'fasting'
  | 'postprandial'
  | 'pre_meal'
  | 'bedtime'
  | 'resting'
  | 'post_exercise'
  | 'random'
  | 'unknown';

export type AbnormalFlag =
  | 'normal'
  | 'high'
  | 'low'
  | 'critical'
  | 'abnormal'
  | 'unknown';

export type DoseStatus = 'taken' | 'skipped' | 'snoozed' | 'backfilled' | 'unknown';

export type MedicationPlanStatus = 'active' | 'paused' | 'stopped' | 'completed';

export type FollowUpDateSource = 'doctor_explicit' | 'user_set' | 'inferred_pending';

export type FollowUpStatus = 'pending' | 'due' | 'overdue' | 'completed' | 'cancelled';

export type BodyRegionStatus =
  | 'has_records'
  | 'follow_up_needed'
  | 'report_abnormal'
  | 'no_data';

export type TimelineItemType =
  | 'encounter'
  | 'observation'
  | 'condition'
  | 'medication_plan'
  | 'dose_event'
  | 'follow_up'
  | 'care_goal';

export interface AccountSummary {
  id: string;
  username: string;
  display_name: string;
  is_system_admin: boolean;
  auth_mode: string;
}

export interface LoginResponse {
  access_token: string;
  token_type: string;
  expires_at: string;
  account: AccountSummary;
}

export interface AuthMeResponse {
  account: AccountSummary;
  accessible_person_count?: number;
  active_grants_count?: number;
}

export interface PersonWithGrant {
  id: string;
  display_name: string;
  relation_label: string;
  birth_date?: string | null;
  biological_sex: 'female' | 'male' | 'other' | 'unknown' | string;
  is_minor: boolean;
  my_role?: GrantRole;
  caller_role?: GrantRole | null;
  my_scopes?: GrantScope[];
  data_updated_at?: string | null;
  data_as_of?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreatePersonRequest {
  display_name: string;
  relation_label?: string;
  birth_date?: string | null;
  biological_sex?: 'female' | 'male' | 'other' | 'unknown';
  is_minor: boolean;
}

export interface GrantItem {
  id: string;
  person_id: string;
  grantee_account_id: string;
  grantee_username?: string;
  grantee_display_name?: string;
  granted_by_account_id: string;
  role: GrantRole;
  scopes: GrantScope[];
  valid_from?: string | null;
  expires_at?: string | null;
  revoked_at?: string | null;
  notes?: string;
  created_at: string;
  updated_at: string;
}

export interface CreateGrantRequest {
  grantee_username?: string;
  grantee_account_id?: string;
  role: GrantRole;
  scopes?: GrantScope[];
  expires_at?: string | null;
  notes?: string;
}

export interface BodyRegionCard {
  region_code: string;
  region_label: string;
  status: BodyRegionStatus;
  latest_evidence: string;
  next_step: string;
  record_count: number;
  latest_occurred_at?: string | null;
}

export interface MetricPoint {
  observation_id: string;
  value_raw: string;
  value_num: number | null;
  unit_raw: string;
  abnormal_flag: AbnormalFlag;
  sampled_at: string;
  sampled_tz: string;
  context_tag: ContextTag;
  source_ref_id?: string | null;
}

export interface MetricSeries {
  series_key: string;
  metric_code: string;
  metric_name: string;
  body_region: string;
  unit_raw: string;
  source_device: string;
  source_device_label: string;
  ref_range_raw: string;
  points: MetricPoint[];
}

export type MedicationMarkerType =
  | 'plan_started'
  | 'plan_stopped'
  | 'dose_taken'
  | 'dose_backfilled'
  | 'dose_skipped'
  | 'dose_unknown';

export interface MedicationMarker {
  id: string;
  medication_plan_id: string;
  medication_name: string;
  dose_label: string;
  event_type: MedicationMarkerType;
  occurred_at: string;
  body_region: string;
  notes: string;
}

export interface OverviewCounts {
  encounters: number;
  pending_imports: number;
  due_follow_ups: number;
  overdue_follow_ups: number;
  active_medications: number;
  observations: number;
}

export interface PersonOverview {
  person: PersonWithGrant;
  data_updated_at?: string | null;
  counts: OverviewCounts;
  body_regions: BodyRegionCard[];
  metric_series: MetricSeries[];
  medication_markers: MedicationMarker[];
  active_medications: MedicationPlan[];
  upcoming_follow_ups: FollowUp[];
}

export interface SourceRef {
  id: string;
  person_id: string;
  attachment_id?: string | null;
  import_job_id?: string | null;
  target_entity_type?: string;
  target_entity_id?: string;
  attribution_role: AttributionRole;
  page_number?: number | null;
  bbox_json?: string | null;
  audio_start_ms?: number | null;
  audio_end_ms?: number | null;
  excerpt_label?: string;
  created_at: string;
}

export interface Encounter {
  id: string;
  person_id: string;
  source_ref_id?: string | null;
  encounter_type: string;
  title: string;
  facility_name?: string;
  department_name?: string;
  clinician_name?: string;
  chief_complaint?: string;
  summary?: string;
  body_region?: string;
  occurred_at: string;
  sampled_at?: string | null;
  recorded_at: string;
  source_origin: string;
  confirmation_status: ConfirmationStatus;
  version: number;
  confirmed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CreateEncounterRequest {
  encounter_type?: string;
  title: string;
  facility_name?: string;
  department_name?: string;
  clinician_name?: string;
  chief_complaint?: string;
  summary?: string;
  body_region?: string;
  occurred_at: string;
  sampled_at?: string | null;
  source_origin?: string;
}

export interface UpdateEncounterRequest {
  title?: string;
  encounter_type?: string;
  facility_name?: string;
  department_name?: string;
  clinician_name?: string;
  chief_complaint?: string;
  summary?: string;
  body_region?: string;
  occurred_at?: string;
  sampled_at?: string | null;
  change_reason?: string;
}

export interface AttachmentMeta {
  id: string;
  person_id: string;
  encounter_id?: string | null;
  original_filename: string;
  mime_type: string;
  media_kind: MediaKind;
  size_bytes: number;
  sha256: string;
  encryption_scheme?: string;
  consent_recorded?: boolean;
  recorded_at?: string;
  created_at?: string;
}

export interface ImportJob {
  id: string;
  batch_id?: string | null;
  person_id: string;
  encounter_id?: string | null;
  attachment_id?: string | null;
  source_ref_id?: string | null;
  job_type: ImportJobType;
  status: ImportJobStatus;
  candidate_payload_json?: string;
  candidate_payload?: Record<string, unknown>;
  name_mismatch_detected: boolean;
  extracted_patient_name?: string | null;
  warning_flags?: string[];
  error_code?: string | null;
  error_message?: string | null;
  retry_count: number;
  compute_provider: string;
  confirmed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface ImportJobWithAttachment {
  import_job?: ImportJob;
  attachment?: AttachmentMeta | null;
  // Also tolerate flattened shape when server returns ImportJob fields directly
  id?: string;
  person_id?: string;
  status?: ImportJobStatus;
}

export interface CreateImportResponse {
  import_job: ImportJob;
  attachment?: AttachmentMeta | null;
  duplicate_in_person: boolean;
  message?: string;
}

export interface CreateManualImportRequest {
  title: string;
  encounter_type?: string;
  body_region?: string;
  occurred_at: string;
  sampled_at?: string | null;
  chief_complaint?: string;
  summary?: string;
  extracted_patient_name?: string;
  job_type?: ImportJobType;
}

export interface ConfirmImportRequest {
  acknowledge_name_mismatch: boolean;
  title?: string;
  encounter_type?: string;
  body_region?: string;
  occurred_at?: string;
  sampled_at?: string | null;
  chief_complaint?: string;
  summary?: string;
  attribution_role?: AttributionRole;
  page_number?: number | null;
}

export interface ConfirmImportResponse {
  import_job: ImportJob;
  encounter?: Encounter;
  source_ref?: SourceRef;
}

export interface Observation {
  id: string;
  person_id: string;
  encounter_id?: string | null;
  source_ref_id?: string | null;
  category: string;
  metric_code: string;
  metric_name: string;
  body_region: string;
  value_raw: string;
  value_num?: number | null;
  unit_raw: string;
  ref_range_raw: string;
  abnormal_flag: AbnormalFlag;
  sampled_at: string;
  sampled_tz: string;
  source_device: string;
  context_tag: ContextTag;
  dedup_key?: string | null;
  occurred_at: string;
  recorded_at: string;
  confirmation_status: ConfirmationStatus;
  notes?: string;
  version: number;
  created_at: string;
  updated_at: string;
}

export interface CreateObservationRequest {
  encounter_id?: string | null;
  source_ref_id?: string | null;
  category: string;
  metric_code: string;
  metric_name: string;
  body_region: string;
  value_raw: string;
  value_num?: number | null;
  unit_raw: string;
  ref_range_raw?: string;
  abnormal_flag?: AbnormalFlag;
  sampled_at: string;
  sampled_tz: string;
  source_device: string;
  context_tag?: ContextTag;
  dedup_key?: string | null;
  occurred_at?: string;
  notes?: string;
}

export interface MedicationPlan {
  id: string;
  person_id: string;
  encounter_id?: string | null;
  condition_id?: string | null;
  source_ref_id?: string | null;
  medication_name: string;
  dose_amount: string;
  dose_unit: string;
  route: string;
  frequency_type: 'daily' | 'weekly' | 'prn' | 'custom' | string;
  schedule_json?: string;
  instructions?: string;
  prescriber_name?: string;
  is_prescription: boolean;
  status: MedicationPlanStatus;
  start_date: string;
  end_date?: string | null;
  stopped_at?: string | null;
  stop_reason?: string;
  occurred_at: string;
  recorded_at: string;
  confirmation_status: ConfirmationStatus;
  version: number;
  updated_at: string;
}

export interface CreateMedicationPlanRequest {
  medication_name: string;
  dose_amount: string;
  dose_unit: string;
  route?: string;
  frequency_type: 'daily' | 'weekly' | 'prn' | 'custom';
  instructions?: string;
  prescriber_name?: string;
  is_prescription?: boolean;
  start_date: string;
  end_date?: string | null;
}

export interface UpdateMedicationPlanRequest {
  status?: MedicationPlanStatus;
  dose_amount?: string;
  dose_unit?: string;
  instructions?: string;
  stop_reason?: string;
  stopped_at?: string | null;
  change_reason?: string;
}

export interface DoseEvent {
  id: string;
  person_id: string;
  medication_plan_id: string;
  scheduled_time?: string | null;
  actual_time?: string | null;
  actual_dose?: string;
  actual_dose_unit?: string;
  status: DoseStatus;
  snoozed_until?: string | null;
  notes?: string;
  occurred_at: string;
  recorded_at: string;
  confirmation_status: ConfirmationStatus;
  version: number;
  updated_at: string;
}

export interface CreateDoseEventRequest {
  medication_plan_id: string;
  status: DoseStatus;
  actual_time?: string | null;
  actual_dose?: string;
  actual_dose_unit?: string;
  notes?: string;
  occurred_at?: string | null;
}

export interface FollowUp {
  id: string;
  person_id: string;
  encounter_id?: string | null;
  condition_id?: string | null;
  source_ref_id?: string | null;
  completed_encounter_id?: string | null;
  completed_attachment_id?: string | null;
  title: string;
  description?: string;
  body_region?: string;
  due_date?: string | null;
  date_source: FollowUpDateSource;
  status: FollowUpStatus;
  occurred_at: string;
  recorded_at: string;
  confirmation_status: ConfirmationStatus;
  version: number;
  completed_at?: string | null;
  updated_at: string;
}

export interface CreateFollowUpRequest {
  title: string;
  description?: string;
  body_region?: string;
  due_date?: string | null;
  date_source: FollowUpDateSource;
  encounter_id?: string | null;
  source_ref_id?: string | null;
}

export interface UpdateFollowUpRequest {
  title?: string;
  description?: string;
  due_date?: string | null;
  date_source?: FollowUpDateSource;
  status?: FollowUpStatus;
  confirmation_status?: ConfirmationStatus;
  completed_encounter_id?: string | null;
  completed_attachment_id?: string | null;
}

export interface TimelineItem {
  id: string;
  person_id: string;
  item_type: TimelineItemType;
  title: string;
  summary?: string;
  body_region?: string;
  source_ref_id?: string | null;
  attachment_id?: string | null;
  attachment_filename?: string | null;
  attachment_mime_type?: string | null;
  page_number?: number | null;
  attribution_role?: AttributionRole | null;
  occurred_at: string;
  sampled_at?: string | null;
  sampled_tz?: string | null;
  recorded_at: string;
  confirmation_status: ConfirmationStatus;
  updated_at: string;
}

export interface ListResponse<T> {
  items: T[];
  next_cursor?: string | null;
}

export interface SourceViewerTarget {
  personId: string;
  attachmentId: string;
  title: string;
  filename?: string | null;
  mimeType?: string | null;
  sourceRefId?: string | null;
  attributionRole?: AttributionRole | null;
  pageNumber?: number | null;
  occurredAt?: string | null;
}
