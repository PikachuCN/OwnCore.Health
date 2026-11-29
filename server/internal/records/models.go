package records

import (
	"context"
	"time"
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

// Repository defines the M0 person-scoped persistence contract to be implemented with explicit SQL in M1.
// Every method requires personID explicitly so cross-person queries are structurally impossible.
type Repository interface {
	CreatePerson(ctx context.Context, person Person) error
	GetPerson(ctx context.Context, personID string) (*Person, error)
	CreateEncounter(ctx context.Context, personID string, enc Encounter) error
	ListEncounters(ctx context.Context, personID string, page PageRequest) (PageResult[Encounter], error)
	CreateObservation(ctx context.Context, personID string, obs Observation) error
	ListObservations(ctx context.Context, personID string, metricCode string, page PageRequest) (PageResult[Observation], error)
	CreateDoseEvent(ctx context.Context, personID string, ev DoseEvent) error
	CreateFollowUp(ctx context.Context, personID string, fu FollowUp) error
	ListFollowUps(ctx context.Context, personID string, page PageRequest) (PageResult[FollowUp], error)
	CreateCareGoal(ctx context.Context, personID string, goal CareGoal) error
}
