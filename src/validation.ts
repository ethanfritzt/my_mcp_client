import { Ajv, type AnySchema, type ErrorObject } from 'ajv';

const ajv = new Ajv({ allErrors: true, strict: true });

/**
 * Validate tool arguments against the tool's JSON Schema inputSchema.
 *
 * The shared Ajv instance intentionally uses its default draft-07 dialect.
 */
export function validateToolArgs(toolName: string, args: Record<string, unknown>, inputSchema: unknown): void {
  if (!isJsonSchema(inputSchema)) {
    throw new Error(`Cannot validate arguments for tool "${toolName}": inputSchema must be a JSON Schema object.`);
  }

  let validate: ReturnType<typeof ajv.compile>;
  try {
    validate = ajv.compile(inputSchema as AnySchema);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot validate arguments for tool "${toolName}": unsupported input schema: ${message}`);
  }

  if (validate(args)) {
    return;
  }

  const details = (validate.errors ?? []).map(formatValidationError).join('; ');
  throw new Error(`Tool arguments failed validation for "${toolName}": ${details}`);
}

function isJsonSchema(value: unknown): value is Record<string, unknown> | boolean {
  return typeof value === 'boolean' || Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function formatValidationError(error: ErrorObject): string {
  const location = error.instancePath || 'arguments';
  return `${location} ${error.message ?? 'is invalid'}`;
}
