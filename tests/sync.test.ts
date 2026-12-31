// Migration, outgoing copy, merge, restore and the engine, against real SQLite
// files (node:sqlite). Two "devices" are two database files; `as(device, ...)`
// points the app's platform() at one of them. Run with `npm test`.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setClock } from '../src/core/clock';
import { gear, initSchema, links, settings, trips } from '../src/core/db';
import { setPlatform, type SqlDatabase, type SqlValue } from '../src/core/platform';
import { buildCopy } from '../src/core/sync/copy';
import { createSync, type SyncHost } from '../src/core/sync/engine';
import { mergeCopy, type MergeResult } from '../src/core/sync/merge';
import { liveUids, stampRestore } from '../src/core/sync/restore';
import { ITEM_TABLES } from '../src/core/sync/tables';
import { gearColumns } from '../src/core/gearColumns';
import type { CloudFile, CloudFolder } from '../src/core/cloudFolder';
import { V1_SCHEMA } from './v1-schema';

const dir = process.env.BASSHUB_TEST_DIR as string;
let counter = 0;
const file = (name: string) => path.join(dir, `${++counter}-${name}`);

// ---- plumbing -------------------------------------------------------------

function adapter(p: string): SqlDatabase {
  const db = new DatabaseSync(p);
  return {
    async exec(sql) {
      db.exec(sql);
    },
    async run(sql, params: SqlValue[] = []) {
      const r = db.prepare(sql).run(...params);
      return { changes: Number(r.changes), lastInsertRowid: Number(r.lastInsertRowid) };
    },
    async all<T>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).all(...params) as T[];
    },
    async get<T>(sql: string, params: SqlValue[] = []) {
      return db.prepare(sql).get(...params) as T | undefined;
    },
    async transaction(fn) {
      db.exec('BEGIN');
      try {
        const r = await fn();
        db.exec('COMMIT');
        return r;
      } catch (e) {
        db.exec('ROLLBACK');
        throw e;
      }
    },
    async close() {
      db.close();
    },
  };
}

interface Dev {
  name: string;
  device: 'mac' | 'ipad';
  path: string;
  db: SqlDatabase;
}

const as = async <T>(d: Dev, fn: () => Promise<T>): Promise<T> => {
  setPlatform({ db: d.db, device: d.device, appVersion: 'test', dbPath: d.path });
  return fn();
};

async function device(name: string, kind: 'mac' | 'ipad', from?: string): Promise<Dev> {
  const p = file(`${name}.db`);
  if (from) fs.copyFileSync(from, p);
  const d: Dev = { name, device: kind, path: p, db: adapter(p) };
  await as(d, initSchema);
  return d;
}

/** A version 1 database file (no sync columns), with some items. */
function v1File(fill: (db: DatabaseSync) => void): string {
  const p = file('v1.db');
  const db = new DatabaseSync(p);
  db.exec(V1_SCHEMA);
  db.exec(`CREATE TABLE ask_chats (id TEXT PRIMARY KEY, title TEXT NOT NULL, focus TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
           CREATE TABLE ask_messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, data TEXT, created_at TEXT NOT NULL);`);
  fill(db);
  db.exec('PRAGMA user_version = 1');
  db.close();
  return p;
}

// Time only moves when the app asks, one second per question, so "later" is "after".
let t = Date.UTC(2026, 11, 1);
setClock(() => new Date((t += 1000)));

async function ship(from: Dev, to: Dev, kb = true): Promise<MergeResult> {
  const copy = file(`copy-from-${from.name}.db`);
  await as(from, () => buildCopy(from.db, copy, { deviceId: from.name, name: from.name, device: from.device }));
  return as(to, () =>
    mergeCopy(to.db, copy, { takeKb: (m) => kb && to.device === 'ipad' && m.platform === 'mac' })
  );
}
const both = async (a: Dev, b: Dev) => {
  await ship(a, b);
  await ship(b, a);
};

type Row = Record<string, unknown>;
const strip = (rows: Row[]) =>
  rows
    .map(({ id: _id, image_path: _p, ...rest }) => rest)
    .sort((x, y) => String(x.uid).localeCompare(String(y.uid)));
const view = (d: Dev) =>
  as(d, async () => ({
    gear: strip(await gear.list()),
    trips: strip(await trips.list()),
    links: strip(await links.list()),
  }));
const names = async (d: Dev) => (await view(d)).gear.map((g) => g.model).sort();
const changes = (d: Dev) =>
  d.db.all<{ key: string; value: string }>("SELECT key, value FROM sync_state WHERE key IN ('changes','published')");

async function same(a: Dev, b: Dev, label: string) {
  assert.deepEqual(await view(a), await view(b), `${label}: devices differ`);
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}\n${err instanceof Error ? err.stack : err}`);
    process.exitCode = 1;
  }
}

// ---- tests ----------------------------------------------------------------

console.log('sync');

await test('gear columns are all synced unless local to the device', async () => {
  const synced = new Set<string>(ITEM_TABLES.gear.columns);
  for (const c of gearColumns) assert.ok(c === 'image_path' || synced.has(c), `${c} is not synced`);
  assert.ok(!synced.has('image_path'));
});

await test('migration: v1 database gets uids, fixed old stamps, trip chats by uid; idempotent', async () => {
  const old = v1File((db) => {
    db.exec(`INSERT INTO gear (category, brand, model, created_at) VALUES ('Rods','St. Croix','Victory','2026-01-01 10:00:00'), ('Reels','Shimano','Curado','2026-01-02 10:00:00');
             INSERT INTO trips (location, created_at) VALUES ('Potomac', '2026-02-01 08:00:00');
             INSERT INTO quick_links (title, url, created_at) VALUES ('Tides','https://x.test','2026-03-01 09:00:00');
             INSERT INTO settings (key, value) VALUES ('weather_location','potomac'), ('google_maps_api_key','SECRET');
             INSERT INTO ask_chats VALUES ('c1','About the trip','{"kind":"trip","id":1,"label":"Potomac"}','2026-02-02','2026-02-02',NULL);`);
  });
  const mac = await device('mac', 'mac', old);
  const ipad = await device('ipad', 'ipad', old);
  const g = await as(mac, () => gear.list());
  assert.equal(g.length, 2);
  assert.equal(g.find((x) => x.model === 'Victory')!.uid, 'legacy:gear:1:2026-01-01 10:00:00');
  const macStamp = (await mac.db.get<{ updated_at: string }>('SELECT updated_at FROM gear LIMIT 1'))!.updated_at;
  const ipadStamp = (await ipad.db.get<{ updated_at: string }>('SELECT updated_at FROM gear LIMIT 1'))!.updated_at;
  assert.ok(macStamp > ipadStamp, 'the Mac stamp is later');
  assert.ok(macStamp < '2021', 'and old');
  assert.deepEqual((await mac.db.get<{ user_version: number }>('PRAGMA user_version'))?.user_version, 2);
  const tripUid = (await mac.db.get<{ uid: string }>('SELECT uid FROM trips'))!.uid;
  const chat = await mac.db.get<{ focus: string }>("SELECT focus FROM ask_chats WHERE id = 'c1'");
  assert.deepEqual(JSON.parse(chat!.focus), { kind: 'trip', label: 'Potomac', uid: tripUid });
  const before = JSON.stringify(await mac.db.all('SELECT * FROM gear'));
  await as(mac, initSchema);
  assert.equal(JSON.stringify(await mac.db.all('SELECT * FROM gear')), before, 'second run changes nothing');
  const marks = await changes(mac);
  assert.deepEqual(marks.map((m) => m.value), ['0', '0'], 'migrating is not a change to publish');
});

await test('add, edit and delete on either side reach the other', async () => {
  const a = await device('a1', 'mac');
  const b = await device('b1', 'ipad');
  await as(a, () => gear.add({ category: 'Rods', brand: 'A', model: 'one' }));
  await as(a, () => trips.add({ location: 'Lake', links: ['u'] }));
  await as(a, () => links.add({ title: 'T', url: 'https://t.test' }));
  await both(a, b);
  await same(a, b, 'after add');
  assert.equal((await view(b)).gear.length, 1);

  const bid = (await b.db.get<{ id: number }>('SELECT id FROM gear'))!.id;
  await as(b, () => gear.update(bid, { model: 'two' }));
  await both(a, b);
  await same(a, b, 'after edit on iPad');
  assert.deepEqual(await names(a), ['two']);

  const aid = (await a.db.get<{ id: number }>('SELECT id FROM quick_links'))!.id;
  await as(a, () => links.remove(aid));
  await both(a, b);
  await same(a, b, 'after delete on Mac');
  assert.equal((await view(b)).links.length, 0);
  // and it stays gone
  await both(a, b);
  assert.equal((await view(a)).links.length, 0);
  assert.equal((await view(b)).links.length, 0);
});

await test('both adding while offline keeps both, no duplicates', async () => {
  const a = await device('a2', 'mac');
  const b = await device('b2', 'ipad');
  await as(a, () => gear.add({ category: 'Lures', model: 'from-mac' }));
  await as(b, () => gear.add({ category: 'Lures', model: 'from-ipad' }));
  await as(a, () => trips.add({ location: 'Mac lake' }));
  await as(b, () => trips.add({ location: 'iPad lake' }));
  await both(a, b);
  await same(a, b, 'converged');
  assert.deepEqual(await names(a), ['from-ipad', 'from-mac']);
  assert.equal((await view(a)).trips.length, 2);
});

await test('a delete against an older edit, and an edit against an older delete', async () => {
  const a = await device('a3', 'mac');
  const b = await device('b3', 'ipad');
  await as(a, () => trips.add({ location: 'Doomed' }));
  await as(a, () => trips.add({ location: 'Revived' }));
  await both(a, b);
  const idOf = (d: Dev, loc: string) => d.db.get<{ id: number }>('SELECT id FROM trips WHERE location = ?', [loc]).then((r) => r!.id);
  // iPad edits Doomed, then the Mac deletes it later: gone.
  await as(b, async () => trips.update(await idOf(b, 'Doomed'), { location: 'Doomed (edited)' }));
  await as(a, async () => trips.remove(await idOf(a, 'Doomed')));
  // Mac deletes Revived, then the iPad edits it later: alive, with the edit.
  await as(a, async () => trips.remove(await idOf(a, 'Revived')));
  await as(b, async () => trips.update(await idOf(b, 'Revived'), { location: 'Revived (edited)' }));
  await both(a, b);
  await same(a, b, 'converged');
  assert.deepEqual((await view(a)).trips.map((x) => x.location), ['Revived (edited)']);
});

await test('merging the same copy twice changes nothing, and leaves no mark', async () => {
  const a = await device('a4', 'mac');
  const b = await device('b4', 'ipad');
  await as(a, () => gear.add({ category: 'Rods', model: 'x' }));
  await as(a, () => settings.set('ai_ask_model', '{"m":1}'));
  const first = await ship(a, b);
  assert.equal(first.status, 'merged');
  assert.ok(first.status === 'merged' && first.changed > 0);
  assert.deepEqual((await changes(b)).map((m) => m.value), ['0', '0'], 'a merge on a clean device leaves it clean');
  const dump = JSON.stringify(await b.db.all('SELECT * FROM gear'));
  const second = await ship(a, b);
  assert.ok(second.status === 'merged' && second.changed === 0, 'nothing changed the second time');
  assert.equal(JSON.stringify(await b.db.all('SELECT * FROM gear')), dump);
  // A device with its own pending change keeps its mark through a merge.
  await as(b, () => links.add({ title: 'mine', url: 'u' }));
  const marked = JSON.stringify(await changes(b));
  await as(a, () => gear.add({ category: 'Rods', model: 'y' }));
  await ship(a, b);
  assert.equal(JSON.stringify(await changes(b)), marked, 'the mark is exactly what it was');
  assert.equal(await b.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM gear").then((r) => r!.n), 2);
});

await test('first sync of two databases that share items; the Mac wins the one that differs', async () => {
  const old = v1File((db) => {
    db.exec(`INSERT INTO gear (category, brand, model, created_at) VALUES ('Rods','A','shared-1','2026-01-01 10:00:00'), ('Rods','B','shared-2','2026-01-02 10:00:00');
             INSERT INTO trips (location, created_at) VALUES ('Shared lake', '2026-02-01 08:00:00');
             INSERT INTO quick_links (title, url, created_at) VALUES ('L','https://l.test','2026-03-01 09:00:00');`);
  });
  // The iPad's copy differs on one item and has one of its own; so has the Mac.
  const ipadOld = file('ipad-v1.db');
  fs.copyFileSync(old, ipadOld);
  const raw = new DatabaseSync(ipadOld);
  raw.exec(`UPDATE gear SET model = 'shared-2 IPAD' WHERE id = 2;
            INSERT INTO gear (category, model, created_at) VALUES ('Lures','ipad-only','2026-05-01 10:00:00');`);
  raw.close();
  const macOld = file('mac-v1.db');
  fs.copyFileSync(old, macOld);
  const rawMac = new DatabaseSync(macOld);
  rawMac.exec(`INSERT INTO gear (category, model, created_at) VALUES ('Lures','mac-only','2026-05-02 10:00:00');`);
  rawMac.close();
  const mac = await device('mac5', 'mac', macOld);
  const ipad = await device('ipad5', 'ipad', ipadOld);
  await both(mac, ipad);
  await same(mac, ipad, 'first sync');
  assert.deepEqual(await names(mac), ['ipad-only', 'mac-only', 'shared-1', 'shared-2']);
  assert.equal((await view(mac)).trips.length, 1);
  assert.equal((await view(mac)).links.length, 1);
  // A real edit afterwards beats both legacy stamps.
  const id = (await ipad.db.get<{ id: number }>("SELECT id FROM gear WHERE model = 'shared-1'"))!.id;
  await as(ipad, () => gear.update(id, { model: 'shared-1 edited' }));
  await both(mac, ipad);
  assert.ok((await names(mac)).includes('shared-1 edited'));
});

await test('the Maps key is not in the copy, even after it was deleted', async () => {
  const a = await device('a6', 'mac');
  const key = 'AIzaSyFAKE-KEY-FOR-TEST-0123456789';
  await as(a, () => settings.set('google_maps_api_key', key));
  await as(a, () => settings.set('ai_ask_model', '{"keep":"me"}'));
  await as(a, () => settings.set('theme_mode', 'dark'));
  await a.db.exec("DELETE FROM settings WHERE key = 'theme_mode'");
  const copy = file('keycheck.db');
  await as(a, () => buildCopy(a.db, copy, { deviceId: 'a6', name: 'Mac', device: 'mac' }));
  const bytes = fs.readFileSync(copy);
  assert.ok(!bytes.includes(key), 'the Maps key is in the copy');
  assert.ok(!bytes.includes('google_maps_api_key'), 'the key name is in the copy');
  assert.ok(bytes.includes('ai_ask_model'), 'a shared setting is missing');
  const raw = new DatabaseSync(copy);
  const tables = raw.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all().map((r) => String((r as Row).name));
  assert.ok(!tables.includes('kb_queue') && !tables.includes('kb_inbox'));
  assert.equal((raw.prepare('PRAGMA user_version').get() as Row).user_version, 2);
  raw.close();
});

await test('image_path and local ids survive a merge', async () => {
  const a = await device('a7', 'mac');
  const b = await device('b7', 'ipad');
  await as(b, () => gear.add({ category: 'Rods', model: 'local', image_path: '/Users/x/pic.jpg' }));
  await as(b, () => gear.add({ category: 'Rods', model: 'other' }));
  await ship(b, a);
  await as(a, () => gear.add({ category: 'Rods', model: 'a-own' })); // takes a different local id than iPad's
  const aRow = (await a.db.get<{ id: number }>("SELECT id FROM gear WHERE model = 'local'"))!.id;
  await as(a, () => gear.update(aRow, { model: 'edited on mac', image_path: '/mac/own.jpg' }));
  await ship(a, b);
  const row = await b.db.get<{ id: number; model: string; image_path: string }>("SELECT * FROM gear WHERE uid = (SELECT uid FROM gear WHERE model = 'edited on mac')");
  assert.equal(row!.model, 'edited on mac');
  assert.equal(row!.image_path, '/Users/x/pic.jpg', 'the iPad keeps its own path');
  assert.equal(row!.id, 1, 'and its own number');
  assert.equal((await a.db.get<{ image_path: string }>("SELECT image_path FROM gear WHERE id = ?", [aRow]))!.image_path, '/mac/own.jpg');
});

await test('a copy from a newer version, or a broken file, is skipped', async () => {
  const a = await device('a8', 'mac');
  const b = await device('b8', 'ipad');
  await as(a, () => gear.add({ category: 'Rods', model: 'x' }));
  const copy = file('newer.db');
  await as(a, () => buildCopy(a.db, copy, { deviceId: 'a8', name: 'Mac', device: 'mac' }));
  const raw = new DatabaseSync(copy);
  raw.exec("UPDATE meta SET value = '3' WHERE key = 'schema_version'");
  raw.close();
  const r = await as(b, () => mergeCopy(b.db, copy, { takeKb: () => false }));
  assert.ok(r.status === 'skipped' && r.reason === 'newer-version' && r.version === 3);
  assert.equal((await view(b)).gear.length, 0);
  const junk = file('junk.db');
  fs.writeFileSync(junk, Buffer.alloc(5000, 7));
  const j = await as(b, () => mergeCopy(b.db, junk, { takeKb: () => false }));
  assert.ok(j.status === 'skipped' && j.reason === 'unreadable');
  assert.equal(await b.db.get<{ m: string }>("SELECT value AS m FROM sync_state WHERE key='merging'").then((x) => x!.m), '0');
  // and the database is still usable (nothing left attached or open)
  await as(b, () => gear.add({ category: 'Rods', model: 'fine' }));
});

await test('a failed merge rolls back completely', async () => {
  const a = await device('a9', 'mac');
  const b = await device('b9', 'ipad');
  await as(a, () => gear.add({ category: 'Rods', model: 'x' }));
  const copy = file('broken.db');
  await as(a, () => buildCopy(a.db, copy, { deviceId: 'a9', name: 'Mac', device: 'mac' }));
  const raw = new DatabaseSync(copy);
  raw.exec('ALTER TABLE ask_chats DROP COLUMN focus'); // the merge SQL names it, so it fails midway
  raw.close();
  await assert.rejects(as(b, () => mergeCopy(b.db, copy, { takeKb: () => false })));
  assert.equal((await view(b)).gear.length, 0, 'the gear inserted before the failure is gone');
  assert.equal(await b.db.get<{ m: string }>("SELECT value AS m FROM sync_state WHERE key='merging'").then((x) => x!.m), '0');
  await as(b, () => gear.add({ category: 'Rods', model: 'works after' }));
  assert.equal((await view(b)).gear.length, 1);
});

await test('Knowledge Base goes Mac to iPad as a set, and kb_search stays right', async () => {
  const mac = await device('mac10', 'mac');
  const ipad = await device('ipad10', 'ipad');
  const kb = (n: string) => `
    INSERT INTO kb_sources (id, type, url, title, status) VALUES (7, 'article', 'https://k.test/${n}', 'Source ${n}', 'done');
    INSERT INTO kb_topics (id, name, article) VALUES (3, 'Frogs ${n}', 'Fish the frog over matted weeds');
    INSERT INTO kb_points (id, source_id, text) VALUES (11, 7, 'Pause the frog in the holes');
    INSERT INTO kb_topic_points (topic_id, point_id) VALUES (3, 11);
    INSERT INTO kb_topic_tags (topic_id, tag) VALUES (3, 'topwater');`;
  await mac.db.exec(kb('mac'));
  await mac.db.exec("INSERT INTO kb_queue (kind, title) VALUES ('video', 'secret queue item')");
  // The iPad has an older, different set that the Mac's replaces.
  await ipad.db.exec(kb('old').replace(/\(7,/, '(70,').replace('source_id, text) VALUES (11, 7', 'source_id, text) VALUES (110, 70').replace('(3, 11)', '(3, 110)').replace(/VALUES \(3,/g, 'VALUES (3,'));
  const r = await ship(mac, ipad);
  assert.ok(r.status === 'merged' && r.tookKb);
  const rows = (sql: string) => ipad.db.all<Row>(sql);
  assert.deepEqual((await rows('SELECT id, source_id FROM kb_points')).map((x) => [x.id, x.source_id]), [[11, 7]]);
  assert.deepEqual((await rows('SELECT id, name FROM kb_topics')).map((x) => [x.id, x.name]), [[3, 'Frogs mac']]);
  const total = (await rows('SELECT (SELECT COUNT(*) FROM kb_points) + (SELECT COUNT(*) FROM kb_topics) AS n'))[0].n;
  assert.equal((await rows('SELECT COUNT(*) AS n FROM kb_search'))[0].n, total, 'one search row per point and topic');
  assert.deepEqual((await rows("SELECT rowid FROM kb_search WHERE kb_search MATCH 'frog' ORDER BY rowid")).map((x) => x.rowid), [6 + 1, 22]);
  assert.equal((await rows("SELECT COUNT(*) AS n FROM kb_search WHERE kb_search MATCH 'old'"))[0].n, 0);
  assert.equal((await rows('SELECT COUNT(*) AS n FROM kb_queue'))[0].n, 0, 'the Mac queue stays on the Mac');
  // The iPad's copy never changes the Mac's Knowledge Base.
  await mac.db.exec("UPDATE kb_topics SET name = 'Frogs mac v2' WHERE id = 3");
  const back = await ship(ipad, mac);
  assert.ok(back.status === 'merged' && !back.tookKb);
  assert.equal((await mac.db.get<Row>('SELECT name FROM kb_topics'))!.name, 'Frogs mac v2');
});

await test('restore everywhere: the backup wins on the other device, missing items get markers, a v1 backup works', async () => {
  const a = await device('a11', 'mac');
  const b = await device('b11', 'ipad');
  for (const m of ['keep', 'drop']) await as(a, () => gear.add({ category: 'Rods', model: m }));
  await as(a, () => trips.add({ location: 'Trip kept' }));
  await both(a, b);
  // A backup of today, taken while 'keep' and 'drop' exist. Then more happens.
  const backup = file('backup-v2.db');
  await a.db.exec(`VACUUM INTO '${backup}'`);
  await as(a, () => gear.add({ category: 'Rods', model: 'added after backup' }));
  await both(a, b);
  const idDrop = (await b.db.get<{ id: number }>("SELECT id FROM gear WHERE model='drop'"))!.id;
  await as(b, () => gear.update(idDrop, { model: 'drop, edited on iPad' }));
  await both(a, b);

  const restore = async (d: Dev, from: string) => {
    const before = await as(d, () => liveUids(d.db));
    await d.db.close?.();
    fs.copyFileSync(from, d.path);
    d.db = adapter(d.path);
    await as(d, initSchema);
    await as(d, () => stampRestore(d.db, before, 'restore-1'));
  };
  await restore(a, backup);
  assert.deepEqual(await names(a), ['drop', 'keep']);
  await both(a, b);
  await same(a, b, 'after restore');
  assert.deepEqual(await names(b), ['drop', 'keep'], 'the iPad now matches the backup, edit and all');
  assert.equal((await b.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM gear WHERE deleted_at IS NOT NULL'))!.n, 1, 'one marker');

  // Restoring a version 1 backup: its items win, everything else is marked deleted.
  const v1 = v1File((db) => {
    db.exec(`INSERT INTO gear (category, model, created_at) VALUES ('Reels','legacy-1','2025-01-01 00:00:00'), ('Reels','legacy-2','2025-01-02 00:00:00');
             INSERT INTO trips (location, created_at) VALUES ('Legacy trip','2025-01-03 00:00:00');`);
  });
  await restore(b, v1);
  assert.deepEqual(await names(b), ['legacy-1', 'legacy-2']);
  await both(a, b);
  await same(a, b, 'after the v1 restore');
  assert.deepEqual(await names(a), ['legacy-1', 'legacy-2']);
  assert.deepEqual((await view(a)).trips.map((x) => x.location), ['Legacy trip']);
});

// ---- the engine, over a folder on disk ------------------------------------

function folderOn(root: string): CloudFolder {
  const abs = (p: string) => path.join(root, ...p.split('/'));
  const info = (p: string): CloudFile => {
    const s = fs.statSync(abs(p));
    return { path: p, size: s.size, modified: s.mtimeMs, downloaded: true };
  };
  return {
    async status() {
      return { available: true, path: root };
    },
    async list(d = '') {
      const base = d ? abs(d) : root;
      if (!fs.existsSync(base)) return [];
      return fs.readdirSync(base).map((n) => info(d ? `${d}/${n}` : n));
    },
    async download() {},
    async fetch(p) {
      const out = file('fetched.db');
      fs.copyFileSync(abs(p), out);
      return out;
    },
    async put(p, source) {
      fs.mkdirSync(path.dirname(abs(p)), { recursive: true });
      fs.copyFileSync(source, abs(p));
    },
    async remove(p) {
      fs.rmSync(abs(p), { force: true });
    },
    async watch() {
      return () => {};
    },
  };
}

function hostFor(d: Dev, root: string): SyncHost & { local: Map<string, string> } {
  const local = new Map<string, string>();
  const backups = file(`${d.name}-backups`);
  fs.mkdirSync(backups);
  return {
    local,
    folder: folderOn(root),
    device: d.device,
    async localGet(k) {
      return local.get(k) ?? null;
    },
    async localSet(k, v) {
      local.set(k, v);
    },
    async tempFile(n) {
      return file(n);
    },
    async discard(p) {
      fs.rmSync(p, { force: true });
    },
    async backupDir() {
      return backups;
    },
  };
}

await test('engine: off by default, then on, changes flow, no echo, restore everywhere', async () => {
  const root = file('icloud');
  const mac = await device('mac12', 'mac');
  const ipad = await device('ipad12', 'ipad');
  const hm = hostFor(mac, root);
  const hi = hostFor(ipad, root);
  const em = createSync(hm, { loop: false });
  const ei = createSync(hi, { loop: false });
  await as(mac, () => em.start());
  await as(ipad, () => ei.start());
  await as(mac, () => gear.add({ category: 'Rods', model: 'before sync' }));
  await as(mac, () => em.flush());
  assert.ok(!fs.readdirSync(root).length, 'nothing is written while sync is off');
  assert.equal((await as(mac, () => em.status())).state, 'off');

  await as(mac, () => em.setEnabled(true));
  await as(ipad, () => ei.setEnabled(true));
  await as(mac, () => em.syncNow());
  assert.deepEqual(await names(ipad), ['before sync']);
  assert.ok(fs.readdirSync(hm.local.size ? (await hm.backupDir()) : '.').some((n) => n.startsWith('keep-before-sync')), 'a backup is kept when turning on');

  // A change on the iPad arrives on the Mac, and the Mac does not answer it.
  await as(ipad, () => trips.add({ location: 'Engine lake' }));
  await as(ipad, () => ei.flush());
  const macCopy = path.join(root, `device-${hm.local.get('deviceId')}.db`);
  const macStamp = fs.statSync(macCopy).mtimeMs;
  let notified = 0;
  em.onDataChanged(() => (notified += 1));
  await as(mac, () => em.syncNow());
  assert.equal((await view(mac)).trips.length, 1);
  assert.equal(notified, 1, 'screens are told once');
  assert.equal((await as(mac, () => em.status())).pending, false, 'a merge is not a change to publish');
  await as(mac, () => em.flush());
  assert.equal(fs.statSync(macCopy).mtimeMs, macStamp, 'the Mac wrote nothing new');
  await as(mac, () => em.syncNow());
  assert.equal(notified, 1, 'merging the same copy again tells no one');

  // Copies sit at the top: iCloud renames a folder that two devices both create.
  assert.ok(fs.readdirSync(root).every((n) => /^device-.+\.db$/.test(n)), 'no subfolders');
  // A copy that went missing is written again, even with nothing new to say.
  fs.rmSync(macCopy);
  await as(mac, () => em.syncNow());
  assert.ok(fs.existsSync(macCopy), 'a missing copy is written again');

  // Restore on the Mac: the other device follows.
  const backup = file('engine-backup.db');
  await mac.db.exec(`VACUUM INTO '${backup}'`);
  await as(mac, () => gear.add({ category: 'Rods', model: 'after backup' }));
  await as(mac, () => em.flush());
  await as(ipad, () => ei.syncNow());
  assert.deepEqual(await names(ipad), ['after backup', 'before sync']);
  await as(mac, () =>
    em.restore(async () => {
      await mac.db.close?.();
      fs.copyFileSync(backup, mac.path);
      mac.db = adapter(mac.path);
      setPlatform({ db: mac.db, device: 'mac', appVersion: 't', dbPath: mac.path });
      await initSchema();
    })
  );
  await as(mac, () => em.flush());
  await as(ipad, () => ei.syncNow());
  assert.deepEqual(await names(ipad), ['before sync']);
  assert.ok(fs.readdirSync(await hi.backupDir()).some((n) => n.startsWith('keep-before-restore-elsewhere')), 'the other device keeps a backup of what it had');
  await same(mac, ipad, 'after engine restore');
});

// ---- real copies (npm test -- --real <mac.db> <ipad.db>) ------------------

const at = process.argv.indexOf('--real');
if (at > 0) {
  const [macSrc, ipadSrc] = process.argv.slice(at + 1, at + 3);
  console.log('\nreal copies');
  const mac = await device('real-mac', 'mac', macSrc);
  const ipad = await device('real-ipad', 'ipad', ipadSrc);
  const counts = async (d: Dev) => {
    const v = await view(d);
    return `gear ${v.gear.length}, trips ${v.trips.length}, links ${v.links.length}`;
  };
  console.log(`  migrated   Mac: ${await counts(mac)}   iPad: ${await counts(ipad)}`);
  const uids = async (d: Dev) => new Set((await view(d)).gear.map((g) => g.uid as string));
  const mu = await uids(mac);
  const iu = await uids(ipad);
  console.log(`  gear shared by uid: ${[...mu].filter((u) => iu.has(u)).length}; Mac only ${[...mu].filter((u) => !iu.has(u)).length}; iPad only ${[...iu].filter((u) => !mu.has(u)).length}`);
  const macRows = new Map((await view(mac)).gear.map((g) => [g.uid, g]));
  for (const g of (await view(ipad)).gear) {
    const m = macRows.get(g.uid);
    if (!m) continue;
    const diff = Object.keys(g).filter((k) => k !== 'updated_at' && String(g[k]) !== String(m[k]));
    if (diff.length) console.log(`  differs (Mac wins): ${m.brand} ${m.model} — ${diff.join(', ')}`);
  }
  await both(mac, ipad);
  await same(mac, ipad, 'real first sync');
  console.log(`  after sync Mac: ${await counts(mac)}   iPad: ${await counts(ipad)}`);
  const second = await ship(mac, ipad, false); // the engine skips the Knowledge Base when its revision is unchanged
  console.log(`  merging again changes ${second.status === 'merged' ? second.changed : 'n/a'} rows`);
  const v = await view(mac);
  const key = (parts: unknown[]) => parts.map((p) => String(p ?? '').toLowerCase().replace(/\s+/g, ' ').trim()).join(' | ');
  const dupes = (rows: Row[], pick: (r: Row) => unknown[], label: (r: Row) => string) => {
    const groups = new Map<string, Row[]>();
    for (const r of rows) groups.set(key(pick(r)), [...(groups.get(key(pick(r))) ?? []), r]);
    for (const [, g] of groups) if (g.length > 1) console.log(`  possible duplicate: ${g.map(label).join('  /  ')}`);
  };
  dupes(v.gear, (r) => [r.category, r.brand, r.model], (r) => `${r.brand ?? ''} ${r.model ?? ''} (${r.is_wishlist ? 'wishlist' : 'owned'})`);
  dupes(v.trips, (r) => [r.location, r.start_date], (r) => `${r.location} ${r.start_date ?? ''}`);
  dupes(v.links, (r) => [r.url], (r) => `${r.title}`);
  console.log('  duplicate check done');
}

console.log(`\n${process.exitCode ? 'FAILED' : `all ${passed} passed`}`);
