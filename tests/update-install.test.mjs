import test from 'node:test';
import assert from 'node:assert/strict';
import { JournalController } from '../src/domain/journal-controller.ts';
import { installUpdate } from '../src/domain/update-install.ts';

// Synthetic in-memory journal, as in autosave.test.mjs.
function fixture() {
  const rows = new Map(); let number = 0; const writes = [];
  const repo = { last: async () => null, list: async () => [...rows.values()], select: async id => rows.get(id) ?? null, delete: async id => { rows.delete(id); },
    save: async d => { writes.push({ ...d }); const old = rows.get(d.id); const e = { ...d, revision: (old?.revision ?? 0) + 1, entry_number: old?.entry_number ?? ++number, created_at: 1, updated_at: 1 }; rows.set(d.id, e); return e; } };
  return { repo, rows, writes };
}
const restarting = { status: 'restarting', version: '2.1.0' };
function steps(controller, overrides = {}) {
  const calls = [];
  return { calls, steps: {
    controller,
    finishComposition: async () => { calls.push('composition'); },
    drainPreferences: async () => { calls.push('preferences'); },
    install: async () => { calls.push('install'); return restarting; },
    ...overrides,
  } };
}

test('a keystroke inside the 400 ms debounce is saved before handoff', async () => {
  const { repo, rows } = fixture();
  const c = new JournalController(repo, 400); await c.initialize();
  c.edit({ title: 'Typed just now' });
  const { steps: s, calls } = steps(c, { install: async () => {
    calls.push('install');
    assert.equal([...rows.values()][0].title, 'Typed just now');
    assert.equal(c.snapshot().status, 'Saved');
    return restarting;
  } });
  assert.deepEqual(await installUpdate(s), restarting);
  assert.deepEqual(calls, ['composition', 'preferences', 'install']);
  // Handed off: editing stays suspended while the app restarts.
  assert.equal(c.snapshot().busy, true); assert.equal(c.installing, true);
  c.edit({ title: 'Too late' }); assert.equal(c.snapshot().draft.title, 'Typed just now');
});

test('a failed write prevents handoff, keeps the draft editable, and retry works', async () => {
  const { repo } = fixture(); const save = repo.save;
  repo.save = async () => { throw new Error('Synthetic disk error'); };
  const c = new JournalController(repo, 400); await c.initialize();
  c.edit({ title: 'Keep this' });
  const { steps: s, calls } = steps(c);
  const result = await installUpdate(s);
  assert.equal(result.status, 'failed'); assert.equal(result.reason, 'save');
  assert.ok(!calls.includes('install'));
  assert.equal(c.snapshot().draft.title, 'Keep this'); assert.equal(c.snapshot().status, 'Save failed');
  assert.equal(c.snapshot().busy, false); assert.equal(c.installing, false);
  c.edit({ title: 'Keep this too' }); assert.equal(c.snapshot().draft.title, 'Keep this too');
  repo.save = save;
  assert.deepEqual(await installUpdate(steps(c).steps), restarting);
});

test('database contention reported by the native side resumes editing, and retry works', async () => {
  const { repo } = fixture();
  const c = new JournalController(repo, 400); await c.initialize();
  c.edit({ title: 'Draft' });
  let attempts = 0;
  const { steps: s } = steps(c, { install: async () => (++attempts === 1
    ? { status: 'failed', reason: 'journal', detail: 'Another program is using the journal.' }
    : restarting) });
  assert.equal((await installUpdate(s)).reason, 'journal');
  assert.equal(c.snapshot().busy, false); assert.equal(c.installing, false);
  c.edit({ title: 'Draft, continued' }); assert.equal(c.snapshot().draft.title, 'Draft, continued');
  assert.deepEqual(await installUpdate(s), restarting);
});

test('unsaved preferences or an installer error prevent or end the attempt without a stuck busy state', async () => {
  const { repo } = fixture();
  const c = new JournalController(repo, 400); await c.initialize();
  const { steps: s, calls } = steps(c, { drainPreferences: async () => { throw new Error('Synthetic settings error'); } });
  const result = await installUpdate(s);
  assert.equal(result.reason, 'settings'); assert.ok(!calls.includes('install'));
  assert.equal(c.snapshot().busy, false);
  const thrown = await installUpdate(steps(c, { install: async () => { throw new Error('IPC lost'); } }).steps);
  assert.equal(thrown.reason, 'install'); assert.equal(c.snapshot().busy, false); assert.equal(c.installing, false);
  for (const status of ['busy', 'nothingToInstall']) {
    assert.equal((await installUpdate(steps(c, { install: async () => ({ status }) }).steps)).status, status);
    assert.equal(c.snapshot().busy, false);
  }
});

test('navigation, restore and a second install wait while an install is prepared', async () => {
  const { repo } = fixture();
  const c = new JournalController(repo, 400); await c.initialize();
  let release; const gate = new Promise(resolve => { release = resolve; });
  const first = installUpdate(steps(c, { install: async () => { await gate; return { status: 'failed', reason: 'install', detail: 'x' }; } }).steps);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(c.installing, true);
  const id = c.snapshot().draft.id;
  await c.switchTo(null); assert.equal(c.snapshot().draft.id, id);
  await assert.rejects(c.replaceJournal(async () => 'restored'));
  assert.equal((await installUpdate(steps(c).steps)).reason, 'save');
  release(); await first;
  assert.equal(c.snapshot().busy, false);
});

test('the post-restart notice says what happened, with next steps, and nothing when there is nothing to say', async () => {
  const { describeOutcome } = await import('../src/domain/update-install.ts');
  assert.equal(describeOutcome({ status: 'none' }), null);
  assert.match(describeOutcome({ status: 'installed', version: '2.1.0' }), /2\.1\.0 is installed/);
  const failed = describeOutcome({ status: 'notInstalled', version: '2.1.0', currentVersion: '2.0.1' });
  assert.match(failed, /did not finish/); assert.match(failed, /2\.0\.1 is still installed/);
  assert.match(failed, /journal and backups are unchanged/); assert.match(failed, /Check for updates again|download 2\.1\.0 by hand/);
});
