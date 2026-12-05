const Database = require('better-sqlite3');
const path = require('path');

const db = new Database(path.join(__dirname, 'bot2.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, username TEXT, first_name TEXT,
  persona TEXT DEFAULT 'normal', banned INTEGER DEFAULT 0,
  msgs INTEGER DEFAULT 0, created_at INTEGER
);
CREATE TABLE IF NOT EXISTS groups(
  id INTEGER PRIMARY KEY, title TEXT, username TEXT,
  mode TEXT DEFAULT 'start', enabled INTEGER DEFAULT 1, added_at INTEGER
);
CREATE TABLE IF NOT EXISTS triggers(word TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS history(
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, role TEXT, content TEXT, ts INTEGER
);
CREATE INDEX IF NOT EXISTS idx_hist ON history(chat_id, id);
CREATE TABLE IF NOT EXISTS log(
  id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, name TEXT, text TEXT, ts INTEGER
);
CREATE INDEX IF NOT EXISTS idx_log ON log(chat_id, id);
`);

// нормализация: нижний регистр, ё->е, повторы букв схлопываются ("сууу" -> "су")
const norm = (s) => String(s).toLowerCase().replace(/ё/g, 'е').replace(/(.)\1+/g, '$1');

const DEFAULT_TRIGGERS = ['ai', 'аи', 'бот', 'ботик', 'пидор', 'пидр', 'сука', 'су'];
if (!db.prepare("SELECT 1 FROM settings WHERE key='triggers_init'").get()) {
  const ins = db.prepare('INSERT OR IGNORE INTO triggers(word) VALUES (?)');
  DEFAULT_TRIGGERS.forEach((w) => ins.run(norm(w)));
  db.prepare("INSERT INTO settings(key,value) VALUES('triggers_init','1')").run();
}

const now = () => Math.floor(Date.now() / 1000);

module.exports = {
  norm,
  upsertUser(u) {
    db.prepare(`INSERT INTO users(id,username,first_name,created_at) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET username=excluded.username, first_name=excluded.first_name`)
      .run(u.id, u.username || null, u.first_name || '', now());
  },
  getUser: (id) => db.prepare('SELECT * FROM users WHERE id=?').get(id) || {},
  incMsgs: (id) => db.prepare('UPDATE users SET msgs=msgs+1 WHERE id=?').run(id),
  setPersona: (id, p) => db.prepare('UPDATE users SET persona=? WHERE id=?').run(p, id),
  setBanned: (id, v) => db.prepare('UPDATE users SET banned=? WHERE id=?').run(v ? 1 : 0, id),

  upsertGroup(c) {
    db.prepare(`INSERT INTO groups(id,title,username,added_at) VALUES(?,?,?,?)
      ON CONFLICT(id) DO UPDATE SET title=excluded.title, username=excluded.username`)
      .run(c.id, c.title || '', c.username || null, now());
  },
  getGroup: (id) => db.prepare('SELECT * FROM groups WHERE id=?').get(id) || { mode: 'start', enabled: 1 },
  setGroupMode: (id, m) => db.prepare('UPDATE groups SET mode=? WHERE id=?').run(m, id),
  setGroupEnabled: (id, v) => db.prepare('UPDATE groups SET enabled=? WHERE id=?').run(v ? 1 : 0, id),

  triggers: () => db.prepare('SELECT word FROM triggers ORDER BY word').all().map((r) => r.word),
  addTrigger: (w) => db.prepare('INSERT OR IGNORE INTO triggers(word) VALUES(?)').run(norm(w)),
  delTrigger: (w) => db.prepare('DELETE FROM triggers WHERE word=?').run(norm(w)).changes,

  addHistory(chatId, role, content) {
    db.prepare('INSERT INTO history(chat_id,role,content,ts) VALUES(?,?,?,?)').run(chatId, role, content, now());
    db.prepare(`DELETE FROM history WHERE chat_id=? AND id NOT IN
      (SELECT id FROM history WHERE chat_id=? ORDER BY id DESC LIMIT 60)`).run(chatId, chatId);
  },
  getHistory: (chatId, limit) =>
    db.prepare('SELECT role,content FROM (SELECT * FROM history WHERE chat_id=? ORDER BY id DESC LIMIT ?) ORDER BY id')
      .all(chatId, limit * 2),
  clearHistory: (chatId) => db.prepare('DELETE FROM history WHERE chat_id=?').run(chatId),

  logMsg(chatId, name, text) {
    db.prepare('INSERT INTO log(chat_id,name,text,ts) VALUES(?,?,?,?)').run(chatId, name, text.slice(0, 500), now());
    db.prepare(`DELETE FROM log WHERE chat_id=? AND id NOT IN
      (SELECT id FROM log WHERE chat_id=? ORDER BY id DESC LIMIT 200)`).run(chatId, chatId);
  },
  recentLog: (chatId, n) =>
    db.prepare('SELECT name,text FROM (SELECT * FROM log WHERE chat_id=? ORDER BY id DESC LIMIT ?) ORDER BY id').all(chatId, n),

  stats: () => ({
    users: db.prepare('SELECT COUNT(*) c FROM users').get().c,
    banned: db.prepare('SELECT COUNT(*) c FROM users WHERE banned=1').get().c,
    groups: db.prepare('SELECT COUNT(*) c FROM groups').get().c,
    msgs: db.prepare('SELECT COALESCE(SUM(msgs),0) c FROM users').get().c,
    triggers: db.prepare('SELECT COUNT(*) c FROM triggers').get().c,
  }),
  allUserIds: () => db.prepare('SELECT id FROM users WHERE banned=0').all().map((r) => r.id),
  allGroupIds: () => db.prepare('SELECT id FROM groups WHERE enabled=1').all().map((r) => r.id),
};
