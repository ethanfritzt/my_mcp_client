/** The response contract returned by Linear's list_issues tool. */
export type LinearIssuesPage<TIssue = unknown> = {
  hasNextPage: boolean;
  cursor?: string | null;
  issues: TIssue[];
};

export const DEFAULT_MAX_PAGES = 100;

export type PaginationOptions = {
  maxPages?: number;
};

/**
 * Fetch and merge cursor pages in server order.
 *
 * This deliberately owns cursor validation and the page limit so callers cannot
 * accidentally loop forever when a server returns a broken cursor.
 */
export async function paginateLinearIssues<TIssue>(
  fetchPage: (cursor?: string) => Promise<LinearIssuesPage<TIssue>>,
  options: PaginationOptions = {}
): Promise<LinearIssuesPage<TIssue>> {
  const maxPages = options.maxPages ?? DEFAULT_MAX_PAGES;
  if (!Number.isSafeInteger(maxPages) || maxPages <= 0) {
    throw new PaginationError('The maximum number of pagination pages must be a positive integer.');
  }

  const issues: TIssue[] = [];
  const seenCursors = new Set<string>();
  let cursor: string | undefined;

  for (let pageNumber = 1; pageNumber <= maxPages; pageNumber += 1) {
    const page = await fetchPage(cursor);
    assertLinearIssuesPage(page);
    issues.push(...page.issues);

    if (!page.hasNextPage) {
      return { ...page, hasNextPage: false, cursor: null, issues };
    }

    const nextCursor = page.cursor;
    if (typeof nextCursor !== 'string' || nextCursor.length === 0) {
      throw new PaginationError(`Linear list_issues returned an invalid pagination cursor on page ${pageNumber}.`);
    }

    if (seenCursors.has(nextCursor)) {
      throw new PaginationError(`Linear list_issues returned a repeated pagination cursor: ${nextCursor}`);
    }

    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  throw new PaginationError(`Linear list_issues exceeded the maximum page limit of ${maxPages}.`);
}

export class PaginationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PaginationError';
  }
}

function assertLinearIssuesPage(value: unknown): asserts value is LinearIssuesPage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new PaginationError('Linear list_issues returned an invalid paginated response.');
  }

  const page = value as Record<string, unknown>;
  if (typeof page.hasNextPage !== 'boolean' || !Array.isArray(page.issues)) {
    throw new PaginationError('Linear list_issues returned an invalid paginated response.');
  }

  if (page.cursor !== undefined && page.cursor !== null && typeof page.cursor !== 'string') {
    throw new PaginationError('Linear list_issues returned an invalid pagination cursor.');
  }

  if (typeof page.cursor === 'string' && page.cursor.length === 0) {
    throw new PaginationError('Linear list_issues returned an invalid pagination cursor.');
  }
}
