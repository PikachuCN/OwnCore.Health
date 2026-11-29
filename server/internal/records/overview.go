package records

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"
)

type regionDefinition struct {
	code  string
	label string
}

var baselineBodyRegions = []regionDefinition{
	{code: "metabolic", label: "代谢专区"},
	{code: "thyroid", label: "甲状腺"},
	{code: "cardiovascular", label: "心血管"},
	{code: "respiratory", label: "呼吸系统"},
	{code: "digestive", label: "消化系统"},
	{code: "musculoskeletal", label: "骨骼肌肉"},
}

// SourceDeviceLabel returns a clean human-readable Chinese label for a source_device code.
func SourceDeviceLabel(code string) string {
	switch strings.TrimSpace(code) {
	case "fingerstick_meter":
		return "指尖血糖仪"
	case "cgm_sensor":
		return "动态血糖 CGM"
	case "hospital_lab":
		return "医院检验科"
	case "home_uric_meter":
		return "家用尿酸仪"
	case "manual":
		return "手动记录"
	default:
		if strings.TrimSpace(code) == "" {
			return "手动记录"
		}
		return code
	}
}

// GetOverview computes the full PersonOverview: KPIs, 4-state Body Basics cards,
// unit/device-separated MetricSeries, chronological MedicationMarkers, active medications, and upcoming follow-ups.
func (s *Store) GetOverview(ctx context.Context, personID string, personWithGrant PersonWithGrant) (*PersonOverview, error) {
	dataUpdatedAt, err := s.ComputeDataUpdatedAt(ctx, personID)
	if err != nil {
		return nil, err
	}
	personWithGrant.DataUpdatedAt = dataUpdatedAt

	counts, err := s.computeOverviewCounts(ctx, personID)
	if err != nil {
		return nil, err
	}

	encountersPage, err := s.ListEncounters(ctx, personID, EncounterFilter{}, PageRequest{Limit: 100})
	if err != nil {
		return nil, err
	}
	followUpsPage, err := s.ListFollowUps(ctx, personID, "", "", PageRequest{Limit: 100})
	if err != nil {
		return nil, err
	}
	obsPage, err := s.ListObservations(ctx, personID, ObservationFilter{}, PageRequest{Limit: 100})
	if err != nil {
		return nil, err
	}
	plansPage, err := s.ListMedicationPlans(ctx, personID, "", PageRequest{Limit: 100})
	if err != nil {
		return nil, err
	}
	dosesPage, err := s.ListDoseEvents(ctx, personID, "", "", "", PageRequest{Limit: 100})
	if err != nil {
		return nil, err
	}

	// Build active medications & upcoming follow-ups lists.
	activeMeds := make([]MedicationPlan, 0)
	planByID := make(map[string]MedicationPlan, len(plansPage.Items))
	for _, p := range plansPage.Items {
		planByID[p.ID] = p
		if p.Status == "active" {
			activeMeds = append(activeMeds, p)
		}
	}

	upcomingFUs := make([]FollowUp, 0)
	for _, fu := range followUpsPage.Items {
		if fu.Status == FollowUpPending || fu.Status == FollowUpDue || fu.Status == FollowUpOverdue {
			upcomingFUs = append(upcomingFUs, fu)
		}
	}

	// Map encounter_id -> body_region for medication markers.
	encRegion := make(map[string]string, len(encountersPage.Items))
	for _, e := range encountersPage.Items {
		if strings.TrimSpace(e.BodyRegion) != "" {
			encRegion[e.ID] = strings.TrimSpace(e.BodyRegion)
		}
	}

	// 1. Compute 4-state Body Basics cards across baseline regions (strict precedence: report_abnormal > follow_up_needed > has_records > no_data).
	bodyRegions := computeBodyRegions(encountersPage.Items, obsPage.Items, followUpsPage.Items)

	// 2. Group observations strictly by (metric_code, unit_raw, source_device) sorted chronologically ascending.
	metricSeries := buildMetricSeries(obsPage.Items)

	// 3. Build MedicationMarkers combining plan starts/stops and dose events chronologically.
	medMarkers := buildMedicationMarkers(plansPage.Items, dosesPage.Items, planByID, encRegion)

	return &PersonOverview{
		Person:            personWithGrant,
		DataUpdatedAt:     dataUpdatedAt,
		Counts:            counts,
		BodyRegions:       bodyRegions,
		MetricSeries:      metricSeries,
		MedicationMarkers: medMarkers,
		ActiveMedications: activeMeds,
		UpcomingFollowUps: upcomingFUs,
	}, nil
}

func (s *Store) computeOverviewCounts(ctx context.Context, personID string) (OverviewCounts, error) {
	var c OverviewCounts
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM encounters WHERE person_id = ?", personID).Scan(&c.Encounters); err != nil {
		return c, err
	}
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM import_jobs WHERE person_id = ? AND status IN ('queued','processing','needs_review','partially_confirmed')", personID).Scan(&c.PendingImports); err != nil {
		return c, err
	}
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM follow_ups WHERE person_id = ? AND status = 'due'", personID).Scan(&c.DueFollowUps); err != nil {
		return c, err
	}
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM follow_ups WHERE person_id = ? AND status = 'overdue'", personID).Scan(&c.OverdueFollowUps); err != nil {
		return c, err
	}
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM medication_plans WHERE person_id = ? AND status = 'active'", personID).Scan(&c.ActiveMedications); err != nil {
		return c, err
	}
	if err := s.db.QueryRowContext(ctx, "SELECT COUNT(*) FROM observations WHERE person_id = ?", personID).Scan(&c.Observations); err != nil {
		return c, err
	}
	return c, nil
}

func computeBodyRegions(encounters []Encounter, observations []Observation, followUps []FollowUp) []BodyRegionCard {
	type regionAcc struct {
		def           regionDefinition
		hasAbnormal   bool
		hasFollowUp   bool
		recordCount   int
		latestTime    *time.Time
		latestEv      string
		nextStep      string
		abnormalEv    string
		abnormalTime  *time.Time
		nextFollowUp  string
		nextFUDueDate string
	}

	accMap := make(map[string]*regionAcc, len(baselineBodyRegions))
	order := make([]string, 0, len(baselineBodyRegions))
	for _, d := range baselineBodyRegions {
		accMap[d.code] = &regionAcc{def: d}
		order = append(order, d.code)
	}

	updateLatest := func(acc *regionAcc, ts time.Time, evidence string) {
		if acc.latestTime == nil || ts.After(*acc.latestTime) {
			t := ts
			acc.latestTime = &t
			acc.latestEv = evidence
		}
	}

	for _, e := range encounters {
		code := strings.TrimSpace(e.BodyRegion)
		acc, ok := accMap[code]
		if !ok {
			continue
		}
		acc.recordCount++
		updateLatest(acc, e.OccurredAt, e.Title)
	}

	for _, o := range observations {
		code := strings.TrimSpace(o.BodyRegion)
		acc, ok := accMap[code]
		if !ok {
			continue
		}
		acc.recordCount++
		ev := fmt.Sprintf("%s %s %s", o.MetricName, o.ValueRaw, o.UnitRaw)
		updateLatest(acc, o.SampledAt, strings.TrimSpace(ev))
		if isAbnormalFlag(o.AbnormalFlag) {
			acc.hasAbnormal = true
			if acc.abnormalTime == nil || o.SampledAt.After(*acc.abnormalTime) {
				t := o.SampledAt
				acc.abnormalTime = &t
				acc.abnormalEv = fmt.Sprintf("报告标注异常：%s %s %s", o.MetricName, o.ValueRaw, o.UnitRaw)
			}
		}
	}

	for _, fu := range followUps {
		code := strings.TrimSpace(fu.BodyRegion)
		acc, ok := accMap[code]
		if !ok {
			continue
		}
		acc.recordCount++
		updateLatest(acc, fu.OccurredAt, fu.Title)
		if fu.Status == FollowUpPending || fu.Status == FollowUpDue || fu.Status == FollowUpOverdue {
			acc.hasFollowUp = true
			dueLabel := ""
			if fu.DueDate != nil && *fu.DueDate != "" {
				dueLabel = *fu.DueDate + " "
			}
			if acc.nextFollowUp == "" || (fu.DueDate != nil && *fu.DueDate != "" && (acc.nextFUDueDate == "" || *fu.DueDate < acc.nextFUDueDate)) {
				acc.nextFollowUp = strings.TrimSpace(dueLabel + fu.Title)
				if fu.DueDate != nil {
					acc.nextFUDueDate = *fu.DueDate
				}
			}
		}
	}

	cards := make([]BodyRegionCard, 0, len(order))
	for _, code := range order {
		acc := accMap[code]
		status := "no_data"
		latestEvidence := "暂无资料"
		nextStep := "可按需补充相关检查原件或记录"

		if acc.recordCount > 0 {
			status = "has_records"
			latestEvidence = acc.latestEv
			nextStep = "已留存关联记录，可随时回看原件"
		}
		if acc.hasFollowUp {
			status = "follow_up_needed"
			nextStep = "待复查：" + acc.nextFollowUp
		}
		if acc.hasAbnormal {
			status = "report_abnormal"
			if acc.abnormalEv != "" {
				latestEvidence = acc.abnormalEv
			}
			if acc.hasFollowUp {
				nextStep = "待复查：" + acc.nextFollowUp
			} else {
				nextStep = "结合用药曲线持续观察，复诊时携带原件咨询医生"
			}
		}

		cards = append(cards, BodyRegionCard{
			RegionCode:       acc.def.code,
			RegionLabel:      acc.def.label,
			Status:           status,
			LatestEvidence:   latestEvidence,
			NextStep:         nextStep,
			RecordCount:      acc.recordCount,
			LatestOccurredAt: acc.latestTime,
		})
	}
	return cards
}

func isAbnormalFlag(flag string) bool {
	switch strings.ToLower(strings.TrimSpace(flag)) {
	case "high", "low", "critical", "abnormal":
		return true
	default:
		return false
	}
}

func buildMetricSeries(observations []Observation) []MetricSeries {
	byKey := make(map[string]*MetricSeries)
	keys := make([]string, 0)

	// Sort all observations ascending first so points within every series are strictly chronological.
	sortedObs := make([]Observation, len(observations))
	copy(sortedObs, observations)
	sort.Slice(sortedObs, func(i, j int) bool {
		if !sortedObs[i].SampledAt.Equal(sortedObs[j].SampledAt) {
			return sortedObs[i].SampledAt.Before(sortedObs[j].SampledAt)
		}
		return sortedObs[i].CreatedAt.Before(sortedObs[j].CreatedAt)
	})

	for _, o := range sortedObs {
		seriesKey := o.MetricCode + "|" + o.UnitRaw + "|" + o.SourceDevice
		ser, ok := byKey[seriesKey]
		if !ok {
			ser = &MetricSeries{
				SeriesKey:         seriesKey,
				MetricCode:        o.MetricCode,
				MetricName:        o.MetricName,
				BodyRegion:        o.BodyRegion,
				UnitRaw:           o.UnitRaw,
				SourceDevice:      o.SourceDevice,
				SourceDeviceLabel: SourceDeviceLabel(o.SourceDevice),
				RefRangeRaw:       o.RefRangeRaw,
				Points:            make([]MetricPoint, 0),
			}
			byKey[seriesKey] = ser
			keys = append(keys, seriesKey)
		}
		if ser.RefRangeRaw == "" && o.RefRangeRaw != "" {
			ser.RefRangeRaw = o.RefRangeRaw
		}
		ser.Points = append(ser.Points, MetricPoint{
			ObservationID: o.ID,
			ValueRaw:      o.ValueRaw,
			ValueNum:      o.ValueNum,
			UnitRaw:       o.UnitRaw,
			AbnormalFlag:  o.AbnormalFlag,
			SampledAt:     o.SampledAt,
			SampledTZ:     o.SampledTZ,
			ContextTag:    o.ContextTag,
			SourceRefID:   o.SourceRefID,
		})
	}

	// Deterministic ordering: series with more points first, then series_key ascending.
	sort.Slice(keys, func(i, j int) bool {
		li, lj := len(byKey[keys[i]].Points), len(byKey[keys[j]].Points)
		if li != lj {
			return li > lj
		}
		return keys[i] < keys[j]
	})

	out := make([]MetricSeries, 0, len(keys))
	for _, k := range keys {
		out = append(out, *byKey[k])
	}
	return out
}

func resolveMedicationPlanBodyRegion(p MedicationPlan, encRegion map[string]string) string {
	if p.EncounterID != nil {
		if r, ok := encRegion[*p.EncounterID]; ok && r != "" {
			return r
		}
	}
	if p.Schedule != nil {
		if r, ok := p.Schedule["body_region"].(string); ok && strings.TrimSpace(r) != "" {
			return strings.TrimSpace(r)
		}
	}
	if strings.TrimSpace(p.ScheduleJSON) != "" {
		var m map[string]any
		if json.Unmarshal([]byte(p.ScheduleJSON), &m) == nil {
			if r, ok := m["body_region"].(string); ok && strings.TrimSpace(r) != "" {
				return strings.TrimSpace(r)
			}
		}
	}
	return "metabolic"
}

func buildMedicationMarkers(plans []MedicationPlan, doses []DoseEvent, planByID map[string]MedicationPlan, encRegion map[string]string) []MedicationMarker {
	markers := make([]MedicationMarker, 0, len(plans)*2+len(doses))

	for _, p := range plans {
		doseLabel := strings.TrimSpace(p.DoseAmount + p.DoseUnit)
		region := resolveMedicationPlanBodyRegion(p, encRegion)

		startAt := p.OccurredAt
		if t, err := parseTime(p.StartDate); err == nil {
			startAt = t
		}
		markers = append(markers, MedicationMarker{
			ID:               "mk_start_" + p.ID,
			MedicationPlanID: p.ID,
			MedicationName:   p.MedicationName,
			DoseLabel:        doseLabel,
			EventType:        "plan_started",
			OccurredAt:       startAt,
			BodyRegion:       region,
			Notes:            p.Instructions,
		})

		if p.StoppedAt != nil {
			markers = append(markers, MedicationMarker{
				ID:               "mk_stop_" + p.ID,
				MedicationPlanID: p.ID,
				MedicationName:   p.MedicationName,
				DoseLabel:        doseLabel,
				EventType:        "plan_stopped",
				OccurredAt:       *p.StoppedAt,
				BodyRegion:       region,
				Notes:            p.StopReason,
			})
		}
	}

	for _, d := range doses {
		p, ok := planByID[d.MedicationPlanID]
		if !ok {
			continue
		}
		eventType := "dose_unknown"
		switch d.Status {
		case DoseStatusTaken:
			eventType = "dose_taken"
		case DoseStatusBackfilled:
			eventType = "dose_backfilled"
		case DoseStatusSkipped:
			eventType = "dose_skipped"
		case DoseStatusSnoozed, DoseStatusUnknown:
			eventType = "dose_unknown"
		}
		doseLabel := strings.TrimSpace(d.ActualDose + d.ActualDoseUnit)
		if doseLabel == "" {
			doseLabel = strings.TrimSpace(p.DoseAmount + p.DoseUnit)
		}
		occ := d.OccurredAt
		if d.ActualTime != nil {
			occ = *d.ActualTime
		}
		markers = append(markers, MedicationMarker{
			ID:               d.ID,
			MedicationPlanID: d.MedicationPlanID,
			MedicationName:   p.MedicationName,
			DoseLabel:        doseLabel,
			EventType:        eventType,
			OccurredAt:       occ,
			BodyRegion:       resolveMedicationPlanBodyRegion(p, encRegion),
			Notes:            d.Notes,
		})
	}

	sort.Slice(markers, func(i, j int) bool {
		if !markers[i].OccurredAt.Equal(markers[j].OccurredAt) {
			return markers[i].OccurredAt.Before(markers[j].OccurredAt)
		}
		return markers[i].ID < markers[j].ID
	})
	return markers
}

// TimelineFilter filters unified timeline items strictly for one Person.
type TimelineFilter struct {
	From       string
	To         string
	Year       int
	BodyRegion string
	ItemTypes  map[string]bool
}

// GetTimeline builds a unified reverse-chronological timeline across encounters, follow_ups,
// observations, medication_plans, and dose_events with joined source_refs & attachments metadata.
func (s *Store) GetTimeline(ctx context.Context, personID string, filter TimelineFilter, page PageRequest) (*TimelinePage, error) {
	dataAsOf, err := s.ComputeDataUpdatedAt(ctx, personID)
	if err != nil {
		return nil, err
	}

	// Preload source_refs joined with non-deleted attachments strictly for personID.
	type srMeta struct {
		srID               string
		attachmentID       *string
		attachmentFilename *string
		attachmentMimeType *string
		pageNumber         *int
		attributionRole    AttributionRole
		targetType         string
		targetID           string
	}
	srByID := make(map[string]srMeta)
	srByTarget := make(map[string]srMeta)

	srRows, err := s.db.QueryContext(ctx, `
		SELECT sr.id, sr.attachment_id, sr.target_entity_type, sr.target_entity_id,
		       sr.attribution_role, sr.page_number, a.original_filename, a.mime_type
		FROM source_refs sr
		LEFT JOIN attachments a ON a.id = sr.attachment_id AND a.person_id = sr.person_id AND a.deleted_at IS NULL
		WHERE sr.person_id = ?
		ORDER BY sr.created_at DESC
	`, personID)
	if err != nil {
		return nil, fmt.Errorf("load timeline source_refs: %w", err)
	}
	for srRows.Next() {
		var (
			id, tType, tID, attrRole string
			attID, fname, mime       sql.NullString
			pageNum                  sql.NullInt64
		)
		if err := srRows.Scan(&id, &attID, &tType, &tID, &attrRole, &pageNum, &fname, &mime); err != nil {
			_ = srRows.Close()
			return nil, err
		}
		m := srMeta{
			srID:               id,
			attachmentID:       nullStrToPtr(attID),
			attachmentFilename: nullStrToPtr(fname),
			attachmentMimeType: nullStrToPtr(mime),
			attributionRole:    AttributionRole(attrRole),
			targetType:         tType,
			targetID:           tID,
		}
		if pageNum.Valid {
			p := int(pageNum.Int64)
			m.pageNumber = &p
		}
		srByID[id] = m
		if tType != "" && tID != "" {
			k := tType + ":" + tID
			if _, exists := srByTarget[k]; !exists {
				srByTarget[k] = m
			}
		}
	}
	_ = srRows.Close()

	attachMeta := func(item *TimelineItem, srID *string, targetKey string) {
		var m srMeta
		var ok bool
		if srID != nil && *srID != "" {
			m, ok = srByID[*srID]
		}
		if !ok {
			m, ok = srByTarget[targetKey]
		}
		if ok {
			idCopy := m.srID
			item.SourceRefID = &idCopy
			item.AttachmentID = m.attachmentID
			item.AttachmentFilename = m.attachmentFilename
			item.AttachmentMimeType = m.attachmentMimeType
			item.PageNumber = m.pageNumber
			roleCopy := m.attributionRole
			item.AttributionRole = &roleCopy
		}
	}

	wantType := func(t string) bool {
		if len(filter.ItemTypes) == 0 {
			return true
		}
		return filter.ItemTypes[t]
	}

	all := make([]TimelineItem, 0)
	encRegion := make(map[string]string)

	if wantType("encounter") || wantType("medication_plan") || wantType("dose_event") {
		encs, err := s.ListEncounters(ctx, personID, EncounterFilter{}, PageRequest{Limit: 100})
		if err != nil {
			return nil, err
		}
		for _, e := range encs.Items {
			if strings.TrimSpace(e.BodyRegion) != "" {
				encRegion[e.ID] = strings.TrimSpace(e.BodyRegion)
			}
			if !wantType("encounter") {
				continue
			}
			summary := firstNonEmpty(e.Summary, e.ChiefComplaint)
			if e.FacilityName != "" {
				if summary != "" {
					summary = e.FacilityName + " · " + summary
				} else {
					summary = e.FacilityName
				}
			}
			it := TimelineItem{
				ID:                 e.ID,
				PersonID:           personID,
				ItemType:           "encounter",
				Title:              e.Title,
				Summary:            summary,
				BodyRegion:         e.BodyRegion,
				OccurredAt:         e.OccurredAt,
				SampledAt:          e.SampledAt,
				RecordedAt:         e.RecordedAt,
				ConfirmationStatus: e.ConfirmationStatus,
				UpdatedAt:          e.UpdatedAt,
				createdAt:          e.CreatedAt,
			}
			attachMeta(&it, e.SourceRefID, "encounter:"+e.ID)
			all = append(all, it)
		}
	}

	if wantType("follow_up") {
		fus, err := s.ListFollowUps(ctx, personID, "", "", PageRequest{Limit: 100})
		if err != nil {
			return nil, err
		}
		for _, f := range fus.Items {
			dueInfo := ""
			if f.DueDate != nil && *f.DueDate != "" {
				dueInfo = "计划日 " + *f.DueDate
			}
			summary := strings.TrimSpace(strings.Join(nonEmptySlice(dueInfo, f.Description), " · "))
			it := TimelineItem{
				ID:                 f.ID,
				PersonID:           personID,
				ItemType:           "follow_up",
				Title:              f.Title,
				Summary:            summary,
				BodyRegion:         f.BodyRegion,
				OccurredAt:         f.OccurredAt,
				RecordedAt:         f.RecordedAt,
				ConfirmationStatus: f.ConfirmationStatus,
				UpdatedAt:          f.UpdatedAt,
				createdAt:          f.CreatedAt,
			}
			attachMeta(&it, f.SourceRefID, "follow_up:"+f.ID)
			if it.AttachmentID == nil && f.CompletedAttachmentID != nil {
				it.AttachmentID = f.CompletedAttachmentID
			}
			all = append(all, it)
		}
	}

	if wantType("observation") {
		obs, err := s.ListObservations(ctx, personID, ObservationFilter{}, PageRequest{Limit: 100})
		if err != nil {
			return nil, err
		}
		for _, o := range obs.Items {
			sampledAt := o.SampledAt
			sampledTZ := o.SampledTZ
			summary := fmt.Sprintf("%s %s（%s）", o.ValueRaw, o.UnitRaw, SourceDeviceLabel(o.SourceDevice))
			if o.RefRangeRaw != "" {
				summary += " · 参考范围 " + o.RefRangeRaw
			}
			it := TimelineItem{
				ID:                 o.ID,
				PersonID:           personID,
				ItemType:           "observation",
				Title:              o.MetricName,
				Summary:            summary,
				BodyRegion:         o.BodyRegion,
				OccurredAt:         o.OccurredAt,
				SampledAt:          &sampledAt,
				SampledTZ:          &sampledTZ,
				RecordedAt:         o.RecordedAt,
				ConfirmationStatus: o.ConfirmationStatus,
				UpdatedAt:          o.UpdatedAt,
				createdAt:          o.CreatedAt,
			}
			attachMeta(&it, o.SourceRefID, "observation:"+o.ID)
			all = append(all, it)
		}
	}

	planNames := make(map[string]string)
	planRegions := make(map[string]string)
	plans, err := s.ListMedicationPlans(ctx, personID, "", PageRequest{Limit: 100})
	if err != nil {
		return nil, err
	}
	for _, p := range plans.Items {
		planNames[p.ID] = p.MedicationName
		region := resolveMedicationPlanBodyRegion(p, encRegion)
		planRegions[p.ID] = region
		if wantType("medication_plan") {
			summary := fmt.Sprintf("%s%s · %s · 状态：%s", p.DoseAmount, p.DoseUnit, p.Instructions, p.Status)
			it := TimelineItem{
				ID:                 p.ID,
				PersonID:           personID,
				ItemType:           "medication_plan",
				Title:              "用药计划：" + p.MedicationName,
				Summary:            summary,
				BodyRegion:         region,
				OccurredAt:         p.OccurredAt,
				RecordedAt:         p.RecordedAt,
				ConfirmationStatus: p.ConfirmationStatus,
				UpdatedAt:          p.UpdatedAt,
				createdAt:          p.CreatedAt,
			}
			attachMeta(&it, p.SourceRefID, "medication_plan:"+p.ID)
			all = append(all, it)
		}
	}

	if wantType("dose_event") {
		doses, err := s.ListDoseEvents(ctx, personID, "", "", "", PageRequest{Limit: 100})
		if err != nil {
			return nil, err
		}
		for _, d := range doses.Items {
			medName := planNames[d.MedicationPlanID]
			if medName == "" {
				medName = "用药记录"
			}
			region := planRegions[d.MedicationPlanID]
			if region == "" {
				region = "metabolic"
			}
			summary := fmt.Sprintf("执行状态：%s", d.Status)
			if d.ActualDose != "" {
				summary += fmt.Sprintf(" · 剂量 %s%s", d.ActualDose, d.ActualDoseUnit)
			}
			if d.Notes != "" {
				summary += " · " + d.Notes
			}
			it := TimelineItem{
				ID:                 d.ID,
				PersonID:           personID,
				ItemType:           "dose_event",
				Title:              "服药打卡：" + medName,
				Summary:            summary,
				BodyRegion:         region,
				OccurredAt:         d.OccurredAt,
				RecordedAt:         d.RecordedAt,
				ConfirmationStatus: d.ConfirmationStatus,
				UpdatedAt:          d.UpdatedAt,
				createdAt:          d.CreatedAt,
			}
			all = append(all, it)
		}
	}

	// Apply filters.
	var fromT, toT time.Time
	hasFrom := false
	hasTo := false
	if strings.TrimSpace(filter.From) != "" {
		if t, err := parseTime(filter.From); err == nil {
			fromT = t
			hasFrom = true
		}
	}
	if strings.TrimSpace(filter.To) != "" {
		if t, err := parseTime(endOfDayIfDateOnly(filter.To)); err == nil {
			toT = t
			hasTo = true
		}
	}
	filtered := make([]TimelineItem, 0, len(all))
	for _, it := range all {
		if filter.Year > 0 && it.OccurredAt.Year() != filter.Year {
			continue
		}
		if hasFrom && it.OccurredAt.Before(fromT) {
			continue
		}
		if hasTo && it.OccurredAt.After(toT) {
			continue
		}
		if strings.TrimSpace(filter.BodyRegion) != "" && it.BodyRegion != strings.TrimSpace(filter.BodyRegion) {
			continue
		}
		filtered = append(filtered, it)
	}

	// Sort reverse chronologically: occurred_at DESC, created_at DESC, id DESC.
	sort.Slice(filtered, func(i, j int) bool {
		if !filtered[i].OccurredAt.Equal(filtered[j].OccurredAt) {
			return filtered[i].OccurredAt.After(filtered[j].OccurredAt)
		}
		if !filtered[i].createdAt.Equal(filtered[j].createdAt) {
			return filtered[i].createdAt.After(filtered[j].createdAt)
		}
		return filtered[i].ID > filtered[j].ID
	})

	limit := normalizeLimit(page.Limit)
	offset := parseOffsetCursor(page.Cursor)
	if offset > len(filtered) {
		offset = len(filtered)
	}
	end := offset + limit
	nextCursor := ""
	if end < len(filtered) {
		nextCursor = encodeOffsetCursor(end)
	} else {
		end = len(filtered)
	}

	return &TimelinePage{
		PersonID:   personID,
		DataAsOf:   dataAsOf,
		Items:      filtered[offset:end],
		NextCursor: nextCursor,
	}, nil
}

func nonEmptySlice(vals ...string) []string {
	out := make([]string, 0, len(vals))
	for _, v := range vals {
		if s := strings.TrimSpace(v); s != "" {
			out = append(out, s)
		}
	}
	return out
}
