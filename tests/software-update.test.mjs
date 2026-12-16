import test from 'node:test';
import assert from 'node:assert/strict';
import { UpdateController } from '../src/domain/software-update.ts';

// A synthetic stand-in for the native updater commands; no network is involved.
function native(overrides = {}) {
  const calls = [];
  const n = {
    calls,
    version: async () => { calls.push('version'); return '2.0.1'; },
    check: async () => { calls.push('check'); return { status: 'available', currentVersion: '2.0.1', version: '2.1.0', date: null, notes: 'Synthetic notes <b>stay text</b>' }; },
    download: async onEvent => { calls.push('download'); onEvent({ event: 'progress', downloaded: 50, total: 100 }); onEvent({ event: 'finished' }); return { status: 'verified', version: '2.1.0' }; },
    install: async () => { calls.push('install'); return { status: 'restarting', version: '2.1.0' }; },
    outcome: async () => ({ status: 'none' }),
    ...overrides,
  };
  return n;
}
const journal = () => ({ prepareInstall: async () => {}, resume: () => {} });
const steps = () => ({ controller: journal(), finishComposition: async () => {}, drainPreferences: async () => {} });

test('check, download and install are separate steps the person starts', async () => {
  const n = native(); const u = new UpdateController(n);
  assert.equal(u.snapshot().phase.kind, 'idle'); assert.deepEqual(n.calls, []);
  await u.install(steps()); assert.deepEqual(n.calls, [], 'nothing installs before a verified download');
  await u.check();
  assert.deepEqual(u.snapshot().phase, { kind: 'available', version: '2.1.0', date: null, notes: 'Synthetic notes <b>stay text</b>' });
  assert.equal(u.snapshot().installed, '2.0.1');
  await u.download(); assert.deepEqual(u.snapshot().phase, { kind: 'ready', version: '2.1.0', notes: 'Synthetic notes <b>stay text</b>' });
  await u.install(steps()); assert.equal(u.snapshot().phase.kind, 'installing');
  assert.deepEqual(n.calls, ['check', 'download', 'install']);
});

test('progress is kept while downloading and a second request does nothing', async () => {
  let release; const gate = new Promise(resolve => { release = resolve; });
  const n = native({ download: async onEvent => { n.calls.push('download'); onEvent({ event: 'progress', downloaded: 30, total: 120 }); await gate; return { status: 'verified', version: '2.1.0' }; } });
  const u = new UpdateController(n); await u.check();
  const first = u.download();
  assert.deepEqual(u.snapshot().phase, { kind: 'downloading', version: '2.1.0', downloaded: 30, total: 120 });
  await u.download(); await u.check();
  assert.deepEqual(n.calls, ['check', 'download']);
  release(); await first; assert.equal(u.snapshot().phase.kind, 'ready');
});

test('network, signature, save and installer failures have distinct messages and the right retry', async () => {
  const offline = new UpdateController(native({ check: async () => ({ status: 'failed', reason: 'offline', detail: 'x' }) }));
  await offline.check(); assert.match(offline.snapshot().phase.message, /could not reach/); assert.equal(offline.snapshot().phase.retry, 'check');

  const signature = new UpdateController(native({ download: async () => ({ status: 'failed', reason: 'verification', detail: 'x' }) }));
  await signature.check(); await signature.download();
  assert.match(signature.snapshot().phase.message, /signature check/); assert.equal(signature.snapshot().phase.retry, 'download');
  await signature.download(); assert.equal(signature.snapshot().phase.kind, 'failed', 'retry downloads again');

  let attempt = 0;
  const installer = new UpdateController(native({ install: async () => (++attempt === 1 ? { status: 'failed', reason: 'install', detail: 'refused' } : { status: 'restarting', version: '2.1.0' }) }));
  await installer.check(); await installer.download(); await installer.install(steps());
  assert.match(installer.snapshot().phase.message, /installer did not start/); assert.equal(installer.snapshot().phase.retry, 'install');
  await installer.install(steps()); assert.equal(installer.snapshot().phase.kind, 'installing');

  const save = new UpdateController(native());
  await save.check(); await save.download();
  await save.install({ ...steps(), controller: { prepareInstall: async () => { throw new Error('Synthetic disk error'); }, resume: () => {} } });
  assert.match(save.snapshot().phase.message, /writing could not be saved.*Synthetic disk error/);

  const manual = new UpdateController(native({ check: async () => ({ status: 'manual', target: 'linux-x86_64' }) }));
  await manual.check(); assert.equal(manual.snapshot().phase.kind, 'manual');
});

test('the result after a restart is kept for the section', async () => {
  const u = new UpdateController(native({ outcome: async () => ({ status: 'installed', version: '2.1.0' }) }));
  assert.match(await u.reportOutcome(), /2\.1\.0 is installed/);
  assert.match(u.snapshot().result, /2\.1\.0 is installed/);
});
