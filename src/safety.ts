const likelyDestructiveToolNamePattern = /(^|_)(delete|remove|create|update|write|edit|archive|merge|send|post|comment|assign|close|cancel)(_|$)/i;

export function assertSafeToolCall(toolName: string, allowWrite: boolean): void {
  if (allowWrite) {
    return;
  }

  if (likelyDestructiveToolNamePattern.test(toolName)) {
    throw new Error(`Refusing likely destructive tool "${toolName}". Re-run with --allow-write to confirm.`);
  }
}
