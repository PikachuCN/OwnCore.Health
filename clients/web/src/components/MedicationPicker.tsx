import { CheckCircle2, History, Pill, Plus, Search, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button, INPUT_CLASS } from '@/components/ui';
import { bodyRegionLabel } from '@/lib/format';
import {
  MEDICATION_CATEGORIES,
  findLibraryEntryByName,
  searchMedicationLibrary,
  type MedicationCategory,
  type MedicationLibraryEntry,
} from '@/lib/medicationLibrary';
import type { MedicationPlan } from '@/lib/types';
import { cn } from '@/lib/utils';

export interface MedicationSelection {
  source: 'library' | 'existing_plan' | 'custom';
  medication_name: string;
  dose_amount: string;
  dose_unit: string;
  common_doses: string[];
  route: string;
  frequency_type: 'daily' | 'weekly' | 'prn' | 'custom';
  body_region?: string;
  instructions: string;
  library_entry?: MedicationLibraryEntry;
  existing_plan?: MedicationPlan;
}

export interface MedicationPickerProps {
  existingPlans?: MedicationPlan[];
  selectedName?: string;
  onSelect: (selection: MedicationSelection) => void;
  maxListHeightClass?: string;
  compact?: boolean;
  className?: string;
}

function normalizeFrequency(
  freq?: string | null,
): 'daily' | 'weekly' | 'prn' | 'custom' {
  if (freq === 'daily' || freq === 'weekly' || freq === 'prn' || freq === 'custom') {
    return freq;
  }
  return 'daily';
}

export function MedicationPicker({
  existingPlans = [],
  selectedName = '',
  onSelect,
  maxListHeightClass = 'max-h-[340px]',
  compact = false,
  className,
}: MedicationPickerProps) {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<MedicationCategory | '全部'>('全部');
  const [customMode, setCustomMode] = useState(false);
  const [customName, setCustomName] = useState('');

  // Deduplicate this person's active & historical plans (active first, then recent)
  const personMedChips = useMemo(() => {
    const sorted = [...existingPlans].sort((a, b) => {
      if (a.status === 'active' && b.status !== 'active') return -1;
      if (a.status !== 'active' && b.status === 'active') return 1;
      return (b.updated_at || '').localeCompare(a.updated_at || '');
    });
    const seen = new Set<string>();
    const result: MedicationPlan[] = [];
    for (const plan of sorted) {
      const key = `${plan.medication_name.trim().toLowerCase()}|${plan.dose_amount}|${plan.dose_unit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      result.push(plan);
    }
    return result;
  }, [existingPlans]);

  const filteredLibrary = useMemo(
    () => searchMedicationLibrary(query, category),
    [query, category],
  );

  const normalizedSelected = selectedName.trim().toLowerCase();

  function selectFromPlan(plan: MedicationPlan) {
    const libMatch = findLibraryEntryByName(plan.medication_name);
    const commonDoses = libMatch
      ? Array.from(new Set([plan.dose_amount, ...libMatch.commonDoses].filter(Boolean)))
      : plan.dose_amount
        ? [plan.dose_amount]
        : [];

    onSelect({
      source: 'existing_plan',
      medication_name: plan.medication_name,
      dose_amount: plan.dose_amount,
      dose_unit: plan.dose_unit,
      common_doses: commonDoses,
      route: plan.route || libMatch?.route || '口服',
      frequency_type: normalizeFrequency(plan.frequency_type),
      body_region: libMatch?.bodyRegion,
      instructions: plan.instructions || libMatch?.defaultInstructions || '',
      library_entry: libMatch,
      existing_plan: plan,
    });
    setCustomMode(false);
  }

  function selectFromLibrary(entry: MedicationLibraryEntry, overrideDose?: string) {
    onSelect({
      source: 'library',
      medication_name: entry.name,
      dose_amount: overrideDose ?? entry.defaultDose,
      dose_unit: entry.unit,
      common_doses: [...entry.commonDoses],
      route: entry.route,
      frequency_type: entry.defaultFrequency,
      body_region: entry.bodyRegion,
      instructions: entry.defaultInstructions,
      library_entry: entry,
    });
    setCustomMode(false);
  }

  function commitCustomName(rawName: string) {
    const clean = rawName.trim();
    if (!clean) return;
    onSelect({
      source: 'custom',
      medication_name: clean,
      dose_amount: '',
      dose_unit: 'mg',
      common_doses: [],
      route: '口服',
      frequency_type: 'daily',
      instructions: '',
    });
    setCustomMode(false);
  }

  return (
    <div className={cn('space-y-3.5', className)}>
      {/* Section 1: This person's active & historical medications (1-tap reuse) */}
      {personMedChips.length > 0 && (
        <div className="space-y-2">
          <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <History className="h-3.5 w-3.5 stroke-[1.6]" aria-hidden="true" />
            <span>本档案在用 / 曾用药物（点选即复用）</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {personMedChips.map((plan) => {
              const isSelected =
                normalizedSelected !== '' &&
                plan.medication_name.trim().toLowerCase() === normalizedSelected;
              const isActive = plan.status === 'active';
              return (
                <button
                  key={plan.id}
                  type="button"
                  onClick={() => selectFromPlan(plan)}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs transition-all',
                    isSelected
                      ? 'border-primary bg-primary text-primary-foreground shadow-xs'
                      : isActive
                        ? 'border-accent-lavender-border bg-accent-lavender-soft/80 text-accent-lavender-fg hover:bg-accent-lavender-soft'
                        : 'border-border bg-surface-subtle text-foreground hover:bg-muted',
                  )}
                >
                  <Pill className="h-3 w-3 shrink-0 stroke-[1.75]" aria-hidden="true" />
                  <span className="font-medium">{plan.medication_name}</span>
                  <span className="tabular-nums opacity-85">
                    {plan.dose_amount} {plan.dose_unit}
                  </span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 text-[10px] leading-none',
                      isSelected
                        ? 'bg-primary-foreground/18 text-primary-foreground'
                        : isActive
                          ? 'bg-card/80 text-accent-lavender-fg'
                          : 'bg-card/80 text-muted-foreground',
                    )}
                  >
                    {isActive ? '在用' : '曾用'}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Section 2: Search input + Category filter pills */}
      <div className="space-y-2.5">
        <div className="relative">
          <Search
            className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-muted-foreground stroke-[1.6]"
            aria-hidden="true"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索药名或商品名，如 二甲双胍 / 优甲乐 / 开瑞坦"
            aria-label="搜索常见药品库"
            className={cn(INPUT_CLASS, 'rounded-full pr-9 pl-10 text-xs sm:text-sm')}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="清空搜索词"
              className="absolute top-1/2 right-2.5 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-surface-subtle hover:text-foreground"
            >
              <X className="h-3.5 w-3.5 stroke-[1.75]" />
            </button>
          )}
        </div>

        {/* Category filter chips */}
        <div
          className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5 sm:flex-wrap"
          role="tablist"
          aria-label="按用药类别筛选"
        >
          {(['全部', ...MEDICATION_CATEGORIES] as const).map((cat) => {
            const active = category === cat;
            return (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setCategory(cat)}
                className={cn(
                  'shrink-0 rounded-full border px-3 py-1 text-xs font-medium whitespace-nowrap transition-colors',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-surface-subtle text-muted-foreground hover:bg-muted hover:text-foreground',
                )}
              >
                {cat}
              </button>
            );
          })}
        </div>
      </div>

      {/* Section 3: Curated drug cards */}
      <div
        className={cn(
          'grid gap-2 overflow-y-auto pr-0.5',
          compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2',
          maxListHeightClass,
        )}
      >
        {filteredLibrary.map((entry) => {
          const isSelected =
            normalizedSelected !== '' &&
            entry.name.toLowerCase() === normalizedSelected;

          return (
            <div
              key={entry.id}
              className={cn(
                'group rounded-2xl border p-3 transition-all',
                isSelected
                  ? 'border-accent-lavender bg-accent-lavender-soft/65 shadow-xs'
                  : 'border-border bg-card hover:border-accent-lavender-border hover:bg-surface-subtle/50',
              )}
            >
              <button
                type="button"
                onClick={() => selectFromLibrary(entry)}
                className="w-full text-left focus-visible:outline-none"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-[13px] font-semibold text-foreground">
                        {entry.name}
                      </span>
                      {isSelected && (
                        <CheckCircle2
                          className="h-3.5 w-3.5 shrink-0 text-accent-lavender-fg stroke-[1.8]"
                          aria-hidden="true"
                        />
                      )}
                    </div>
                    {entry.aliases.length > 0 && (
                      <p className="mt-0.5 truncate text-[11px] text-muted-foreground">
                        常见名：{entry.aliases.slice(0, 3).join(' · ')}
                      </p>
                    )}
                  </div>
                  <span className="shrink-0 rounded-full border border-border bg-surface-subtle px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                    {entry.route} · {bodyRegionLabel(entry.bodyRegion)}
                  </span>
                </div>
              </button>

              {/* Standard strength quick chips — 1-tap selects drug WITH exact strength */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {entry.commonDoses.map((dose) => {
                  const isDefault = dose === entry.defaultDose;
                  return (
                    <button
                      key={dose}
                      type="button"
                      onClick={() => selectFromLibrary(entry, dose)}
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors',
                        isDefault
                          ? 'border-accent-lavender-border bg-card text-foreground hover:bg-primary hover:text-primary-foreground'
                          : 'border-border bg-surface-subtle/80 text-muted-foreground hover:border-accent-lavender-border hover:bg-card hover:text-foreground',
                      )}
                    >
                      {dose} {entry.unit}
                    </button>
                  );
                })}
              </div>

              {!compact && entry.defaultInstructions && (
                <p className="mt-2 line-clamp-1 text-[11px] text-muted-foreground">
                  {entry.defaultInstructions}
                </p>
              )}
            </div>
          );
        })}

        {filteredLibrary.length === 0 && (
          <div className="col-span-full rounded-2xl border border-dashed border-border bg-surface-subtle/60 px-4 py-6 text-center">
            <p className="text-xs font-medium text-foreground">
              常用药品库中未匹配到「{query.trim()}」
            </p>
            <p className="mt-1 text-[11px] text-muted-foreground">
              可直接采用该名称作为自定义药物录入，不受药库条目限制。
            </p>
            {query.trim() && (
              <div className="mt-3">
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => commitCustomName(query)}
                >
                  <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
                  <span>使用「{query.trim()}」</span>
                </Button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Section 4: Always-available Custom Medication Fallback */}
      <div className="rounded-2xl border border-border/80 bg-surface-subtle/60 px-3.5 py-2.5">
        {!customMode ? (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              未找到目标药品？支持录入任意处方药、中成药或非处方药
            </span>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                setCustomName(query.trim());
                setCustomMode(true);
              }}
              className="text-foreground"
            >
              <Plus className="h-3.5 w-3.5 stroke-[1.75]" />
              <span>使用自定义药名</span>
            </Button>
          </div>
        ) : (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              type="text"
              value={customName}
              onChange={(e) => setCustomName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitCustomName(customName);
                }
              }}
              placeholder="输入自定义药品名称（如 复方丹参滴丸）"
              aria-label="输入自定义药品名称"
              className={cn(INPUT_CLASS, 'py-2 text-xs sm:text-sm')}
            />
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="primary"
                size="sm"
                disabled={!customName.trim()}
                onClick={() => commitCustomName(customName)}
              >
                确认使用
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCustomMode(false)}
              >
                取消
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
