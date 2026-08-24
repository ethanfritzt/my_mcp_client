import assert from 'node:assert/strict';
import test from 'node:test';
import { redactSensitive } from '../src/errors.js';

test('error redaction removes credentials and secret-bearing values', () => {
  const message = 'request failed Authorization: Bearer abc123 token=xyz password="top secret" https://user:pass@example.com';
  const redacted = redactSensitive(message);

  assert.doesNotMatch(redacted, /abc123|xyz|top secret|user:pass/);
  assert.match(redacted, /\[REDACTED\]/);
});
