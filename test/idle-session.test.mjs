import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { isIdleExpired, idleTimeoutMs } from '../idle-session.js';

const IDLE = 5 * 60 * 1000;
const NOW = 2_000_000;

test('session remains active just before the idle deadline and expires at the deadline', () => {
  assert.equal(isIdleExpired(NOW - IDLE + 1, NOW, IDLE), false);
  assert.equal(isIdleExpired(NOW - IDLE, NOW, IDLE), true);
  assert.equal(isIdleExpired(NOW - IDLE - 1, NOW, IDLE), true);
});

test('restoring a page preserves remaining time instead of restarting the full timer', () => {
  assert.equal(idleTimeoutMs(NOW - 60_000, NOW, IDLE), IDLE - 60_000);
  assert.equal(idleTimeoutMs(NOW - IDLE, NOW, IDLE), 0);
});

test('invalid timestamps and large future clock shifts fail closed', () => {
  assert.equal(isIdleExpired(Number.NaN, NOW, IDLE), true);
  assert.equal(isIdleExpired(0, NOW, IDLE), true);
  assert.equal(isIdleExpired(NOW + 30_001, NOW, IDLE), true);
  assert.equal(isIdleExpired(NOW + 30_000, NOW, IDLE), false);
});

test('page bootstrap checks persisted activity before restoring the cookie session', async () => {
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  assert.match(html,/<script type="module">\s*import \{ isIdleExpired, idleTimeoutMs \}/);
  assert.match(html,/localStorage\.setItem\(LAST_ACTIVITY_KEY,String\(now\)\)/);
  assert.match(html,/if\(!locked&&hasActivityStamp&&isIdleExpired\(lastActivity,Date\.now\(\),IDLE_LOCK_MS\)\)/);
  assert.match(html,/if\(!hasActivityStamp\)\{await api\('\/logout'/);
  assert.match(html,/await showApp\(me\.username,\{restoreSession:true\}\)/);
  assert.match(html,/if\(restoreSession\)\{try\{lastActivityAt=Number\(localStorage\.getItem\(LAST_ACTIVITY_KEY\)\)/);
});
