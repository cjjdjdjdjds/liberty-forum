import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Панели хостинга часто сохраняют значения «как есть»: с кавычками,
 * пробелами/переводом строки в конце, иногда с префиксом «URL=».
 * Всё это ломает подключение к Turso — чистим.
 */
function cleanEnv(value, { stripSchemePrefix } = {}) {
  let v = String(value ?? '').trim();
  // снимаем обрамляющие кавычки (в т.ч. непарные)
  v = v.replace(/^['"`]+/, '').replace(/['"`]+$/, '').trim();
  v = v.replace(/\s+/g, '');
  if (stripSchemePrefix) v = v.replace(/^URL=/i, '').replace(/^TOKEN=/i, '');
  return v;
}

const rawUrl = cleanEnv(process.env.URL, { stripSchemePrefix: true });
const rawToken = cleanEnv(process.env.TOKEN, { stripSchemePrefix: true });
// 'libsql://' и 'https://' эквивалентны для libSQL-клиента — приводим к libsql
const normalizedUrl = rawUrl.replace(/^https:\/\//i, 'libsql://').replace(/^wss:\/\//i, 'libsql://');

export const config = {
  siteName: 'Liberty State RP',
  siteTagline: 'Официальный форум проекта',
  url: normalizedUrl,
  token: rawToken,
  sessionSecret: cleanEnv(process.env.SESSION_SECRET) || 'dev-insecure-secret-change-me',
  port: Number(cleanEnv(process.env.PORT) || 3000),
  // хостинг проверяет работоспособность запросом GET / — его нельзя ронять 5xx
  healthcheckPath: cleanEnv(process.env.HEALTHCHECK_PATH) || '/',
  sessionCookie: 'lsrp_session',
  sessionTtlDays: 30,
  // Локальная SQLite допустима ТОЛЬКО по явному требованию:
  //   URL="file:./data/forum.db"  либо  ALLOW_LOCAL_FALLBACK=1
  allowLocalFallback: process.env.ALLOW_LOCAL_FALLBACK === '1',
  defaultAdmin: {
    username: 'Cursed_Pharaon',
    password: 'lokaloka1472',
  },
};

/** Заглушки из .env — значит Turso ещё не подключён. */
export function isPlaceholder(value) {
  if (!value) return true;
  const v = String(value).trim();
  return (
    v === '' ||
    v.includes('your-database-name') ||
    v.includes('your-org') ||
    v.includes('your-turso') ||
    v.includes('change-me') ||
    v.includes('example.com')
  );
}

export const tursoConfigured =
  config.url.startsWith('libsql') &&
  !isPlaceholder(config.url) &&
  !isPlaceholder(config.token) &&
  config.token.length >= 20;

/** Локальный файл базы — используется, если Turso не настроен или недоступен */
export const localDbUrl = `file:${path.resolve('data', 'forum.db')}`;
export function localDbPath() {
  return path.resolve('data', 'forum.db');
}
export function ensureDataDir() {
  fs.mkdirSync(path.resolve('data'), { recursive: true });
}

/**
 * Какую базу использовать:
 * - реальные URL+TOKEN в .env  -> Turso (облако);
 * - иначе, либо если Turso недоступен -> локальный файл data/forum.db.
 */
export let resolvedUrl = config.url;
export let usingFallback = false;

if (tursoConfigured) {
  resolvedUrl = config.url;
} else if (String(config.url).startsWith('file:')) {
  // явно указан локальный файл — значит пользователь сам так решил
  resolvedUrl = config.url;
} else if (config.allowLocalFallback) {
  ensureDataDir();
  resolvedUrl = localDbUrl;
  usingFallback = true;
} else {
  // база не настроена и локальная запрещена — покажем страницу настройки
  resolvedUrl = '';
  config.notConfigured = true;
}

/** Переключиться на локальную базу (только если это разрешено явно) */
export function useLocalFallback(reason) {
  if (!config.allowLocalFallback) return false;
  ensureDataDir();
  resolvedUrl = localDbUrl;
  usingFallback = true;
  config.fallbackReason = reason || 'Turso недоступен';
  return true;
}

/** Диагностика конфигурации без раскрытия секретов (для логов) */
export function dbDiagnostics() {
  const urlLooksRight = /^libsql:\/\/[\w.-]+/i.test(config.url);
  const masked = config.url ? config.url.replace(/(libsql:\/\/[\w-]{0,6})[\w.-]*/i, '$1…') : '(пусто)';
  return {
    source: tursoConfigured
      ? 'turso'
      : resolvedUrl
      ? resolvedUrl.startsWith('file:')
        ? 'local-file'
        : 'none'
      : 'none',
    url: masked,
    urlLooksRight,
    tokenPresent: config.token.length > 0,
    tokenLength: config.token.length,
    tokenLooksLikeJwt: /^ey[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(config.token),
    placeholder: isPlaceholder(config.url) || isPlaceholder(config.token),
  };
}
