import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

const IDLE = 5 * 60 * 1000;
const NOW = 2_000_000;
let pagePolicy;

test('load the exact idle policy functions embedded in the served page', async () => {
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  const expired=html.match(/function isIdleExpired\([^\n]+/);
  const timeout=html.match(/function idleTimeoutMs\([^\n]+/);
  assert.ok(expired,'inline isIdleExpired function is present');
  assert.ok(timeout,'inline idleTimeoutMs function is present');
  const context={};
  vm.runInNewContext(`${expired[0]}\n${timeout[0]}\nglobalThis.policy={isIdleExpired,idleTimeoutMs}`,context);
  pagePolicy=context.policy;
});

test('session remains active just before the idle deadline and expires at the deadline', () => {
  assert.equal(pagePolicy.isIdleExpired(NOW-IDLE+1,NOW,IDLE),false);
  assert.equal(pagePolicy.isIdleExpired(NOW-IDLE,NOW,IDLE),true);
  assert.equal(pagePolicy.isIdleExpired(NOW-IDLE-1,NOW,IDLE),true);
});

test('restoring a page preserves remaining time instead of restarting the full timer', () => {
  assert.equal(pagePolicy.idleTimeoutMs(NOW-60_000,NOW,IDLE),IDLE-60_000);
  assert.equal(pagePolicy.idleTimeoutMs(NOW-IDLE,NOW,IDLE),0);
});

test('invalid timestamps and large future clock shifts fail closed', () => {
  assert.equal(pagePolicy.isIdleExpired(Number.NaN,NOW,IDLE),true);
  assert.equal(pagePolicy.isIdleExpired(0,NOW,IDLE),true);
  assert.equal(pagePolicy.isIdleExpired(NOW+30_001,NOW,IDLE),true);
  assert.equal(pagePolicy.isIdleExpired(NOW+30_000,NOW,IDLE),false);
});

test('page bootstrap checks persisted activity before restoring the cookie session and fails closed', async () => {
  const html=await readFile(new URL('../index.html',import.meta.url),'utf8');
  assert.match(html,/<script>\s*function isIdleExpired/);
  assert.doesNotMatch(html,/<script type="module">|import \{ isIdleExpired/);
  assert.match(html,/<div class="auth-screen" id="authScreen">/);
  assert.match(html,/<main class="shell" id="appShell" hidden>/);
  assert.match(html,/localStorage\.setItem\(LAST_ACTIVITY_KEY,String\(now\)\)/);
  assert.match(html,/if\(!locked&&hasActivityStamp&&isIdleExpired\(lastActivity,Date\.now\(\),IDLE_LOCK_MS\)\)/);
  assert.match(html,/if\(!hasActivityStamp\)\{await api\('\/logout'/);
  assert.match(html,/await showApp\(me\.username,\{restoreSession:true\}\)/);
  assert.match(html,/render\(\);\$\('#appShell'\)\.hidden=false;\$\('#authScreen'\)\.hidden=true/);
});
