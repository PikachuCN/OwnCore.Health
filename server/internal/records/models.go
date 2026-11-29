package records

import (
	"context"
	"errors"
	"io"
	"time"
)

var (
	ErrNotFound     = errors.New("record not found")
	ErrInvalidInput = errors.New("invalid input")
)

// ConfirmationStatus tracks the verification lifecycle of structured health records.
type ConfirmationStatus string

const (
	ConfirmationDraft         ConfirmationStatus = "draft"
	ConfirmationPendingReview ConfirmationStatus = "pending_review"
	ConfirmationConfirmed     ConfirmationStatus = "confirmed"
	ConfirmationRejected      ConfirmationStatus = "rejected"
	ConfirmationSuperseded    ConfirmationStatus = "superseded"
)

// DateSource distinguishes where a follow-up target date originated.
type DateSource string

const (
	DateSourceDoctorExplicit  DateSource = "doctor_explicit"
	DateSourceUserSet         DateSource = "user_set"
	DateSourceInferredPending DateSource = "inferred_pending"
)

// DoseStatus captures medication adherence state.
// Unlogged doses remain "unknown" and are NEVER silently treated as missed or auto-taken.
type DoseStatus string

const (
	DoseStatusTaken      DoseStatus = "taken"
	DoseStatusSkipped    DoseStatus = "skipped"
	DoseStatusSnoozed    DoseStatus = "snoozed"
	DoseStatusBackfilled DoseStatus = "backfilled"
	DoseStatusUnknown    DoseStatus = "unknown"
)

// FollowUpStatus separates lifecycle states of scheduled follow-ups.
type FollowUpStatus string

const (
	FollowUpPending   FollowUpStatus = "pending"
	FollowUpDue       FollowUpStatus = "due"
	FollowUpOverdue   FollowUpStatus = "overdue"
	FollowUpCompleted FollowUpStatus = "completed"
	FollowUpCancelled FollowUpStatus = "cancelled"
)

// CareGoalStatus tracks lifestyle/daily care goals (distinct from clinical orders).
type CareGoalStatus string

const (
	CareGoalActive    CareGoalStatus = "active"
	CareGoalCompleted CareGoalStatus = "completed"
	CareGoalPaused    CareGoalStatus = "paused"
	CareGoalArchived  CareGoalStatus = "archived"
)

// ContextTag preserves clinical sampling context (e.g. fasting vs postprandial vs unknown).
type ContextTag string

const (
	ContextFasting      ContextTag = "fasting"
	ContextPostprandial ContextTag = "postprandial"
	ContextPreMeal      ContextTag = "pre_meal"
	ContextBedtime      ContextTag = "bedtime"
	ContextResting      ContextTag = "resting"
	ContextPostExercise ContextTag = "post_exercise"
	ContextRandom       ContextTag = "random"
	ContextUnknown      ContextTag = "unknown"
)

// AttributionRole distinguishes patient self-reports, doctor opinions, lab reports, devices, and model summaries.
type AttributionRole string

const (
	AttributionPatientSelfReport AttributionRole = "patient_self_report"
	AttributionClinicianOpinion  AttributionRole = "clinician_opinion"
	AttributionLabReport         AttributionRole = "lab_report"
	AttributionDeviceReading     AttributionRole = "device_reading"
	AttributionModelSummary      AttributionRole = "model_summary"
)

// Person represents an individual health archive subject.
type Person struct {
	ID                 string     `json:"id"`
	DisplayName        string     `json:"display_name"`
	RelationLabel      string     `json:"relation_label"`
	BirthDate          *string    `json:"birth_date,omitempty"`
	BiologicalSex      string     `json:"biological_sex"`
	IsMinor            bool       `json:"is_minor"`
	CreatedByAccountID string     `json:"created_by_account_id"`
	ArchivedAt         *time.Time `json:"archived_at,omitempty"`
	CreatedAt          time.Time  `json:"created_at"`
	UpdatedAt          time.Time  `json:"updated_at"`
}

// PersonWithGrant pairs a Person archive with the caller's active Grant metadata and latest update timestamp.
type PersonWithGrant struct {
	Person
	MyRole        string     `json:"my_role"`
	MyScopes      []string   `json:"my_scopes"`
	DataUpdatedAt *time.Time `json:"data_updated_at"`
}

// GrantItem describes an explicit authorization binding returned by grants endpoints.
type GrantItem struct {
	ID                 string     `json:"id"`
	PersonID           string     `json:"person_id"`
	GranteeAccountID   string     `json:"grantee_account_id"`
	GranteeUsername    string     `json:"grantee_username,omitempty"`
	GranteeDisplayName string     `json:"grantee_display_name,omitempty"`
	GrantedByAccountID string     `json:"granted_by_account_id"`
	Role               string     `json:"role"`
	Scopes             []string   `json:"scopes"`
	ValidFrom          *time.Time `json:"valid_from,omitempty"`
	ExpiresAt          *time.Time `json:"expires_at,omitempty"`
	RevokedAt          *time.Time `json:"revoked_at,omitempty"`
	Notes              string     `json:"notes,omitempty"`
	CreatedAt          time.Time  `json:"created_at"`
	UpdatedAt          time.Time  `json:"updated_at"`
}

// SourceRef links structured facts back to original PDF pages, image regions, or audio segments.
type SourceRef struct {
	ID               string          `json:"id"`
	PersonID         string          `json:"person_id"`
	AttachmentID     *string         `json:"attachment_id,omitempty"`
	ImportJobID      *string         `json:"import_job_id,omitempty"`
	TargetEntityType string          `json:"target_entity_type,omitempty"`
	TargetEntityID   string          `json:"target_entity_id,omitempty"`
	AttributionRole  AttributionRole `json:"attribution_role"`
	PageNumber       *int            `json:"page_number,omitempty"`
	BBoxJSON         *string         `json:"bbox_json,omitempty"`
	AudioStartMS     *int64          `json:"audio_start_ms,omitempty"`
	AudioEndMS       *int64          `json:"audio_end_ms,omitempty"`
	ExcerptLabel     string          `json:"excerpt_label,omitempty"`
	CreatedAt        time.Time       `json:"created_at"`
}

// Encounter groups documents, notes, and observations from one clinical visit or capture session.
type Encounter struct {
	ID                 string             `json:"id"`
	PersonID           string             `json:"person_id"`
	SourceRefID        *string            `json:"source_ref_id,omitempty"`
	EncounterType      string             `json:"encounter_type"`
	Title              string             `json:"title"`
	FacilityName       string             `json:"facility_name,omitempty"`
	DepartmentName     string             `json:"department_name,omitempty"`
	ClinicianName      string             `json:"clinician_name,omitempty"`
	ChiefComplaint     string             `json:"chief_complaint,omitempty"`
	Summary            string             `json:"summary,omitempty"`
	BodyRegion         string             `json:"body_region,omitempty"`
	OccurredAt         time.Time          `json:"occurred_at"`
	SampledAt          *time.Time         `json:"sampled_at,omitempty"`
	RecordedAt         time.Time          `json:"recorded_at"`
	SourceOrigin       string             `json:"source_origin"`
	ConfirmationStatus ConfirmationStatus `json:"confirmation_status"`
	Version            int                `json:"version"`
	CreatedByAccountID string             `json:"created_by_account_id"`
	ConfirmedByAccount *string            `json:"confirmed_by_account_id,omitempty"`
	ConfirmedAt        *time.Time         `json:"confirmed_at,omitempty"`
	CreatedAt          time.Time          `json:"created_at"`
	UpdatedAt          time.Time          `json:"updated_at"`
}

// Observation preserves raw clinical measurements alongside unit, sampling time/tz, source device, and dedup key.
type Observation struct {
	ID                 string             `json:"id"`
	PersonID           string             `json:"person_id"`
	EncounterID        *string            `json:"encounter_id,omitempty"`
	SourceRefID        *string            `json:"source_ref_id,omitempty"`
	Category           string             `json:"category"`
	MetricCode         string             `json:"metric_code"`
	MetricName         string             `json:"metric_name"`
	BodyRegion         string             `json:"body_region"`
	ValueRaw           string             `json:"value_raw"`
	ValueNum           *float64           `json:"value_num,omitempty"`
	UnitRaw            string             `json:"unit_raw"`
	RefRangeRaw        string             `json:"ref_range_raw"`
	AbnormalFlag       string             `json:"abnormal_flag"`
	SampledAt          time.Time          `json:"sampled_at"`
	SampledTZ          string             `json:"sampled_tz"`
	SourceDevice       string             `json:"source_device"`
	ContextTag         ContextTag         `json:"context_tag"`
	DedupKey           *string            `json:"dedup_key,omitempty"`
	OccurredAt         time.Time          `json:"occurred_at"`
	RecordedAt         time.Time          `json:"recorded_at"`
	ConfirmationStatus ConfirmationStatus `json:"confirmation_status"`
	Notes              string             `json:"notes,omitempty"`
	Version            int                `json:"version"`
	CreatedByAccountID string             `json:"created_by_account_id"`
	CreatedAt          time.Time          `json:"created_at"`
	UpdatedAt          time.Time          `json:"updated_at"`
}

// Condition represents a tracked diagnosis, report finding, or self-reported health topic.
type Condition struct {
	ID                 string             `json:"id"`
	PersonID           string             `json:"person_id"`
	EncounterID        *string            `json:"encounter_id,omitempty"`
	SourceRefID        *string            `json:"source_ref_id,omitempty"`
	Name               string             `json:"name"`
	BodyRegion         string             `json:"body_region"`
	ClinicalStatus     string             `json:"clinical_status"`
	AssertionSource    string             `json:"assertion_source"`
	Severity           string             `json:"severity,omitempty"`
	Summary            string             `json:"summary,omitempty"`
	OccurredAt         time.Time          `json:"occurred_at"`
	RecordedAt         time.Time          `json:"recorded_at"`
	ConfirmationStatus ConfirmationStatus `json:"confirmation_status"`
	Version            int                `json:"version"`
	CreatedByAccountID string             `json:"created_by_account_id"`
	CreatedAt          time.Time          `json:"created_at"`
	UpdatedAt          time.Time          `json:"updated_at"`
}

// MedicationPlan stores a prescribed or tracked regimen; stopping preserves historical plans and dose events.
type MedicationPlan struct {
	ID                 string             `json:"id"`
	PersonID           string             `json:"person_id"`
	EncounterID        *string            `json:"encounter_id,omitempty"`
	ConditionID        *string            `json:"condition_id,omitempty"`
	SourceRefID        *string            `json:"source_ref_id,omitempty"`
	MedicationName     string             `json:"medication_name"`
	DoseAmount         string             `json:"dose_amount"`
	DoseUnit           string             `json:"dose_unit"`
	Route              string             `json:"route"`
	FrequencyType      string             `json:"frequency_type"`
	ScheduleJSON       string             `json:"schedule_json"`
	Schedule           map[string]any     `json:"schedule,omitempty"`
	Instructions       string             `json:"instructions,omitempty"`
	PrescriberName     string             `json:"prescriber_name,omitempty"`
	IsPrescription     bool               `json:"is_prescription"`
	Status             string             `json:"status"`
	StartDate          string             `json:"start_date"`
	EndDate            *string            `json:"end_date,omitempty"`
	StoppedAt          *time.Time         `json:"stopped_at,omitempty"`
	StopReason         string             `json:"stop_reason,omitempty"`
	OccurredAt         time.Time          `json:"occurred_at"`
	RecordedAt         time.Time          `json:"recorded_at"`
	ConfirmationStatus ConfirmationStatus `json:"confirmation_status"`
	Version            int                `json:"version"`
	CreatedByAccountID string             `json:"created_by_account_id"`
	CreatedAt          time.Time          `json:"created_at"`
	UpdatedAt          time.Time          `json:"updated_at"`
}

// DoseEvent records actual medication execution separately from scheduled plans.
type DoseEvent struct {
	ID                  string             `json:"id"`
	PersonID            string             `json:"person_id"`
	MedicationPlanID    string             `json:"medication_plan_id"`
	ScheduledTime       *time.Time         `json:"scheduled_time,omitempty"`
	ActualTime          *time.Time         `json:"actual_time,omitempty"`
	ActualDose          string             `json:"actual_dose,omitempty"`
	ActualDoseUnit      string             `json:"actual_dose_unit,omitempty"`
	Status              DoseStatus         `json:"status"`
	SnoozedUntil        *time.Time         `json:"snoozed_until,omitempty"`
	Notes               string             `json:"notes,omitempty"`
	OccurredAt          time.Time          `json:"occurred_at"`
	RecordedAt          time.Time          `json:"recorded_at"`
	ConfirmationStatus  ConfirmationStatus `json:"confirmation_status"`
	Version             int                `json:"version"`
	RecordedByAccountID string             `json:"recorded_by_account_id"`
	CreatedAt           time.Time          `json:"created_at"`
	UpdatedAt           time.Time          `json:"updated_at"`
}

// FollowUp tracks scheduled clinical re-checks and their date provenance.
type FollowUp struct {
	ID                    string             `json:"id"`
	PersonID              string             `json:"person_id"`
	EncounterID           *string            `json:"encounter_id,omitempty"`
	ConditionID           *string            `json:"condition_id,omitempty"`
	SourceRefID           *string            `json:"source_ref_id,omitempty"`
	CompletedEncounterID  *string            `json:"completed_encounter_id,omitempty"`
	CompletedAttachmentID *string            `json:"completed_attachment_id,omitempty"`
	Title                 string             `json:"title"`
	Description           string             `json:"description,omitempty"`
	BodyRegion            string             `json:"body_region,omitempty"`
	DueDate               *string            `json:"due_date,omitempty"`
	DateSource            DateSource         `json:"date_source"`
	Status                FollowUpStatus     `json:"status"`
	OccurredAt            time.Time          `json:"occurred_at"`
	RecordedAt            time.Time          `json:"recorded_at"`
	ConfirmationStatus    ConfirmationStatus `json:"confirmation_status"`
	Version               int                `json:"version"`
	CreatedByAccountID    string             `json:"created_by_account_id"`
	CompletedAt           *time.Time         `json:"completed_at,omitempty"`
	CreatedAt             time.Time          `json:"created_at"`
	UpdatedAt             time.Time          `json:"updated_at"`
}

// CareGoal tracks active daily care goals and family agreements without conflating them with medical orders.
type CareGoal struct {
	ID                 string             `json:"id"`
	PersonID           string             `json:"person_id"`
	ConditionID        *string            `json:"condition_id,omitempty"`
	SourceRefID        *string            `json:"source_ref_id,omitempty"`
	Category           string             `json:"category"`
	Title              string             `json:"title"`
	AgreedAction       string             `json:"agreed_action,omitempty"`
	ResponsibleLabel   string             `json:"responsible_label,omitempty"`
	NextReviewAt       *time.Time         `json:"next_review_at,omitempty"`
	ProgressNote       string             `json:"progress_note,omitempty"`
	IsMedicalOrder     bool               `json:"is_medical_order"`
	Status             CareGoalStatus     `json:"status"`
	OccurredAt         time.Time          `json:"occurred_at"`
	RecordedAt         time.Time          `json:"recorded_at"`
	ConfirmationStatus ConfirmationStatus `json:"confirmation_status"`
	Version            int                `json:"version"`
	CreatedByAccountID string             `json:"created_by_account_id"`
	CreatedAt          time.Time          `json:"created_at"`
	UpdatedAt          time.Time          `json:"updated_at"`
}

// Revision represents an archived historical snapshot of a modified structured record.
type Revision struct {
	ID                 string    `json:"id"`
	PersonID           string    `json:"person_id"`
	EntityType         string    `json:"entity_type"`
	EntityID           string    `json:"entity_id"`
	Version            int       `json:"version"`
	ChangeReason       string    `json:"change_reason"`
	SnapshotJSON       string    `json:"snapshot_json"`
	ChangedByAccountID string    `json:"changed_by_account_id"`
	CreatedAt          time.Time `json:"created_at"`
}

// OverviewCounts aggregates dashboard KPI counters for a single Person.
type OverviewCounts struct {
	Encounters        int `json:"encounters"`
	PendingImports    int `json:"pending_imports"`
	DueFollowUps      int `json:"due_follow_ups"`
	OverdueFollowUps  int `json:"overdue_follow_ups"`
	ActiveMedications int `json:"active_medications"`
	Observations      int `json:"observations"`
}

// BodyRegionCard summarizes a body region with strict 4-state status (never green for no_data).
type BodyRegionCard struct {
	RegionCode       string     `json:"region_code"`
	RegionLabel      string     `json:"region_label"`
	Status           string     `json:"status"` // report_abnormal | follow_up_needed | has_records | no_data
	LatestEvidence   string     `json:"latest_evidence"`
	NextStep         string     `json:"next_step"`
	RecordCount      int        `json:"record_count"`
	LatestOccurredAt *time.Time `json:"latest_occurred_at,omitempty"`
}

// MetricPoint is a single time-series point inside a unit- and device-isolated MetricSeries.
type MetricPoint struct {
	ObservationID string     `json:"observation_id"`
	ValueRaw      string     `json:"value_raw"`
	ValueNum      *float64   `json:"value_num"`
	UnitRaw       string     `json:"unit_raw"`
	AbnormalFlag  string     `json:"abnormal_flag"`
	SampledAt     time.Time  `json:"sampled_at"`
	SampledTZ     string     `json:"sampled_tz"`
	ContextTag    ContextTag `json:"context_tag"`
	SourceRefID   *string    `json:"source_ref_id,omitempty"`
}

// MetricSeries groups observations strictly by (metric_code, unit_raw, source_device) in chronological order.
type MetricSeries struct {
	SeriesKey         string        `json:"series_key"`
	MetricCode        string        `json:"metric_code"`
	MetricName        string        `json:"metric_name"`
	BodyRegion        string        `json:"body_region"`
	UnitRaw           string        `json:"unit_raw"`
	SourceDevice      string        `json:"source_device"`
	SourceDeviceLabel string        `json:"source_device_label"`
	RefRangeRaw       string        `json:"ref_range_raw"`
	Points            []MetricPoint `json:"points"`
}

// MedicationMarker annotates medication plan starts/stops and dose check-ins along the trend time axis.
type MedicationMarker struct {
	ID               string    `json:"id"`
	MedicationPlanID string    `json:"medication_plan_id"`
	MedicationName   string    `json:"medication_name"`
	DoseLabel        string    `json:"dose_label"`
	EventType        string    `json:"event_type"` // plan_started | plan_stopped | dose_taken | dose_backfilled | dose_skipped | dose_unknown
	OccurredAt       time.Time `json:"occurred_at"`
	BodyRegion       string    `json:"body_region"`
	Notes            string    `json:"notes"`
}

// PersonOverview powers Desktop & Mobile H5 Overview, Body Basics, and Medication-Impact Curves.
type PersonOverview struct {
	Person            PersonWithGrant    `json:"person"`
	DataUpdatedAt     *time.Time         `json:"data_updated_at"`
	Counts            OverviewCounts     `json:"counts"`
	BodyRegions       []BodyRegionCard   `json:"body_regions"`
	MetricSeries      []MetricSeries     `json:"metric_series"`
	MedicationMarkers []MedicationMarker `json:"medication_markers"`
	ActiveMedications []MedicationPlan   `json:"active_medications"`
	UpcomingFollowUps []FollowUp         `json:"upcoming_follow_ups"`
}

// TimelineItem represents one entry in a person's unified chronological health timeline.
type TimelineItem struct {
	ID                 string             `json:"id"`
	PersonID           string             `json:"person_id"`
	ItemType           string             `json:"item_type"`
	Title              string             `json:"title"`
	Summary            string             `json:"summary"`
	BodyRegion         string             `json:"body_region"`
	SourceRefID        *string            `json:"source_ref_id,omitempty"`
	AttachmentID       *string            `json:"attachment_id,omitempty"`
	AttachmentFilename *string            `json:"attachment_filename,omitempty"`
	AttachmentMimeType *string            `json:"attachment_mime_type,omitempty"`
	PageNumber         *int               `json:"page_number,omitempty"`
	AttributionRole    *AttributionRole   `json:"attribution_role,omitempty"`
	OccurredAt         time.Time          `json:"occurred_at"`
	SampledAt          *time.Time         `json:"sampled_at,omitempty"`
	SampledTZ          *string            `json:"sampled_tz,omitempty"`
	RecordedAt         time.Time          `json:"recorded_at"`
	ConfirmationStatus ConfirmationStatus `json:"confirmation_status"`
	UpdatedAt          time.Time          `json:"updated_at"`
	createdAt          time.Time
}

// TimelinePage wraps paginated timeline responses.
type TimelinePage struct {
	PersonID   string         `json:"person_id"`
	DataAsOf   *time.Time     `json:"data_as_of"`
	Items      []TimelineItem `json:"items"`
	NextCursor string         `json:"next_cursor,omitempty"`
}

// PageRequest defines cursor/limit pagination parameters for read endpoints.
type PageRequest struct {
	Cursor string
	Limit  int
}

// PageResult wraps paginated entity collections.
type PageResult[T any] struct {
	Items      []T    `json:"items"`
	NextCursor string `json:"next_cursor,omitempty"`
}

// AttachmentOpener reads decrypted private attachment bytes for per-person ZIP exports.
type AttachmentOpener interface {
	OpenPrivateWithScheme(ctx context.Context, personID string, relPath string, scheme string) (io.ReadCloser, error)
}
