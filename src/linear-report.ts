import { MmcError } from './errors.js';

export type LinearReportView = 'active' | 'all';

type JsonRecord = Record<string, unknown>;

type TaskArchiveState = boolean | undefined;

export type LinearTaskSummary = {
  id?: string;
  identifier?: string;
  title?: string;
  status: string;
  statusType?: string;
  archived?: boolean;
  actionable: boolean;
};

export type LinearStatusGroup = {
  total: number;
  actionable: number;
  nonActionable: number;
};

export type LinearTaskReport = {
  view: LinearReportView;
  counts: {
    total: number;
    actionable: number;
    nonActionable: number;
    byStatus: Record<string, LinearStatusGroup>;
  };
  archived: {
    /** Whether at least one task included archive metadata. */
    known: boolean;
    count: number;
    unknown: number;
  };
  tasks: LinearTaskSummary[];
};

const TERMINAL_STATUS_NAMES = new Set(['done', 'canceled', 'duplicate']);
const UNKNOWN_STATUS = '(unknown)';

/**
 * Turn the result of Linear's list_issues tool into a small, read-only report.
 *
 * Actionability is deliberately based on the explicit workflow status name,
 * not statusType. Linear can report UAT as statusType=completed while the task
 * still needs verification.
 */
export function buildLinearTaskReport(result: unknown, view: LinearReportView = 'active'): LinearTaskReport {
  const issues = extractIssues(result);
  const summaries = issues.map(toTaskSummary);
  const archivedKnownCount = summaries.filter((task) => task.archived !== undefined).length;
  const archivedCount = summaries.filter((task) => task.archived === true).length;
  const unknownArchivedCount = summaries.length - archivedKnownCount;
  const includedTasks = summaries.filter((task) => view === 'all' || task.archived !== true);
  const byStatus: Record<string, LinearStatusGroup> = {};

  for (const task of includedTasks) {
    const group = Object.prototype.hasOwnProperty.call(byStatus, task.status)
      ? byStatus[task.status]
      : { total: 0, actionable: 0, nonActionable: 0 };
    group.total += 1;
    if (task.actionable) {
      group.actionable += 1;
    } else {
      group.nonActionable += 1;
    }
    byStatus[task.status] = group;
  }

  return {
    view,
    counts: {
      total: includedTasks.length,
      actionable: includedTasks.filter((task) => task.actionable).length,
      nonActionable: includedTasks.filter((task) => !task.actionable).length,
      byStatus
    },
    archived: {
      known: archivedKnownCount > 0,
      count: archivedCount,
      unknown: unknownArchivedCount
    },
    tasks: includedTasks
  };
}

export function parseLinearReportView(value: string | undefined): LinearReportView {
  if (value === undefined || value === 'active') {
    return 'active';
  }

  if (value === 'all') {
    return 'all';
  }

  throw new MmcError('INVALID_ARGUMENTS', '--view must be either "active" or "all".');
}

function toTaskSummary(issue: JsonRecord): LinearTaskSummary {
  const status = getStatusRecord(issue.status) ?? getStatusRecord(issue.state);
  const statusName = getString(issue.status)
    ?? getString(issue.state)
    ?? getString(issue.statusName)
    ?? getString(status?.name)
    ?? getString(issue.stateName)
    ?? UNKNOWN_STATUS;
  const statusType = getString(issue.statusType) ?? getString(status?.type) ?? getString(issue.stateType);
  const archived = getArchiveState(issue);
  const task: LinearTaskSummary = {
    status: statusName,
    actionable: !TERMINAL_STATUS_NAMES.has(statusName.trim().toLowerCase())
  };

  const id = getString(issue.id);
  const identifier = getString(issue.identifier);
  const title = getString(issue.title) ?? getString(issue.name);
  if (id !== undefined) task.id = id;
  if (identifier !== undefined) task.identifier = identifier;
  if (title !== undefined) task.title = title;
  if (statusType !== undefined) task.statusType = statusType;
  if (archived !== undefined) task.archived = archived;

  return task;
}

function extractIssues(result: unknown): JsonRecord[] {
  const issues = findIssueArray(result, new Set<unknown>());
  if (!issues) {
    throw new MmcError('REPORT_INVALID_RESPONSE', 'Linear list_issues did not return an issues array.');
  }
  return issues;
}

function findIssueArray(value: unknown, seen: Set<unknown>): JsonRecord[] | undefined {
  if (Array.isArray(value)) {
    return value.every(isRecord) ? value : undefined;
  }

  if (!isRecord(value) || seen.has(value)) {
    return undefined;
  }
  seen.add(value);

  for (const key of ['issues', 'tasks', 'nodes', 'items']) {
    const candidate = value[key];
    if (Array.isArray(candidate) && candidate.every(isRecord)) {
      return candidate;
    }
  }

  for (const key of ['structuredContent', 'data', 'result']) {
    const found = findIssueArray(value[key], seen);
    if (found) return found;
  }

  const content = value.content;
  if (Array.isArray(content)) {
    for (const item of content) {
      if (!isRecord(item) || typeof item.text !== 'string') continue;
      try {
        const found = findIssueArray(JSON.parse(item.text) as unknown, seen);
        if (found) return found;
      } catch {
        // Text content is often a human-readable rendering. Try other blocks.
      }
    }
  }

  return undefined;
}

function getArchiveState(issue: JsonRecord): TaskArchiveState {
  if (typeof issue.archived === 'boolean') return issue.archived;
  if (typeof issue.isArchived === 'boolean') return issue.isArchived;
  if ('archivedAt' in issue) return issue.archivedAt !== null && issue.archivedAt !== undefined;
  return undefined;
}

function getStatusRecord(value: unknown): JsonRecord | undefined {
  return isRecord(value) ? value : undefined;
}

function getString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function isRecord(value: unknown): value is JsonRecord {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}
