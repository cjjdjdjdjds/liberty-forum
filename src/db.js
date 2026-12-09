import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import {
  config,
  resolvedUrl,
  tursoConfigured,
  useLocalFallback,
  localDbUrl,
  dbDiagnostics,
} from './config.js';
import { SCHEMA } from './schema.js';
import { hashPassword } from './security.js';
import { DEFAULT_USER_PERMS, PERMISSION_KEYS } from './permissions.js';

let client;
export let dbMode = 'remote';
export let activeUrl = resolvedUrl;

export class DbUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DbUnavailableError';
    this.code = 'DB_UNAVAILABLE';
  }
}

function makeClient(url) {
  if (!url) return null;
  activeUrl = url;
  dbMode = url.startsWith('file:') ? 'local' : 'turso';
  client = createClient(url.startsWith('file:') ? { url } : { url, authToken: config.token });
  return client;
}

export function getClient() {
  if (!client) {
    makeClient(resolvedUrl);
    if (!client) throw new DbUnavailableError('База данных не настроена (URL/TOKEN в .env)');
  }
  return client;
}

/**
 * Turso не отвечает. Уходим на локальный файл ТОЛЬКО если это явно разрешено
 * (ALLOW_LOCAL_FALLBACK=1), иначе честно говорим, что база недоступна.
 */
async function switchToLocal(err) {
  if (!tursoConfigured || dbMode === 'local') throw err;
  const allowed = useLocalFallback(String(err.message || ''));
  if (!allowed) {
    console.error('[db] Turso недоступен и локальный фолбэк запрещён:', String(err.message).slice(0, 160));
    throw new DbUnavailableError(
      'Нет соединения с Turso. Проверьте URL и TOKEN в .env и доступ к *.turso.io из этой среды.',
    );
  }
  console.warn('[db] Turso недоступен, переключаюсь на локальную базу:', String(err.message).slice(0, 120));
  client = null;
  makeClient(localDbUrl);
  readyPromise = init();
  await readyPromise;
}

let readyPromise;

export async function ready() {
  if (!readyPromise) readyPromise = init();
  return readyPromise;
}

export class ForeignKeyError extends Error {
  constructor(message = 'Связанная запись не найдена или уже удалена') {
    super(message);
    this.name = 'ForeignKeyError';
    this.code = 'FK';
  }
}

function isNetworkError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    msg.includes('fetch failed') ||
    msg.includes('network') ||
    msg.includes('econnrefused') ||
    msg.includes('enotfound') ||
    msg.includes('timeout') ||
    msg.includes('ssl') ||
    msg.includes('other side closed') ||
    msg.includes('unable to connect')
  );
}

function wrapFk(err) {
  const msg = String(err?.message || '');
  if (msg.includes('FOREIGN KEY constraint failed')) return new ForeignKeyError();
  return err;
}

export const all = async (sql, args = []) => {
  try {
    return (await getClient().execute({ sql, args })).rows;
  } catch (err) {
    if (isNetworkError(err)) {
      await switchToLocal(err);
      return (await getClient().execute({ sql, args })).rows;
    }
    throw wrapFk(err);
  }
};
export const get = async (sql, args = []) => (await all(sql, args))[0] || null;
export const run = async (sql, args = []) => {
  try {
    return await getClient().execute({ sql, args });
  } catch (err) {
    if (isNetworkError(err)) {
      await switchToLocal(err);
      return getClient().execute({ sql, args });
    }
    throw wrapFk(err);
  }
};
export const lastId = async (res) => Number(res.lastInsertRowid);

export async function batch(statements) {
  return getClient().batch(statements, 'write');
}

async function migrate() {
  // Догоняем схему для баз, созданных ранними версиями
  const catCols = await all('PRAGMA table_info(categories)').catch(() => []);
  if (catCols.length && !catCols.some((c) => c.name === 'parent_id')) {
    backupLocalDb(resolvedUrl);
    await run('ALTER TABLE categories ADD COLUMN parent_id INTEGER').catch(() => {});
  }
}

/** Копия локальной базы перед изменением схемы (страховка от потери данных). */
function backupLocalDb(url) {
  if (!url.startsWith('file:')) return null;
  const file = url.replace(/^file:/, '');
  if (!fs.existsSync(file)) return null;
  try {
    const dir = path.join(path.dirname(file), 'backups');
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const dest = path.join(dir, `forum-${stamp}.db`);
    fs.copyFileSync(file, dest);
    const keep = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.db'))
      .sort()
      .slice(-20); // держим 20 последних копий
    for (const f of fs.readdirSync(dir)) {
      if (f.endsWith('.db') && !keep.includes(f)) fs.unlinkSync(path.join(dir, f));
    }
    console.log(`  ↳ бэкап базы: data/backups/${path.basename(dest)}`);
    return dest;
  } catch (e) {
    console.warn('[backup]', e.message);
    return null;
  }
}

/** Последняя ошибка инициализации БД (для /health и страницы-заглушки) */
export const dbState = { ready: false, initError: null };

async function init() {
  const diag = dbDiagnostics();
  if (!resolvedUrl) {
    dbState.ready = false;
    dbState.initError =
      diag.placeholder
        ? 'URL/TOKEN не заполнены (или остались заглушки из .env.example)'
        : 'База не сконфигурирована';
    console.warn('[db] База не настроена:', dbState.initError, JSON.stringify(diag));
    return;
  }
  console.log('[db] источник:', diag.source, '· url:', diag.url, '· token:', diag.tokenPresent ? `есть (${diag.tokenLength} симв.)` : 'НЕТ');
  if (diag.source === 'turso') {
    if (!diag.urlLooksRight) {
      console.warn('[db] URL выглядит подозрительно — ожидается libsql://<db>-<org>.turso.io');
    }
    if (diag.tokenPresent && !diag.tokenLooksLikeJwt) {
      console.warn('[db] TOKEN не похож на JWT из Turso — проверьте, что скопирован именно токен базы');
    }
  }

  // Проверяем доступность базы — но ПАДАТЬ не даём: покажем страницу и /health.
  try {
    await getClient().execute('SELECT 1');
  } catch (err) {
    if (isNetworkError(err) && tursoConfigured) {
      const switched = await switchToLocal(err);
      if (switched) return init();
      dbState.ready = false;
      dbState.initError = `Нет соединения с Turso: ${String(err.message).slice(0, 120)}`;
      console.error('[db] ' + dbState.initError);
      return;
    }
    dbState.ready = false;
    dbState.initError = String(err.message || err).slice(0, 200);
    console.error('[db] Не удалось инициализировать базу:', dbState.initError);
    return;
  }
  // ВАЖНО: у libSQL по умолчанию внешние ключи включены. Включаем их явно
  // и больше не выключаем — целостность данных важнее.
  await getClient().execute('PRAGMA foreign_keys = ON;').catch(() => {});
  // создаём схему последовательно
  for (const stmt of SCHEMA) {
    try {
      await getClient().execute(stmt);
    } catch (e) {
      console.warn('[schema]', String(e.message).slice(0, 160));
    }
  }
  try {
    await migrate();
    await seedDefaults();
    dbState.ready = true;
    dbState.initError = null;
  } catch (e) {
    dbState.ready = false;
    dbState.initError = `Схема не создана: ${String(e.message).slice(0, 160)}`;
    console.error('[db]', dbState.initError);
  }
}

function parsePerms(json) {
  try {
    const v = JSON.parse(json || '[]');
    return Array.isArray(v) ? v.filter((p) => PERMISSION_KEYS.includes(p)) : [];
  } catch {
    return [];
  }
}

export function normalizeRole(row) {
  if (!row) return null;
  return { ...row, perms: parsePerms(row.perms) };
}

export function normalizeUser(row) {
  if (!row) return null;
  let secondary = [];
  try {
    secondary = JSON.parse(row.secondary_roles || '[]');
  } catch {}
  return { ...row, secondary_roles: secondary };
}

/** Роли по умолчанию */
const DEFAULT_ROLES = [
  {
    name: 'Пользователь',
    description: 'Обычный участник форума',
    color: '#8b95a5',
    priority: 1,
    is_system: 1,
    is_staff: 0,
    perms: DEFAULT_USER_PERMS,
  },
  {
    name: 'Модератор',
    description: 'Следит за порядком, баны и предупреждения',
    color: '#3b82f6',
    priority: 50,
    is_system: 0,
    is_staff: 1,
    perms: [
      'topic.create', 'topic.reply', 'topic.edit', 'topic.delete', 'topic.close', 'topic.pin',
      'topic.move', 'topic.prefix', 'post.edit', 'post.delete', 'topic.lock_overrides',
      'moderation.warn', 'moderation.ban', 'moderation.unban', 'moderation.mute',
      'moderation.notes', 'user.view', 'user.edit', 'admin.panel', 'admin.logs',
      'report.handle', 'prefix.manage',
    ],
  },
  {
    name: 'Администратор',
    description: 'Полный доступ к управлению форумом',
    color: '#ef4444',
    priority: 80,
    is_system: 0,
    is_staff: 1,
    // Управление ролями оставлено владельцу: администратор не может
    // создавать роли с правами, которых у него нет (защита от эскалации).
    perms: PERMISSION_KEYS.filter(
      (k) => !['role.create', 'role.edit', 'role.delete', 'role.assign'].includes(k),
    ),
  },
];

const DEFAULT_PREFIXES = [
  { name: 'Объявление', color: '#ef4444', text_color: '#ffffff', group_name: 'Основное' },
  { name: 'Важно', color: '#f59e0b', text_color: '#111827', group_name: 'Основное' },
  { name: 'Новость', color: '#3b82f6', text_color: '#ffffff', group_name: 'Основное' },
  { name: 'Правила', color: '#8b5cf6', text_color: '#ffffff', group_name: 'Основное' },
  { name: 'Гайд', color: '#10b981', text_color: '#052e1a', group_name: 'Основное' },
  { name: 'Жалоба', color: '#dc2626', text_color: '#ffffff', group_name: 'RP' },
  { name: 'Заявка', color: '#0ea5e9', text_color: '#ffffff', group_name: 'RP' },
  { name: 'Одобрено', color: '#22c55e', text_color: '#052e1a', group_name: 'RP' },
  { name: 'Отклонено', color: '#6b7280', text_color: '#ffffff', group_name: 'RP' },
  { name: 'Вопрос', color: '#eab308', text_color: '#1a1a1a', group_name: 'Прочее' },
  { name: 'Обсуждение', color: '#a855f7', text_color: '#ffffff', group_name: 'Прочее' },
  { name: 'Баг', color: '#f97316', text_color: '#ffffff', group_name: 'Прочее' },
];

const DEFAULT_CATEGORIES = [
  {
    name: 'Официально',
    slug: 'official',
    description: 'Объявления администрации, новости и правила проекта',
    icon: '📢',
    color: '#ef4444',
    position: 1,
  },
  {
    name: 'Liberty State RP',
    slug: 'community',
    description: 'Общение, обсуждения и всё о жизни штата',
    icon: '🌆',
    color: '#3b82f6',
    position: 2,
  },
  {
    name: 'Заявки и жалобы',
    slug: 'applications',
    description: 'Заявки на должности, жалобы на игроков и администрацию',
    icon: '📝',
    color: '#f59e0b',
    position: 3,
  },
  {
    name: 'Технический раздел',
    slug: 'tech',
    description: 'Баги, предложения и помощь по игре',
    icon: '🛠️',
    color: '#10b981',
    position: 4,
  },
  {
    name: 'Флудилка',
    slug: 'offtopic',
    description: 'Свободное общение на любые темы',
    icon: '☕',
    color: '#a855f7',
    position: 5,
  },
];

async function seedDefaults() {
  // Роли
  const roleCount = await get('SELECT COUNT(*) as c FROM roles');
  if (!Number(roleCount?.c || 0)) {
    for (const r of DEFAULT_ROLES) {
      await run(
        `INSERT INTO roles (name, description, color, priority, is_system, is_staff, perms)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [r.name, r.description, r.color, r.priority, r.is_system, r.is_staff, JSON.stringify(r.perms)],
      );
    }
  }

  // Настройки
  const s = await get(`SELECT COUNT(*) as c FROM settings`);
  if (!Number(s?.c || 0)) {
    const defaults = {
      site_name: 'Liberty State RP',
      site_tagline: 'Официальный форум проекта',
      announcement: 'Добро пожаловать на официальный форум Liberty State RP!',
      discord: '',
      registration_open: '1',
      min_post_length: '10',
    };
    for (const [k, v] of Object.entries(defaults)) {
      await run('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)', [k, v]);
    }
  }

  // Префиксы
  const pc = await get('SELECT COUNT(*) as c FROM prefixes');
  if (!Number(pc?.c || 0)) {
    let i = 0;
    for (const p of DEFAULT_PREFIXES) {
      await run(
        'INSERT INTO prefixes (name, color, text_color, group_name, position) VALUES (?, ?, ?, ?, ?)',
        [p.name, p.color, p.text_color, p.group_name, i++],
      );
    }
  }

  // Категории
  const cc = await get('SELECT COUNT(*) as c FROM categories');
  if (!Number(cc?.c || 0)) {
    for (const c of DEFAULT_CATEGORIES) {
      await run(
        'INSERT INTO categories (name, slug, description, icon, color, position) VALUES (?, ?, ?, ?, ?, ?)',
        [c.name, c.slug, c.description, c.icon, c.color, c.position],
      );
    }
  }

  // Главный админ
  const admin = await get('SELECT id FROM users WHERE username_lower = ?', [
    config.defaultAdmin.username.toLowerCase(),
  ]);
  if (!admin) {
    const userRole = await get(`SELECT id FROM roles WHERE name = 'Пользователь'`);
    await run(
      `INSERT INTO users (username, username_lower, password_hash, role_id, is_superadmin, avatar_color, bio)
       VALUES (?, ?, ?, ?, 1, '#ef4444', 'Владелец Liberty State RP')`,
      [
        config.defaultAdmin.username,
        config.defaultAdmin.username.toLowerCase(),
        hashPassword(config.defaultAdmin.password),
        userRole?.id || null,
      ],
    );
  }
}
