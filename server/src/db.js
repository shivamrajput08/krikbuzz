import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function createDatabase(dbPath) {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS matches (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      format TEXT NOT NULL DEFAULT 'T5',
      total_overs INTEGER NOT NULL DEFAULT 5,
      team1_name TEXT NOT NULL,
      team1_short TEXT NOT NULL,
      team1_players TEXT NOT NULL,
      team2_name TEXT NOT NULL,
      team2_short TEXT NOT NULL,
      team2_players TEXT NOT NULL,
      venue TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'live' CHECK (status IN ('live', 'innings_break', 'completed', 'scheduled')),
      is_demo INTEGER NOT NULL DEFAULT 0,
      current_edition INTEGER NOT NULL DEFAULT 1,
      current_innings INTEGER NOT NULL DEFAULT 1,
      target INTEGER,
      winner TEXT,
      result_text TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS balls (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      edition INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      ball_in_over INTEGER NOT NULL,
      legal_ball_num INTEGER NOT NULL,
      is_legal INTEGER NOT NULL DEFAULT 1,
      batter TEXT NOT NULL,
      non_striker TEXT NOT NULL,
      bowler TEXT NOT NULL,
      runs_off_bat INTEGER NOT NULL DEFAULT 0,
      extras INTEGER NOT NULL DEFAULT 0,
      extra_type TEXT,
      total_runs INTEGER NOT NULL DEFAULT 0,
      is_wicket INTEGER NOT NULL DEFAULT 0,
      wicket_type TEXT,
      dismissed_batter TEXT,
      label TEXT NOT NULL,
      commentary TEXT,
      commentary_provider TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
    CREATE INDEX IF NOT EXISTS idx_balls_match_edition ON balls(match_id, edition, innings, over_num, seq);

    CREATE TABLE IF NOT EXISTS predictions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      edition INTEGER NOT NULL,
      user_id INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      over_num INTEGER NOT NULL,
      bucket TEXT NOT NULL CHECK (bucket IN ('0-5', '6-10', '11+')),
      actual_runs INTEGER,
      actual_bucket TEXT,
      points INTEGER,
      scored INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(match_id, edition, user_id, innings, over_num),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_predictions_lookup ON predictions(match_id, edition, innings, over_num, scored);
    CREATE INDEX IF NOT EXISTS idx_predictions_user ON predictions(match_id, user_id);

    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      user_id INTEGER NOT NULL,
      user_name TEXT NOT NULL,
      user_role TEXT NOT NULL,
      text TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE,
      FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_chat_match_id ON chat_messages(match_id, id DESC);

    CREATE TABLE IF NOT EXISTS innings_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      match_id TEXT NOT NULL,
      edition INTEGER NOT NULL,
      innings INTEGER NOT NULL,
      batting_team TEXT NOT NULL,
      runs INTEGER NOT NULL,
      wickets INTEGER NOT NULL,
      overs TEXT NOT NULL,
      summary TEXT NOT NULL,
      highlights_json TEXT NOT NULL,
      provider TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(match_id, edition, innings),
      FOREIGN KEY (match_id) REFERENCES matches(id) ON DELETE CASCADE
    );
  `);

  return db;
}

export function withTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}
