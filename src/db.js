import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let dbInstance = null;

export function initDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS phrases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      text TEXT NOT NULL,
      raw_text TEXT NOT NULL,
      author TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'web',
      sender_phone TEXT NOT NULL DEFAULT '',
      sender_name TEXT NOT NULL DEFAULT '',
      wa_message_id TEXT UNIQUE,
      is_favorite INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS tags (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE
    );

    CREATE TABLE IF NOT EXISTS phrase_tags (
      phrase_id INTEGER NOT NULL,
      tag_id INTEGER NOT NULL,
      PRIMARY KEY (phrase_id, tag_id),
      FOREIGN KEY (phrase_id) REFERENCES phrases(id) ON DELETE CASCADE,
      FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS webhook_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      direction TEXT NOT NULL,
      summary TEXT NOT NULL,
      payload TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_phrases_created_at ON phrases(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_phrases_favorite ON phrases(is_favorite);
    CREATE INDEX IF NOT EXISTS idx_phrases_source ON phrases(source);
    CREATE INDEX IF NOT EXISTS idx_tags_name ON tags(name);
  `);

  dbInstance = db;
  return db;
}

export function getDb() {
  if (!dbInstance) {
    throw new Error('Database not initialized. Call initDatabase first.');
  }
  return dbInstance;
}

function normalizeTagName(tag) {
  return String(tag || '')
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/\s+/g, '-')
    .slice(0, 40);
}

function hydratePhrases(rows) {
  if (!rows.length) return [];
  const db = getDb();
  const ids = rows.map((r) => r.id);
  const placeholders = ids.map(() => '?').join(',');
  const tagRows = db
    .prepare(
      `SELECT pt.phrase_id, t.name
       FROM phrase_tags pt
       JOIN tags t ON t.id = pt.tag_id
       WHERE pt.phrase_id IN (${placeholders})
       ORDER BY t.name ASC`
    )
    .all(...ids);

  const tagMap = new Map();
  for (const row of tagRows) {
    if (!tagMap.has(row.phrase_id)) tagMap.set(row.phrase_id, []);
    tagMap.get(row.phrase_id).push(row.name);
  }

  return rows.map((row) => ({
    id: row.id,
    text: row.text,
    rawText: row.raw_text,
    author: row.author || '',
    source: row.source,
    senderPhone: row.sender_phone || '',
    senderName: row.sender_name || '',
    waMessageId: row.wa_message_id || null,
    isFavorite: Boolean(row.is_favorite),
    tags: tagMap.get(row.id) || [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }));
}

function syncPhraseTags(phraseId, tags = []) {
  const db = getDb();
  const normalized = [...new Set(tags.map(normalizeTagName).filter(Boolean))];

  db.prepare('DELETE FROM phrase_tags WHERE phrase_id = ?').run(phraseId);

  const insertTag = db.prepare('INSERT OR IGNORE INTO tags (name) VALUES (?)');
  const getTag = db.prepare('SELECT id FROM tags WHERE name = ?');
  const linkTag = db.prepare('INSERT OR IGNORE INTO phrase_tags (phrase_id, tag_id) VALUES (?, ?)');

  for (const name of normalized) {
    insertTag.run(name);
    const tagRow = getTag.get(name);
    if (tagRow) {
      linkTag.run(phraseId, tagRow.id);
    }
  }

  cleanupOrphanTags();
}

function cleanupOrphanTags() {
  const db = getDb();
  db.prepare(
    `DELETE FROM tags
     WHERE id NOT IN (SELECT DISTINCT tag_id FROM phrase_tags)`
  ).run();
}

export function getPhraseById(id) {
  const db = getDb();
  const row = db.prepare('SELECT * FROM phrases WHERE id = ?').get(Number(id));
  if (!row) return null;
  return hydratePhrases([row])[0];
}

export function createPhrase({
  text,
  rawText,
  author = '',
  tags = [],
  source = 'web',
  senderPhone = '',
  senderName = '',
  waMessageId = null,
  isFavorite = false,
}) {
  const db = getDb();
  const cleanText = String(text || '').trim();
  if (!cleanText) {
    throw new Error('O texto da frase não pode estar vazio.');
  }

  if (waMessageId) {
    const existing = db
      .prepare('SELECT * FROM phrases WHERE wa_message_id = ?')
      .get(waMessageId);
    if (existing) {
      return { phrase: hydratePhrases([existing])[0], duplicate: true };
    }
  }

  const nowIso = new Date().toISOString();
  const result = db
    .prepare(
      `INSERT INTO phrases (text, raw_text, author, source, sender_phone, sender_name, wa_message_id, is_favorite, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      cleanText,
      String(rawText || cleanText).trim(),
      String(author || '').trim(),
      source,
      String(senderPhone || '').trim(),
      String(senderName || '').trim(),
      waMessageId || null,
      isFavorite ? 1 : 0,
      nowIso,
      nowIso
    );

  const phraseId = Number(result.lastInsertRowid);
  syncPhraseTags(phraseId, tags);

  return { phrase: getPhraseById(phraseId), duplicate: false };
}

export function listPhrases({
  q = '',
  tag = '',
  favorite = false,
  source = '',
  sort = 'newest',
  limit = 200,
  offset = 0,
} = {}) {
  const db = getDb();
  const conditions = [];
  const params = [];

  if (q && q.trim()) {
    const pattern = `%${q.trim()}%`;
    conditions.push(`(p.text LIKE ? OR p.author LIKE ? OR p.raw_text LIKE ? OR p.sender_name LIKE ?)`);
    params.push(pattern, pattern, pattern, pattern);
  }

  if (tag && tag.trim()) {
    const cleanTag = normalizeTagName(tag);
    conditions.push(
      `EXISTS (
        SELECT 1 FROM phrase_tags pt
        JOIN tags t ON t.id = pt.tag_id
        WHERE pt.phrase_id = p.id AND t.name = ?
      )`
    );
    params.push(cleanTag);
  }

  if (favorite) {
    conditions.push('p.is_favorite = 1');
  }

  if (source && ['whatsapp', 'web', 'simulator'].includes(source)) {
    conditions.push('p.source = ?');
    params.push(source);
  }

  const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';

  let orderClause = 'ORDER BY p.created_at DESC, p.id DESC';
  if (sort === 'oldest') orderClause = 'ORDER BY p.created_at ASC, p.id ASC';
  if (sort === 'random') orderClause = 'ORDER BY RANDOM()';

  const safeLimit = Math.min(Math.max(Number(limit) || 200, 1), 1000);
  const safeOffset = Math.max(Number(offset) || 0, 0);

  const rows = db
    .prepare(
      `SELECT p.* FROM phrases p
       ${whereClause}
       ${orderClause}
       LIMIT ? OFFSET ?`
    )
    .all(...params, safeLimit, safeOffset);

  return hydratePhrases(rows);
}

export function getRandomPhrase({ tag = '' } = {}) {
  const results = listPhrases({ tag, sort: 'random', limit: 1 });
  return results[0] || null;
}

export function updatePhrase(id, patch = {}) {
  const db = getDb();
  const existing = getPhraseById(id);
  if (!existing) return null;

  const nextText = patch.text !== undefined ? String(patch.text).trim() : existing.text;
  if (!nextText) {
    throw new Error('O texto da frase não pode estar vazio.');
  }

  const nextAuthor =
    patch.author !== undefined ? String(patch.author).trim() : existing.author;
  const nextFavorite =
    patch.isFavorite !== undefined ? (patch.isFavorite ? 1 : 0) : existing.isFavorite ? 1 : 0;
  const nowIso = new Date().toISOString();

  db.prepare(
    `UPDATE phrases
     SET text = ?, author = ?, is_favorite = ?, updated_at = ?
     WHERE id = ?`
  ).run(nextText, nextAuthor, nextFavorite, nowIso, Number(id));

  if (Array.isArray(patch.tags)) {
    syncPhraseTags(Number(id), patch.tags);
  }

  return getPhraseById(id);
}

export function deletePhrase(id) {
  const db = getDb();
  const existing = getPhraseById(id);
  if (!existing) return null;
  db.prepare('DELETE FROM phrases WHERE id = ?').run(Number(id));
  cleanupOrphanTags();
  return existing;
}

export function listTags() {
  const db = getDb();
  return db
    .prepare(
      `SELECT t.name, COUNT(pt.phrase_id) AS count
       FROM tags t
       JOIN phrase_tags pt ON pt.tag_id = t.id
       GROUP BY t.id
       ORDER BY count DESC, t.name ASC`
    )
    .all()
    .map((r) => ({ name: r.name, count: Number(r.count) }));
}

export function getStats() {
  const db = getDb();
  const total = db.prepare('SELECT COUNT(*) AS c FROM phrases').get().c;
  const favorites = db.prepare('SELECT COUNT(*) AS c FROM phrases WHERE is_favorite = 1').get().c;
  const whatsapp = db
    .prepare("SELECT COUNT(*) AS c FROM phrases WHERE source IN ('whatsapp', 'simulator')")
    .get().c;
  const web = db.prepare("SELECT COUNT(*) AS c FROM phrases WHERE source = 'web'").get().c;
  const tags = db.prepare('SELECT COUNT(*) AS c FROM tags').get().c;

  const todayPrefix = new Date().toISOString().slice(0, 10);
  const today = db
    .prepare('SELECT COUNT(*) AS c FROM phrases WHERE created_at LIKE ?')
    .get(`${todayPrefix}%`).c;

  return {
    total: Number(total),
    favorites: Number(favorites),
    whatsapp: Number(whatsapp),
    web: Number(web),
    tags: Number(tags),
    today: Number(today),
  };
}

export function addWebhookLog({ direction, summary, payload = '' }) {
  const db = getDb();
  const payloadStr =
    typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);

  db.prepare(
    `INSERT INTO webhook_logs (direction, summary, payload, created_at)
     VALUES (?, ?, ?, ?)`
  ).run(direction, summary, payloadStr.slice(0, 8000), new Date().toISOString());

  // Mantém apenas os 80 registros mais recentes
  db.prepare(
    `DELETE FROM webhook_logs
     WHERE id NOT IN (SELECT id FROM webhook_logs ORDER BY id DESC LIMIT 80)`
  ).run();
}

export function listWebhookLogs(limit = 30) {
  const db = getDb();
  return db
    .prepare('SELECT * FROM webhook_logs ORDER BY id DESC LIMIT ?')
    .all(Math.min(Number(limit) || 30, 80))
    .map((row) => ({
      id: row.id,
      direction: row.direction,
      summary: row.summary,
      payload: row.payload,
      createdAt: row.created_at,
    }));
}
