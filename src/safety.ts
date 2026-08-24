import type { ToolCallSafetyConfig } from './config.js';
import { MmcError } from './errors.js';

const likelyDestructiveWords = new Set([
  'archive',
  'assign',
  'cancel',
  'close',
  'comment',
  'create',
  'delete',
  'destroy',
  'edit',
  'merge',
  'post',
  'publish',
  'remove',
  'revoke',
  'send',
  'shutdown',
  'update',
  'write'
]);

export function assertSafeToolCall(
  toolName: string,
  allowWrite: boolean,
  serverName?: string,
  safety: ToolCallSafetyConfig = {}
): void {
  if (allowWrite) {
    return;
  }

  const qualifiedName = serverName ? `${serverName}:${toolName}` : toolName;
  if (safety.allow?.includes(qualifiedName)) {
    return;
  }

  if (safety.mode === 'allowlist') {
    throw new MmcError('SAFETY_BLOCKED', `Refusing tool "${qualifiedName}" because it is not in the configured safety allowlist.`);
  }

  if (isLikelyDestructiveToolName(toolName)) {
    throw new MmcError('SAFETY_BLOCKED', `Refusing likely destructive tool "${toolName}". Re-run with --allow-write to confirm.`);
  }
}

export function isLikelyDestructiveToolName(toolName: string): boolean {
  return tokenizeToolName(toolName).some((word) => likelyDestructiveWords.has(word));
}

function tokenizeToolName(toolName: string): string[] {
  return toolName
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}
