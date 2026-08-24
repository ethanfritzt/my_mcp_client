import assert from 'node:assert/strict';
import test from 'node:test';
import { validateToolArgs } from '../src/validation.js';

test('validateToolArgs accepts arguments matching a JSON Schema', () => {
  assert.doesNotThrow(() => validateToolArgs(
    'add',
    { a: 1, b: 2 },
    {
      type: 'object',
      properties: { a: { type: 'number' }, b: { type: 'number' } },
      required: ['a', 'b'],
      additionalProperties: false
    }
  ));
});

test('validateToolArgs reports all argument violations', () => {
  assert.throws(
    () => validateToolArgs(
      'add',
      { a: 'one', extra: true },
      {
        type: 'object',
        properties: { a: { type: 'number' }, b: { type: 'number' } },
        required: ['a', 'b'],
        additionalProperties: false
      }
    ),
    /Tool arguments failed validation for "add": .*must have required property 'b'.*must NOT have additional properties.*must be number/
  );
});

test('validateToolArgs rejects unsupported or missing schemas without invoking anything', () => {
  assert.throws(
    () => validateToolArgs('echo', {}, undefined),
    /inputSchema must be a JSON Schema object/
  );

  assert.throws(
    () => validateToolArgs('echo', {}, { type: 'object', properties: { value: { format: 'unknown-format' } } }),
    /unsupported input schema/
  );
});
