export const ERROR_CODES = {
  CONFIG_NOT_FOUND: 'CONFIG_NOT_FOUND',
  CONFIG_READ_FAILED: 'CONFIG_READ_FAILED',
  CONFIG_INVALID: 'CONFIG_INVALID',
  SERVER_NOT_FOUND: 'SERVER_NOT_FOUND',
  TOOL_NOT_FOUND: 'TOOL_NOT_FOUND',
  INVALID_ARGUMENTS: 'INVALID_ARGUMENTS',
  ARGUMENTS_READ_FAILED: 'ARGUMENTS_READ_FAILED',
  CLI_USAGE: 'CLI_USAGE',
  INVALID_TIMEOUT: 'INVALID_TIMEOUT',
  INVALID_OUTPUT_OPTIONS: 'INVALID_OUTPUT_OPTIONS',
  OUTPUT_SERIALIZATION_FAILED: 'OUTPUT_SERIALIZATION_FAILED',
  OUTPUT_WRITE_FAILED: 'OUTPUT_WRITE_FAILED',
  REPORT_INVALID_RESPONSE: 'REPORT_INVALID_RESPONSE',
  SAFETY_BLOCKED: 'SAFETY_BLOCKED',
  MCP_TIMEOUT: 'MCP_TIMEOUT',
  MCP_CANCELLED: 'MCP_CANCELLED',
  MCP_ERROR: 'MCP_ERROR',
  INTERNAL_ERROR: 'INTERNAL_ERROR'
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export class MmcError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options);
    this.name = 'MmcError';
  }
}

export function isMmcError(error: unknown): error is MmcError {
  return error instanceof MmcError;
}

export function asMmcError(error: unknown): MmcError {
  if (isMmcError(error)) {
    return error;
  }

  if (isCommanderError(error)) {
    return new MmcError('CLI_USAGE', errorMessage(error), { cause: error });
  }

  return new MmcError('INTERNAL_ERROR', errorMessage(error), { cause: error });
}

export function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return redactSensitive(message);
}

/** Remove credentials and common secret-bearing fields before writing an error. */
export function redactSensitive(value: string): string {
  return value
    .replace(/((?:authorization|proxy-authorization)\s*[:=]\s*(?:bearer|basic)\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(\bbearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|token)\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,&}]+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/[^\s/@]+:)[^\s/@]+(@)/gi, '$1[REDACTED]$2');
}

function isCommanderError(error: unknown): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      typeof error.code === 'string' &&
      error.code.startsWith('commander.')
  );
}

export function isCancellation(error: unknown): boolean {
  return isMmcError(error) && error.code === 'MCP_CANCELLED';
}
