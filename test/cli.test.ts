import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTimeoutMs, parseToolArgs } from '../src/cli.js';

test('parseToolArgs accepts JSON objects', () => {
  assert.deepEqual(parseToolArgs('{"assignee":"me"}'), { assignee: 'me' });
});

test('parseToolArgs rejects invalid JSON', () => {
  assert.throws(() => parseToolArgs('{'), /Tool arguments must be valid JSON/);
});

test('parseToolArgs rejects arrays', () => {
  assert.throws(() => parseToolArgs('[]'), /Tool arguments must be a JSON object/);
});

test('parseToolArgs rejects primitives', () => {
  assert.throws(() => parseToolArgs('true'), /Tool arguments must be a JSON object/);
});

test('parseTimeoutMs accepts positive integers', () => {
  assert.equal(parseTimeoutMs('50'), 50);
});

test('parseTimeoutMs rejects invalid values', () => {
  for (const value of ['0', '-1', '1.5', 'abc']) {
    assert.throws(() => parseTimeoutMs(value), /--timeout-ms must be a positive integer/);
  }
});
