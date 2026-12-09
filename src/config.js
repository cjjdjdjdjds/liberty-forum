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
  !isPlaceholder(process.env.URL) && !isPlaceholder(process.env.TOKEN) && String(process.env.URL).startsWith('libsql');

/**
 * Итоговый URL для подключения.
 * Пока в .env заглушки — работаем на локальном файле, чтобы форум сразу запускался.
 * Как только впишете реальные URL и TOKEN — автоматически переключится на Turso.
 */
export let resolvedUrl = config.url;
export let usingFallback = false;

if (tursoConfigured) {
  resolvedUrl = config.url;
} else if (String(config.url).startsWith('file:')) {
  resolvedUrl = config.url;
} else {
  const dir = path.resolve('data');
  fs.mkdirSync(dir, { recursive: true });
  resolvedUrl = `file:${path.join(dir, 'forum.db')}`;
  usingFallback = true;
}
