import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';

export const config = {
  siteName: 'Liberty State RP',
  siteTagline: 'Официальный форум проекта',
  url: process.env.URL || '',
  token: process.env.TOKEN || '',
  sessionSecret: process.env.SESSION_SECRET || 'dev-insecure-secret-change-me',
  port: Number(process.env.PORT || 3000),
  sessionCookie: 'lsrp_session',
  sessionTtlDays: 30,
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
  !isPlaceholder(process.env.URL) &&
  !isPlaceholder(process.env.TOKEN) &&
  String(process.env.URL).startsWith('libsql');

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
  resolvedUrl = config.url;
} else {
  ensureDataDir();
  resolvedUrl = localDbUrl;
  usingFallback = true;
}

/** Переключиться на локальную базу (вызывается, если Turso не отвечает) */
export function useLocalFallback(reason) {
  ensureDataDir();
  resolvedUrl = localDbUrl;
  usingFallback = true;
  config.fallbackReason = reason || 'Turso недоступен';
}
