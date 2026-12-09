export const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT
  );`,

  `CREATE TABLE IF NOT EXISTS roles (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    color TEXT DEFAULT '#8b95a5',
    icon TEXT DEFAULT '',
    priority INTEGER DEFAULT 0,
    is_system INTEGER DEFAULT 0,
    is_staff INTEGER DEFAULT 0,
    perms TEXT DEFAULT '[]',
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL UNIQUE,
    username_lower TEXT NOT NULL UNIQUE,
    email TEXT,
    password_hash TEXT NOT NULL,
    role_id INTEGER REFERENCES roles(id) ON DELETE SET NULL,
    secondary_roles TEXT DEFAULT '[]',
    is_superadmin INTEGER DEFAULT 0,
    is_banned INTEGER DEFAULT 0,
    ban_reason TEXT,
    ban_until TEXT,
    banned_by INTEGER,
    is_muted INTEGER DEFAULT 0,
    mute_reason TEXT,
    mute_until TEXT,
    warnings INTEGER DEFAULT 0,
    avatar_color TEXT DEFAULT '#3b82f6',
    signature TEXT DEFAULT '',
    bio TEXT DEFAULT '',
    posts_count INTEGER DEFAULT 0,
    reputation INTEGER DEFAULT 0,
    last_ip TEXT,
    last_seen TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS sessions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    ip TEXT,
    user_agent TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    expires_at TEXT NOT NULL,
    FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
  );`,

  `CREATE TABLE IF NOT EXISTS categories (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    slug TEXT NOT NULL UNIQUE,
    description TEXT DEFAULT '',
    icon TEXT DEFAULT '💬',
    color TEXT DEFAULT '#3b82f6',
    position INTEGER DEFAULT 0,
    parent_id INTEGER REFERENCES categories(id) ON DELETE SET NULL,
    is_private INTEGER DEFAULT 0,
    min_role_priority INTEGER DEFAULT 0,
    is_archived INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS prefixes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    color TEXT DEFAULT '#3b82f6',
    text_color TEXT DEFAULT '#ffffff',
    group_name TEXT DEFAULT '',
    category_id INTEGER,
    position INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS topics (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    category_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    prefix_id INTEGER,
    title TEXT NOT NULL,
    slug TEXT NOT NULL,
    body TEXT NOT NULL,
    is_pinned INTEGER DEFAULT 0,
    is_featured INTEGER DEFAULT 0,
    is_closed INTEGER DEFAULT 0,
    is_deleted INTEGER DEFAULT 0,
    is_approved INTEGER DEFAULT 1,
    views INTEGER DEFAULT 0,
    replies_count INTEGER DEFAULT 0,
    last_reply_at TEXT,
    last_reply_user_id INTEGER,
    edited_at TEXT,
    edited_by INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY(category_id) REFERENCES categories(id) ON DELETE SET NULL,
    FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE CASCADE
  );`,

  `CREATE TABLE IF NOT EXISTS posts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    topic_id INTEGER NOT NULL,
    author_id INTEGER NOT NULL,
    body TEXT NOT NULL,
    is_deleted INTEGER DEFAULT 0,
    edited_at TEXT,
    edited_by INTEGER,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY(topic_id) REFERENCES topics(id) ON DELETE CASCADE,
    FOREIGN KEY(author_id) REFERENCES users(id) ON DELETE CASCADE
  );`,

  `CREATE TABLE IF NOT EXISTS bans (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    moderator_id INTEGER,
    reason TEXT DEFAULT '',
    until TEXT,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS warnings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    moderator_id INTEGER,
    reason TEXT DEFAULT '',
    points INTEGER DEFAULT 1,
    is_active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS user_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    author_id INTEGER,
    text TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS reports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    reporter_id INTEGER,
    target_type TEXT NOT NULL,
    target_id INTEGER NOT NULL,
    reason TEXT NOT NULL,
    status TEXT DEFAULT 'open',
    handled_by INTEGER,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_id INTEGER,
    action TEXT NOT NULL,
    details TEXT DEFAULT '',
    ip TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    type TEXT DEFAULT 'info',
    text TEXT NOT NULL,
    link TEXT,
    is_read INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now'))
  );`,

  `CREATE INDEX IF NOT EXISTS idx_topics_cat ON topics(category_id, is_deleted, is_pinned DESC, last_reply_at DESC);`,
  `CREATE INDEX IF NOT EXISTS idx_categories_parent ON categories(parent_id);`,
  `CREATE INDEX IF NOT EXISTS idx_posts_topic ON posts(topic_id, is_deleted);`,
  `CREATE INDEX IF NOT EXISTS idx_sessions_token ON sessions(token_hash);`,
  `CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read);`,
];
