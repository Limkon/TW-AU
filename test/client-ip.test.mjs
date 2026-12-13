import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveClientIp } from '../client-ip.js';

test('untrusted peers cannot spoof the rate-limit client IP', () => {
  assert.equal(resolveClientIp('203.0.113.9', '198.51.100.4', '127.0.0.1'), '203.0.113.9');
});

test('trusted proxy uses the rightmost valid forwarded address', () => {
  assert.equal(resolveClientIp('::ffff:127.0.0.1', '198.51.100.4, 192.0.2.8', '127.0.0.1'), '192.0.2.8');
});

test('invalid forwarded values fall back to the socket peer', () => {
  assert.equal(resolveClientIp('127.0.0.1', 'not-an-ip', '127.0.0.1'), '127.0.0.1');
});
