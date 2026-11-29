import type {
  AuthMeResponse,
  ConfirmImportRequest,
  ConfirmImportResponse,
  CreateDoseEventRequest,
  CreateEncounterRequest,
  CreateFollowUpRequest,
  CreateGrantRequest,
  CreateImportResponse,
  CreateManualImportRequest,
  CreateMedicationPlanRequest,
  CreateObservationRequest,
  CreatePersonRequest,
  DoseEvent,
  Encounter,
  FollowUp,
  GrantItem,
  HealthzResponse,
  ImportJob,
  ImportJobWithAttachment,
  ListResponse,
  LoginResponse,
  MedicationPlan,
  MetaResponse,
  Observation,
  PersonOverview,
  PersonWithGrant,
  TimelineItem,
  UpdateEncounterRequest,
  UpdateFollowUpRequest,
  UpdateMedicationPlanRequest,
} from '@/lib/types';

export interface ApiErrorBody {
  error?: string;
  code?: string;
  message?: string;
  request_id?: string;
  details?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly requestId?: string;
  readonly details?: unknown;
  readonly isNetworkError: boolean;

  constructor(params: {
    message: string;
    status: number;
    code: string;
    requestId?: string;
    details?: unknown;
    isNetworkError?: boolean;
  }) {
    super(params.message);
    this.name = 'ApiError';
    this.status = params.status;
    this.code = params.code;
    this.requestId = params.requestId;
    this.details = params.details;
    this.isNetworkError = params.isNetworkError ?? false;
  }
}

/**
 * In-memory Bearer token slot synced with sessionStorage via AuthProvider.
 * Never store LLM/compute API keys in frontend memory or browser storage.
 */
let bearerToken: string | null = null;
let unauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  bearerToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function getAuthToken(): string | null {
  return bearerToken;
}

export function clearAuthToken(): void {
  bearerToken = null;
}

export function setUnauthorizedHandler(handler: (() => void) | null): void {
  unauthorizedHandler = handler;
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function personScopedPath(personId: string, subPath: string): string {
  const normalizedId = personId.trim();
  if (!normalizedId) {
    throw new ApiError({
      message: '请求必须显式指定 personId',
      status: 0,
      code: 'missing_person_id',
    });
  }
  const normalizedSub = subPath.startsWith('/') ? subPath : `/${subPath}`;
  return `/v1/persons/${encodeURIComponent(normalizedId)}${normalizedSub}`;
}

export interface ApiRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
  idempotencyKey?: string;
  signal?: AbortSignal;
  suppressUnauthorizedEvent?: boolean;
}

function parseApiErrorFromResponse(
  response: Response,
  parsed: ApiErrorBody | undefined,
): ApiError {
  return new ApiError({
    message:
      parsed?.message ??
      parsed?.error ??
      `请求失败（HTTP ${response.status}）`,
    status: response.status,
    code: parsed?.code ?? parsed?.error ?? `http_${response.status}`,
    requestId: parsed?.request_id ?? response.headers.get('X-Request-Id') ?? undefined,
    details: parsed?.details,
  });
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const {
    method = 'GET',
    body,
    headers = {},
    idempotencyKey,
    signal,
    suppressUnauthorizedEvent = false,
  } = options;

  const requestHeaders = new Headers(headers);
  requestHeaders.set('Accept', 'application/json');

  if (bearerToken && !requestHeaders.has('Authorization')) {
    requestHeaders.set('Authorization', `Bearer ${bearerToken}`);
  }

  if (idempotencyKey) {
    requestHeaders.set('Idempotency-Key', idempotencyKey);
  }

  let requestBody: BodyInit | undefined;
  if (body !== undefined) {
    if (body instanceof FormData) {
      requestBody = body;
    } else {
      requestHeaders.set('Content-Type', 'application/json');
      requestBody = JSON.stringify(body);
    }
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: requestHeaders,
      body: requestBody,
      signal,
    });
  } catch (err) {
    throw new ApiError({
      message:
        err instanceof Error && err.name === 'AbortError'
          ? '请求已取消'
          : '无法连接本地 healthd 服务，请确认服务已启动或检查网络连接',
      status: 0,
      code: 'network_unreachable',
      isNetworkError: true,
    });
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');

  if (!response.ok) {
    let parsed: ApiErrorBody | undefined;
    if (isJson) {
      try {
        parsed = (await response.json()) as ApiErrorBody;
      } catch {
        parsed = undefined;
      }
    }

    if (response.status === 401 && !suppressUnauthorizedEvent && unauthorizedHandler) {
      unauthorizedHandler();
    }

    throw parseApiErrorFromResponse(response, parsed);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  if (!isJson) {
    throw new ApiError({
      message: '服务端返回了非 JSON 响应',
      status: response.status,
      code: 'invalid_content_type',
    });
  }

  return (await response.json()) as T;
}

// --- System endpoints ---

export function fetchHealthz(signal?: AbortSignal): Promise<HealthzResponse> {
  return apiRequest<HealthzResponse>('/healthz', {
    signal,
    suppressUnauthorizedEvent: true,
  });
}

export function fetchMeta(signal?: AbortSignal): Promise<MetaResponse> {
  return apiRequest<MetaResponse>('/v1/meta', {
    signal,
    suppressUnauthorizedEvent: true,
  });
}

// --- Auth endpoints ---

export function loginLocal(username: string, password: string): Promise<LoginResponse> {
  return apiRequest<LoginResponse>('/v1/auth/login', {
    method: 'POST',
    body: { username, password },
    suppressUnauthorizedEvent: true,
  });
}

export function logoutLocal(): Promise<void> {
  return apiRequest<void>('/v1/auth/logout', {
    method: 'POST',
    suppressUnauthorizedEvent: true,
  });
}

export function fetchAuthMe(signal?: AbortSignal): Promise<AuthMeResponse> {
  return apiRequest<AuthMeResponse>('/v1/auth/me', {
    signal,
    suppressUnauthorizedEvent: true,
  });
}

// --- Persons & Grants ---

export function listPersons(signal?: AbortSignal): Promise<ListResponse<PersonWithGrant>> {
  return apiRequest<ListResponse<PersonWithGrant>>('/v1/persons', { signal });
}

export function createPerson(
  payload: CreatePersonRequest,
  idempotencyKey: string,
): Promise<PersonWithGrant> {
  return apiRequest<PersonWithGrant>('/v1/persons', {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export function getPerson(
  personId: string,
  signal?: AbortSignal,
): Promise<PersonWithGrant> {
  return apiRequest<PersonWithGrant>(`/v1/persons/${encodeURIComponent(personId)}`, {
    signal,
  });
}

export function listGrants(
  personId: string,
  signal?: AbortSignal,
): Promise<ListResponse<GrantItem>> {
  return apiRequest<ListResponse<GrantItem>>(personScopedPath(personId, '/grants'), {
    signal,
  });
}

export function createGrant(
  personId: string,
  payload: CreateGrantRequest,
  idempotencyKey: string,
): Promise<GrantItem> {
  return apiRequest<GrantItem>(personScopedPath(personId, '/grants'), {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export function revokeGrant(personId: string, grantId: string): Promise<GrantItem> {
  return apiRequest<GrantItem>(
    personScopedPath(personId, `/grants/${encodeURIComponent(grantId)}`),
    { method: 'DELETE' },
  );
}

// --- Overview & Trends ---

export function getPersonOverview(
  personId: string,
  signal?: AbortSignal,
): Promise<PersonOverview> {
  return apiRequest<PersonOverview>(personScopedPath(personId, '/overview'), {
    signal,
  });
}

// --- Encounters ---

export function listEncounters(
  personId: string,
  signal?: AbortSignal,
): Promise<ListResponse<Encounter>> {
  return apiRequest<ListResponse<Encounter>>(personScopedPath(personId, '/encounters'), {
    signal,
  });
}

export function createEncounter(
  personId: string,
  payload: CreateEncounterRequest,
  idempotencyKey: string,
): Promise<Encounter> {
  return apiRequest<Encounter>(personScopedPath(personId, '/encounters'), {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export function updateEncounter(
  personId: string,
  encounterId: string,
  payload: UpdateEncounterRequest,
): Promise<Encounter> {
  return apiRequest<Encounter>(
    personScopedPath(personId, `/encounters/${encodeURIComponent(encounterId)}`),
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

// --- Imports & Attachments ---

export function normalizeImportEntry(
  raw: ImportJobWithAttachment,
): { import_job: ImportJob; attachment: ImportJobWithAttachment['attachment'] } {
  if (raw.import_job) {
    return {
      import_job: raw.import_job,
      attachment: raw.attachment ?? null,
    };
  }
  return {
    import_job: raw as unknown as ImportJob,
    attachment: raw.attachment ?? null,
  };
}

export function listImports(
  personId: string,
  signal?: AbortSignal,
): Promise<ListResponse<ImportJobWithAttachment>> {
  return apiRequest<ListResponse<ImportJobWithAttachment>>(
    personScopedPath(personId, '/imports'),
    { signal },
  );
}

export function getImportJob(
  importId: string,
  signal?: AbortSignal,
): Promise<ImportJobWithAttachment> {
  return apiRequest<ImportJobWithAttachment>(
    `/v1/imports/${encodeURIComponent(importId)}`,
    { signal },
  );
}

export function createImportMultipart(
  personId: string,
  formData: FormData,
  idempotencyKey: string,
): Promise<CreateImportResponse> {
  return apiRequest<CreateImportResponse>(personScopedPath(personId, '/imports'), {
    method: 'POST',
    body: formData,
    idempotencyKey,
  });
}

export function createImportManual(
  personId: string,
  payload: CreateManualImportRequest,
  idempotencyKey: string,
): Promise<CreateImportResponse> {
  return apiRequest<CreateImportResponse>(personScopedPath(personId, '/imports'), {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export function confirmImportJob(
  importId: string,
  payload: ConfirmImportRequest,
  idempotencyKey?: string,
): Promise<ConfirmImportResponse> {
  return apiRequest<ConfirmImportResponse>(
    `/v1/imports/${encodeURIComponent(importId)}/confirm`,
    {
      method: 'POST',
      body: payload,
      idempotencyKey,
    },
  );
}

export interface AttachmentBlobResult {
  blob: Blob;
  mimeType: string;
  sha256: string | null;
  filename: string | null;
}

function parseFilenameFromContentDisposition(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match && utf8Match[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      return utf8Match[1];
    }
  }
  const basicMatch = header.match(/filename="?([^";]+)"?/i);
  if (basicMatch && basicMatch[1]) {
    return basicMatch[1];
  }
  return null;
}

export async function fetchAttachmentBlob(
  personId: string,
  attachmentId: string,
  signal?: AbortSignal,
): Promise<AttachmentBlobResult> {
  const headers = new Headers();
  if (bearerToken) {
    headers.set('Authorization', `Bearer ${bearerToken}`);
  }

  let response: Response;
  try {
    response = await fetch(
      personScopedPath(personId, `/attachments/${encodeURIComponent(attachmentId)}`),
      {
        method: 'GET',
        headers,
        signal,
      },
    );
  } catch (err) {
    throw new ApiError({
      message:
        err instanceof Error && err.name === 'AbortError'
          ? '请求已取消'
          : '无法连接本地 healthd，原件加载失败',
      status: 0,
      code: 'network_unreachable',
      isNetworkError: true,
    });
  }

  if (!response.ok) {
    let parsed: ApiErrorBody | undefined;
    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      try {
        parsed = (await response.json()) as ApiErrorBody;
      } catch {
        parsed = undefined;
      }
    }
    if (response.status === 401 && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw parseApiErrorFromResponse(response, parsed);
  }

  const blob = await response.blob();
  const mimeType =
    response.headers.get('content-type')?.split(';')[0]?.trim() ||
    blob.type ||
    'application/octet-stream';

  return {
    blob,
    mimeType,
    sha256: response.headers.get('X-Attachment-SHA256'),
    filename: parseFilenameFromContentDisposition(
      response.headers.get('Content-Disposition'),
    ),
  };
}

// --- Follow-Ups ---

export function listFollowUps(
  personId: string,
  status?: string,
  signal?: AbortSignal,
): Promise<ListResponse<FollowUp>> {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return apiRequest<ListResponse<FollowUp>>(
    personScopedPath(personId, `/follow-ups${query}`),
    { signal },
  );
}

export function createFollowUp(
  personId: string,
  payload: CreateFollowUpRequest,
  idempotencyKey: string,
): Promise<FollowUp> {
  return apiRequest<FollowUp>(personScopedPath(personId, '/follow-ups'), {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

export function updateFollowUp(
  personId: string,
  followUpId: string,
  payload: UpdateFollowUpRequest,
): Promise<FollowUp> {
  return apiRequest<FollowUp>(
    personScopedPath(personId, `/follow-ups/${encodeURIComponent(followUpId)}`),
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

// --- Observations ---

export function listObservations(
  personId: string,
  signal?: AbortSignal,
): Promise<ListResponse<Observation>> {
  return apiRequest<ListResponse<Observation>>(
    personScopedPath(personId, '/observations'),
    { signal },
  );
}

export function createObservation(
  personId: string,
  payload: CreateObservationRequest,
  idempotencyKey: string,
): Promise<Observation> {
  return apiRequest<Observation>(personScopedPath(personId, '/observations'), {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

// --- Medications & Dose Events ---

export function listMedicationPlans(
  personId: string,
  signal?: AbortSignal,
): Promise<ListResponse<MedicationPlan>> {
  return apiRequest<ListResponse<MedicationPlan>>(
    personScopedPath(personId, '/medication-plans'),
    { signal },
  );
}

export function createMedicationPlan(
  personId: string,
  payload: CreateMedicationPlanRequest,
  idempotencyKey: string,
): Promise<MedicationPlan> {
  return apiRequest<MedicationPlan>(
    personScopedPath(personId, '/medication-plans'),
    {
      method: 'POST',
      body: payload,
      idempotencyKey,
    },
  );
}

export function updateMedicationPlan(
  personId: string,
  planId: string,
  payload: UpdateMedicationPlanRequest,
): Promise<MedicationPlan> {
  return apiRequest<MedicationPlan>(
    personScopedPath(personId, `/medication-plans/${encodeURIComponent(planId)}`),
    {
      method: 'PATCH',
      body: payload,
    },
  );
}

export function listDoseEvents(
  personId: string,
  signal?: AbortSignal,
): Promise<ListResponse<DoseEvent>> {
  return apiRequest<ListResponse<DoseEvent>>(
    personScopedPath(personId, '/dose-events'),
    { signal },
  );
}

export function createDoseEvent(
  personId: string,
  payload: CreateDoseEventRequest,
  idempotencyKey: string,
): Promise<DoseEvent> {
  return apiRequest<DoseEvent>(personScopedPath(personId, '/dose-events'), {
    method: 'POST',
    body: payload,
    idempotencyKey,
  });
}

// --- Timeline ---

export function getPersonTimeline(
  personId: string,
  params?: { cursor?: string; limit?: number; body_region?: string; item_types?: string },
  signal?: AbortSignal,
): Promise<ListResponse<TimelineItem>> {
  const sp = new URLSearchParams();
  if (params?.cursor) sp.set('cursor', params.cursor);
  if (params?.limit) sp.set('limit', String(params.limit));
  if (params?.body_region) sp.set('body_region', params.body_region);
  if (params?.item_types) sp.set('item_types', params.item_types);
  const qs = sp.toString();
  return apiRequest<ListResponse<TimelineItem>>(
    personScopedPath(personId, `/timeline${qs ? `?${qs}` : ''}`),
    { signal },
  );
}

// --- Per-Person ZIP Export ---

export async function exportPersonZip(
  personId: string,
  idempotencyKey?: string,
): Promise<{ blob: Blob; filename: string }> {
  const headers = new Headers({
    Accept: 'application/zip, application/octet-stream, application/json',
    'Content-Type': 'application/json',
  });
  if (bearerToken) {
    headers.set('Authorization', `Bearer ${bearerToken}`);
  }
  if (idempotencyKey) {
    headers.set('Idempotency-Key', idempotencyKey);
  }

  let response: Response;
  try {
    response = await fetch(personScopedPath(personId, '/export'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        format: 'zip_archive',
        include_attachments: true,
        include_medication_history: true,
      }),
    });
  } catch {
    throw new ApiError({
      message: '无法连接本地 healthd，按人导出失败',
      status: 0,
      code: 'network_unreachable',
      isNetworkError: true,
    });
  }

  if (!response.ok) {
    let parsed: ApiErrorBody | undefined;
    if ((response.headers.get('content-type') ?? '').includes('application/json')) {
      try {
        parsed = (await response.json()) as ApiErrorBody;
      } catch {
        parsed = undefined;
      }
    }
    if (response.status === 401 && unauthorizedHandler) {
      unauthorizedHandler();
    }
    throw parseApiErrorFromResponse(response, parsed);
  }

  const blob = await response.blob();
  const filename =
    parseFilenameFromContentDisposition(response.headers.get('Content-Disposition')) ??
    `owncore_${personId}_export.zip`;
  return { blob, filename };
}
