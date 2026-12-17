import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { JournalController } from '../src/domain/journal-controller.ts';
import { installUpdate } from '../src/domain/update-install.ts';

const schema = readFileSync(new URL('../src-tauri/migrations/0001_initial.sql', import.meta.url), 'utf8');

// Exercise the real editor coordinator against a disposable SQLite adapter.
// Native install, migration, backup and reopen are covered in updates.rs.
test('UPD-09: failed writes preserve the pending edit, retry persists it before handoff', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'terminal-upd09-'));
  const path = join(dir, 'journal.sqlite3');
  let db = new DatabaseSync(path);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(schema);
  db.exec('PRAGMA journal_mode=WAL');
  const id = crypto.randomUUID();
  db.prepare('INSERT INTO entries VALUES (?, 1, ?, 1, ?, 1, 100, 100)')
    .run(id, 'Tala', JSON.stringify({ type: 'doc', content: [{ type: 'paragraph' }] }));
  db.exec('UPDATE entry_sequence SET next_number=2');
  const read = () => {
    const row = db.prepare('SELECT * FROM entries WHERE id=?').get(id);
    return { ...row, content: JSON.parse(row.content) };
  };
  const controller = new JournalController({
    last: async () => read(),
    list: async () => [read()],
    async save(draft) {
      const result = db.prepare('UPDATE entries SET content=?, revision=revision+1, updated_at=101 WHERE id=? AND revision=?')
        .run(JSON.stringify(draft.content), draft.id, draft.revision);
      assert.equal(result.changes, 1);
      return read();
    },
  });
  await controller.initialize();
  const content = { type: 'doc', content: [{ type: 'paragraph', content: [
    { type: 'text', text: 'Huling salita — 最後 ✨', marks: [{ type: 'bold' }] },
  ] }] };
  const expected = { ...read(), content, updated_at: 101, revision: 2 };
  let installs = 0;
  const preferences = JSON.stringify({ font: 'literata', font_size: 19, writing_width: 640, line_spacing: 180 });
  const check = () => {
    assert.deepEqual(read(), expected);
    assert.equal(db.prepare('SELECT value FROM settings WHERE key=?').get('preferences').value, preferences);
  };
  const steps = {
    controller,
    finishComposition: async () => {},
    async drainPreferences() {
      db.prepare('INSERT INTO settings VALUES (?, ?)').run('preferences', preferences);
    },
    async install() {
      installs++;
      check();
      return { status: 'restarting', version: '2.1.0' };
    },
  };
  db.exec('PRAGMA query_only=ON');
  controller.edit({ content });
  assert.equal((await installUpdate(steps)).reason, 'save');
  assert.equal(installs, 0);
  assert.equal(controller.snapshot().busy, false);
  assert.deepEqual(controller.snapshot().draft.content, content);
  db.exec('PRAGMA query_only=OFF');
  assert.equal((await installUpdate(steps)).status, 'restarting');
  assert.equal(installs, 1);
  db.close();
  db = new DatabaseSync(path, { readOnly: true });
  check();
  assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
});
