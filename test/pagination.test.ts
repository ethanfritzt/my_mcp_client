import assert from 'node:assert/strict';
import test from 'node:test';
import { paginateLinearIssues } from '../src/pagination.js';

test('paginateLinearIssues merges pages in fetch order', async () => {
  const requestedCursors: Array<string | undefined> = [];
  const result = await paginateLinearIssues(async (cursor) => {
    requestedCursors.push(cursor);
    return cursor === undefined
      ? { hasNextPage: true, cursor: 'page-2', issues: ['one', 'two'] }
      : { hasNextPage: false, cursor: null, issues: ['three'] };
  });

  assert.deepEqual(requestedCursors, [undefined, 'page-2']);
  assert.deepEqual(result, {
    hasNextPage: false,
    cursor: null,
    issues: ['one', 'two', 'three']
  });
});

test('paginateLinearIssues rejects repeated cursors', async () => {
  await assert.rejects(
    paginateLinearIssues(async (cursor) => ({
      hasNextPage: true,
      cursor: cursor ?? 'page-2',
      issues: []
    })),
    /repeated pagination cursor: page-2/
  );
});

test('paginateLinearIssues rejects invalid cursors', async () => {
  await assert.rejects(
    paginateLinearIssues(async () => ({ hasNextPage: true, cursor: '', issues: [] })),
    /invalid pagination cursor/
  );

  await assert.rejects(
    paginateLinearIssues(async () => ({ hasNextPage: true, cursor: null, issues: [] })),
    /invalid pagination cursor/
  );
});

test('paginateLinearIssues enforces its max-page guard', async () => {
  let pages = 0;
  await assert.rejects(
    paginateLinearIssues(async (cursor) => {
      pages += 1;
      const page = Number(cursor?.replace('page-', '') ?? 1);
      return { hasNextPage: true, cursor: `page-${page + 1}`, issues: [] };
    }, { maxPages: 2 }),
    /exceeded the maximum page limit of 2/
  );
  assert.equal(pages, 2);
});

test('paginateLinearIssues propagates fetch errors', async () => {
  await assert.rejects(
    paginateLinearIssues(async () => {
      throw new Error('page request failed');
    }),
    /page request failed/
  );
});
