import type {
  AbnormalFlag,
  AttributionRole,
  ConfirmationStatus,
  ContextTag,
  DoseStatus,
  FollowUpDateSource,
  FollowUpStatus,
  GrantRole,
  ImportJobStatus,
  MedicationPlanStatus,
  TimelineItemType,
} from '@/lib/types';

export const BODY_REGION_OPTIONS = [
  { code: 'metabolic', label: '代谢专区（全身）' },
  { code: 'thyroid', label: '甲状腺' },
  { code: 'cardiovascular', label: '心血管' },
  { code: 'respiratory', label: '呼吸系统' },
  { code: 'digestive', label: '消化系统' },
  { code: 'musculoskeletal', label: '骨骼肌肉' },
  { code: 'other', label: '其他部位' },
] as const;

export const ENCOUNTER_TYPE_OPTIONS = [
  { value: 'outpatient', label: '门诊' },
  { value: 'physical_exam', label: '体检' },
  { value: 'inpatient', label: '住院' },
  { value: 'emergency', label: '急诊' },
  { value: 'telehealth', label: '线上复诊' },
  { value: 'home_visit', label: '居家随访' },
  { value: 'self_record', label: '本人自记' },
  { value: 'other', label: '其他' },
] as const;

export const CONTEXT_TAG_OPTIONS: { value: ContextTag; label: string }[] = [
  { value: 'fasting', label: '空腹' },
  { value: 'postprandial', label: '餐后' },
  { value: 'pre_meal', label: '餐前' },
  { value: 'bedtime', label: '睡前' },
  { value: 'resting', label: '静息' },
  { value: 'post_exercise', label: '运动后' },
  { value: 'random', label: '随机' },
  { value: 'unknown', label: '未标注场景' },
];

export const ATTRIBUTION_ROLE_OPTIONS: { value: AttributionRole; label: string }[] = [
  { value: 'clinician_opinion', label: '医生意见' },
  { value: 'lab_report', label: '检验/检查报告' },
  { value: 'patient_self_report', label: '本人自述' },
  { value: 'device_reading', label: '仪器读数' },
  { value: 'model_summary', label: '模型摘要（待确认）' },
];

export function bodyRegionLabel(code?: string | null): string {
  switch (code) {
    case 'metabolic':
      return '代谢专区';
    case 'thyroid':
      return '甲状腺';
    case 'cardiovascular':
      return '心血管';
    case 'respiratory':
      return '呼吸系统';
    case 'digestive':
      return '消化系统';
    case 'musculoskeletal':
      return '骨骼肌肉';
    case 'other':
      return '其他';
    default:
      return code ? code : '未分区';
  }
}

export function roleLabel(role?: GrantRole | string | null): string {
  switch (role) {
    case 'owner':
      return '所有者';
    case 'guardian':
      return '监护人';
    case 'caregiver':
      return '照护者';
    case 'viewer':
      return '受限只读';
    case 'agent':
      return '健康代理';
    default:
      return role ?? '未授权';
  }
}

export function encounterTypeLabel(type?: string | null): string {
  const found = ENCOUNTER_TYPE_OPTIONS.find((item) => item.value === type);
  return found ? found.label : type || '记录';
}

export function followUpDateSourceLabel(src?: FollowUpDateSource | string | null): string {
  switch (src) {
    case 'doctor_explicit':
      return '医生明确意见';
    case 'user_set':
      return '本人设置';
    case 'inferred_pending':
      return '推测待确认';
    default:
      return src ?? '未注明来源';
  }
}

export function followUpStatusLabel(status?: FollowUpStatus | string | null): string {
  switch (status) {
    case 'overdue':
      return '已逾期';
    case 'due':
      return '即将到期';
    case 'pending':
      return '待办';
    case 'completed':
      return '已完成';
    case 'cancelled':
      return '已取消';
    default:
      return status ?? '未知';
  }
}

export function doseStatusLabel(status?: DoseStatus | string | null): string {
  switch (status) {
    case 'taken':
      return '已用';
    case 'backfilled':
      return '补记';
    case 'skipped':
      return '跳过';
    case 'snoozed':
      return '稍后提醒';
    case 'unknown':
      return '未知（未打卡）';
    default:
      return status ?? '未知';
  }
}

export function medicationPlanStatusLabel(status?: MedicationPlanStatus | string | null): string {
  switch (status) {
    case 'active':
      return '在用';
    case 'paused':
      return '暂停';
    case 'stopped':
      return '已停药（保留历史）';
    case 'completed':
      return '已完成疗程';
    default:
      return status ?? '未知';
  }
}

export function abnormalFlagLabel(flag?: AbnormalFlag | string | null): string {
  switch (flag) {
    case 'normal':
      return '参考范围内';
    case 'high':
      return '高于参考范围';
    case 'low':
      return '低于参考范围';
    case 'critical':
      return '危急提示';
    case 'abnormal':
      return '报告标注异常';
    case 'unknown':
    default:
      return '未标注参考范围';
  }
}

export function contextTagLabel(tag?: ContextTag | string | null): string {
  const found = CONTEXT_TAG_OPTIONS.find((item) => item.value === tag);
  return found ? found.label : '未标注场景';
}

export function attributionRoleLabel(role?: AttributionRole | string | null): string {
  const found = ATTRIBUTION_ROLE_OPTIONS.find((item) => item.value === role);
  return found ? found.label : '来源未注';
}

export function confirmationStatusLabel(status?: ConfirmationStatus | string | null): string {
  switch (status) {
    case 'confirmed':
      return '已人工确认';
    case 'pending_review':
      return '待人工核对';
    case 'draft':
      return '草稿';
    case 'rejected':
      return '已驳回';
    case 'superseded':
      return '历史版本';
    default:
      return status ?? '未确认';
  }
}

export function importStatusLabel(status?: ImportJobStatus | string | null): string {
  switch (status) {
    case 'needs_review':
      return '待人工核对';
    case 'queued':
      return '已入队';
    case 'processing':
      return '解析中';
    case 'partially_confirmed':
      return '部分确认';
    case 'confirmed':
      return '已确认发布';
    case 'duplicate_skipped':
      return '同档案重复已跳过';
    case 'failed':
      return '导入失败';
    case 'cancelled':
      return '已取消';
    default:
      return status ?? '未知';
  }
}

export function timelineTypeLabel(itemType: TimelineItemType | string): string {
  switch (itemType) {
    case 'encounter':
      return '就诊/资料';
    case 'observation':
      return '体征/检验';
    case 'medication_plan':
      return '用药计划';
    case 'dose_event':
      return '服药记录';
    case 'follow_up':
      return '复查事项';
    case 'condition':
      return '关注问题';
    case 'care_goal':
      return '照护约定';
    default:
      return itemType;
  }
}

export function formatDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value.slice(0, 10);
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export function formatDateTime(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    return value;
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

export function formatShortDate(value?: string | null): string {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(5, 10);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${mm}/${dd}`;
}

export function formatBytes(bytes?: number | null): string {
  if (bytes === undefined || bytes === null || Number.isNaN(bytes)) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function toLocalDatetimeInput(date: Date = new Date()): string {
  const yyyy = date.getFullYear();
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const dd = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const min = String(date.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

export function toRFC3339FromLocalInput(localVal: string): string {
  if (!localVal) return new Date().toISOString();
  const parsed = new Date(localVal);
  if (Number.isNaN(parsed.getTime())) return new Date().toISOString();
  return parsed.toISOString();
}

export function todayDateStr(): string {
  return formatDate(new Date().toISOString());
}

export function parseRefRange(refRangeRaw?: string | null): { low: number; high: number } | null {
  if (!refRangeRaw) return null;
  const cleaned = refRangeRaw.trim();
  const rangeMatch = cleaned.match(/(-?\d+(?:\.\d+)?)\s*[-–~至]\s*(-?\d+(?:\.\d+)?)/);
  if (rangeMatch && rangeMatch[1] && rangeMatch[2]) {
    const low = Number(rangeMatch[1]);
    const high = Number(rangeMatch[2]);
    if (Number.isFinite(low) && Number.isFinite(high) && high > low) {
      return { low, high };
    }
  }
  return null;
}

export function canManagePerson(role?: GrantRole | string | null): boolean {
  return role === 'owner' || role === 'guardian';
}

export function canWriteDoseOrVitals(role?: GrantRole | string | null): boolean {
  return role === 'owner' || role === 'guardian' || role === 'caregiver';
}
