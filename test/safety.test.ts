import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSafeToolCall, isLikelyDestructiveToolName } from '../src/safety.js';

test('assertSafeToolCall allows read-like tool names', () => {
  for (const toolName of ['list_issues', 'get_user', 'search_documents']) {
    assert.doesNotThrow(() => assertSafeToolCall(toolName, false));
  }
});

test('assertSafeToolCall blocks write-like tool names by default', () => {
  const destructiveToolNames = [
    'delete_issue',
    'remove_issue',
    'create_comment',
    'update_issue',
    'write_file',
    'edit_document',
    'archive_project',
    'merge_diff',
    'send_message',
    'post_comment',
    'assign_issue',
    'close_issue',
    'cancel_job',
    'deleteIssue',
    'destroy_resource',
    'publishRelease',
    'shutdown_server'
  ];

  for (const toolName of destructiveToolNames) {
    assert.throws(
      () => assertSafeToolCall(toolName, false),
      new RegExp(`Refusing likely destructive tool "${toolName}"`)
    );
  }
});

test('assertSafeToolCall allows write-like tool names when confirmed', () => {
  assert.doesNotThrow(() => assertSafeToolCall('delete_issue', true));
});

test('heuristics do not treat unrelated names as destructive', () => {
  assert.equal(isLikelyDestructiveToolName('get_delete_status'), true);
  assert.equal(isLikelyDestructiveToolName('getUserProfile'), false);
});

test('configured allowlist exceptions are scoped to a server', () => {
  assert.doesNotThrow(() =>
    assertSafeToolCall('deleteIssue', false, 'trusted', { allow: ['trusted:deleteIssue'] })
  );
  assert.throws(() =>
    assertSafeToolCall('deleteIssue', false, 'other', { allow: ['trusted:deleteIssue'] })
  );
});

test('allowlist mode denies unknown tools by default', () => {
  assert.doesNotThrow(() => assertSafeToolCall('listIssues', false, 'linear', {
    mode: 'allowlist',
    allow: ['linear:listIssues']
  }));
  assert.throws(
    () => assertSafeToolCall('getUser', false, 'linear', { mode: 'allowlist', allow: ['linear:listIssues'] }),
    /not in the configured safety allowlist/
  );
});
