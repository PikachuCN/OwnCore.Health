export type CapabilityStatus =
  | 'm0-scaffold'
  | 'm1-planned'
  | 'm2-planned'
  | 'external-unready'
  | (string & {});

export type HealthzStatus = 'ok' | 'degraded' | (string & {});
export type HealthzDbStatus = 'ok' | 'unconfigured' | 'error' | (string & {});

export interface HealthzResponse {
  status: HealthzStatus;
  db: HealthzDbStatus;
}

export interface MetaResponse {
  service: string;
  version: string;
  auth_mode: string;
  compute_enabled: boolean;
  compute_provider: string;
  capabilities: Record<string, CapabilityStatus>;
}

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
 * In-memory Bearer token slot for M1+ session integration.
 * Never store LLM/compute API keys in frontend memory or browser storage.
 */
let bearerToken: string | null = null;

export function setAuthToken(token: string | null): void {
  bearerToken = token && token.trim().length > 0 ? token.trim() : null;
}

export function getAuthToken(): string | null {
  return bearerToken;
}

export function clearAuthToken(): void {
  bearerToken = null;
}

export function createIdempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `idem-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Build a person-scoped API path and ensure personId is explicitly provided.
 */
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
}

export async function apiRequest<T>(
  path: string,
  options: ApiRequestOptions = {},
): Promise<T> {
  const { method = 'GET', body, headers = {}, idempotencyKey, signal } = options;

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

    throw new ApiError({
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

export function fetchHealthz(signal?: AbortSignal): Promise<HealthzResponse> {
  return apiRequest<HealthzResponse>('/healthz', { signal });
}

export function fetchMeta(signal?: AbortSignal): Promise<MetaResponse> {
  return apiRequest<MetaResponse>('/v1/meta', { signal });
}
