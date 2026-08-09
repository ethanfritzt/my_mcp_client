import { Readable } from 'node:stream';
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseTimeoutMs, parseToolArgs, readToolArgs } from '../src/cli.js';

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

test('readToolArgs reads JSON from a file', async () => {
  const args = await readToolArgs(undefined, { argsFile: 'test/fixtures/tool-args.json' });

  assert.deepEqual(args, { message: 'from file' });
});

test('readToolArgs reads JSON from stdin', async () => {
  const input = Readable.from(['{"message":"from stdin"}']);
  const args = await readToolArgs(undefined, { argsStdin: true }, input);

  assert.deepEqual(args, { message: 'from stdin' });
});

test('readToolArgs rejects multiple argument sources', async () => {
  await assert.rejects(
    readToolArgs('{}', { argsStdin: true }),
    /Provide exactly one tool argument source/
  );
});

test('readToolArgs rejects missing argument sources', async () => {
  await assert.rejects(
    readToolArgs(undefined),
    /Provide exactly one tool argument source/
  );
});

test('parseTimeoutMs accepts positive integers', () => {
  assert.equal(parseTimeoutMs('50'), 50);
});

test('parseTimeoutMs rejects invalid values', () => {
  for (const value of ['0', '-1', '1.5', 'abc']) {
    assert.throws(() => parseTimeoutMs(value), /--timeout-ms must be a positive integer/);
  }
});
