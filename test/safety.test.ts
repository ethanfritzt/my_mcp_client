import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSafeToolCall } from '../src/safety.js';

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
    'cancel_job'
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
