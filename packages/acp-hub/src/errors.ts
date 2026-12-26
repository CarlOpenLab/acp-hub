/** Error codes thrown by adapters and the ACP harness. */
export type AdapterErrorCode =
  /** Agent binary/command could not be launched (ENOENT and friends). */
  | 'agent_not_found'
  | 'initialize_timeout'
  | 'initialize_failed'
  /** The agent subprocess died or is not connected. */
  | 'connection_closed'
  | 'prompt_active'
  | 'prompt_failed'
  /** respondPermission/cancelPermission called with an unknown requestId. */
  | 'permission_unknown'
  | 'busy'
  | 'disposed'
  | 'unsupported'
  /** JSON-RPC -32603 internal error reported by an ACP server. */
  | 'internal_error'
  | 'unknown';

export const DEFAULT_MAX_ERROR_LENGTH = 1200;

export class AdapterError extends Error {
  readonly code: AdapterErrorCode;
  readonly detail?: unknown;

  constructor(
    code: AdapterErrorCode,
    message: string,
    options?: { cause?: unknown; detail?: unknown }
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AdapterError';
    this.code = code;
    this.detail = options?.detail;
  }
}

export function isAdapterError(value: unknown): value is AdapterError {
  return value instanceof AdapterError;
}

const KNOWN_ERROR_CODES = new Set<string>([
  'agent_not_found',
  'initialize_timeout',
  'initialize_failed',
  'connection_closed',
  'prompt_active',
  'prompt_failed',
  'permission_unknown',
  'busy',
  'disposed',
  'unsupported',
  'internal_error',
  'unknown',
]);

/**
 * Extract a structured error code from an AdapterError, JSON-RPC error object,
 * or Node errno error. Maps JSON-RPC `-32603` to `'internal_error'`.
 */
export function extractErrorCode(error: unknown): string {
  if (error instanceof AdapterError) return error.code;
  if (error && typeof error === 'object' && 'code' in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === 'number') return code === -32603 ? 'internal_error' : String(code);
    if (typeof code === 'string' && code.length > 0) return code;
  }
  return 'unknown';
}

/**
 * Format an error message, surfacing JSON-RPC `error.data.details` (or string
 * `error.data`) and optionally appending recent agent stderr lines. Bounded to
 * `maxLength` so oversized HTTP bodies or stacks stay readable.
 */
export function formatErrorMessage(
  error: unknown,
  options: { stderrTail?: readonly string[]; maxLength?: number } = {}
): string {
  const maxLength = options.maxLength ?? DEFAULT_MAX_ERROR_LENGTH;
  let message = '';
  if (error instanceof Error) {
    message = error.message;
  } else if (
    error &&
    typeof error === 'object' &&
    'message' in error &&
    typeof (error as { message?: unknown }).message === 'string'
  ) {
    message = (error as { message: string }).message;
  } else {
    message = String(error);
  }

  let detail = '';
  if (error && typeof error === 'object' && 'data' in error) {
    const data = (error as { data?: unknown }).data;
    if (
      data &&
      typeof data === 'object' &&
      'details' in data &&
      typeof (data as { details?: unknown }).details === 'string'
    ) {
      detail = (data as { details: string }).details.trim();
    } else if (typeof data === 'string' && data.trim()) {
      detail = data.trim();
    }
  }

  let text = detail && detail !== message ? `${message}: ${detail}` : message;
  const tail = (options.stderrTail ?? [])
    .slice(-2)
    .map((line) => line.trim())
    .filter(Boolean)
    .join(' | ');
  if (tail) {
    text = `${text} (${tail})`;
  }
  return text.length > maxLength ? `${text.slice(0, maxLength)}…` : text;
}

/** Normalize any thrown SDK/JSON-RPC/process error into an AdapterError. */
export function toAdapterError(
  error: unknown,
  options: {
    fallbackCode?: AdapterErrorCode;
    stderrTail?: readonly string[];
    maxLength?: number;
  } = {}
): AdapterError {
  const rawCode = extractErrorCode(error);
  const resolvedCode: AdapterErrorCode = KNOWN_ERROR_CODES.has(rawCode)
    ? (rawCode as AdapterErrorCode)
    : (options.fallbackCode ?? 'unknown');
  const code =
    resolvedCode === 'unknown' && options.fallbackCode ? options.fallbackCode : resolvedCode;
  const message = formatErrorMessage(error, {
    ...(options.stderrTail ? { stderrTail: options.stderrTail } : {}),
    ...(options.maxLength !== undefined ? { maxLength: options.maxLength } : {}),
  });
  if (error instanceof AdapterError && message === error.message && code === error.code) {
    return error;
  }
  return new AdapterError(code, message, {
    cause: error,
    ...(error instanceof AdapterError && error.detail !== undefined
      ? { detail: error.detail }
      : rawCode !== code && rawCode !== 'unknown'
        ? { detail: { rawCode } }
        : {}),
  });
}
