import express from 'express';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config, isPlaceholder } from './src/config.js';
import { dbMode, get, all, ready, run, activeUrl } from './src/db.js';
import { loadUser, cleanupExpiredSessions, clearSessionCookie } from './src/auth.js';
import {
  formatDate,
  formatFullDate,
  renderBody,
  userLink,
  escapeHtml,
  initials,
  colorFromUsername,
  excerpt,
  getSettings,
  can,
  isBanned,
  isMuted,
  PERMISSIONS,
  PERMISSION_GROUPS,
} from './src/helpers.js';
import { hasPerm } from './src/permissions.js';
import { buildCategoryTree } from './src/categories.js';
import authRoutes from './src/routes/auth.js';
import forumRoutes from './src/routes/forum.js';
import userRoutes from './src/routes/user.js';
import adminRoutes from './src/routes/admin.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '1h' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));

/* ---------- Flash ---------- */
function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

app.use((req, res, next) => {
  const cookies = parseCookies(req.headers.cookie);
  try {
    res.locals.flash = cookies.lsrp_flash ? JSON.parse(cookies.lsrp_flash) : null;
  } catch {
    res.locals.flash = null;
  }
  if (cookies.lsrp_flash) {
    res.append('Set-Cookie', 'lsrp_flash=; Path=/; Max-Age=0');
  }
  res.flash = (type, message) => {
    res.append(
      'Set-Cookie',
      `lsrp_flash=${encodeURIComponent(JSON.stringify({ type, message }))}; Path=/; Max-Age=30; SameSite=Lax`,
    );
  };
  res.redirectFlash = (url, type, message) => {
    res.flash(type, message);
    res.redirect(url);
  };
  next();
});

/* ---------- CSRF ---------- */
function ensureCsrf(req, res, next) {
  const cookies = parseCookies(req.headers.cookie);
  let token = cookies.lsrp_csrf;
  if (!token || token.length < 20) {
    token = crypto.randomBytes(24).toString('base64url');
    res.append('Set-Cookie', `lsrp_csrf=${token}; Path=/; SameSite=Lax; Max-Age=604800`);
  }
  req.csrfToken = token;
  res.locals.csrfToken = token;
  if (req.method === 'POST') {
    const sent = req.body?._csrf || req.headers['x-csrf-token'];
    if (!sent || sent !== token) {
      return res.status(403).render('error', {
        title: 'Ошибка безопасности',
        code: 403,
        message: 'CSRF-токен недействителен. Обновите страницу и попробуйте снова.',
      });
    }
  }
  next();
}

/* ---------- Auth ---------- */
app.use(async (req, res, next) => {
  try {
    req.ipReal =
      (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() ||
      req.socket.remoteAddress ||
      '';
    req.currentUser = await loadUser(req);
    // cookie есть, а сессии в базе нет (пересоздание базы / протух токен) — чистим
    if (!req.currentUser && String(req.headers.cookie || '').includes(config.sessionCookie + '=')) {
      clearSessionCookie(res);
    }
    if (req.currentUser) {
      res.locals.me = req.currentUser;
      await run(`UPDATE users SET last_seen = datetime('now'), last_ip = ? WHERE id = ?`, [
        req.ipReal,
        req.currentUser.id,
      ]).catch(() => {});
    } else {
      res.locals.me = null;
    }
    res.locals.banned = isBanned(req.currentUser);
    res.locals.muted = isMuted(req.currentUser);
    next();
  } catch (err) {
    next(err);
  }
});

app.use(ensureCsrf);

/* ---------- Проверка состояния ---------- */
app.get('/health', async (req, res) => {
  try {
    const { activeUrl, getClient } = await import('./src/db.js');
    const local = String(activeUrl).startsWith('file:');
    let dbOk = false;
    let dbError = null;
    try {
      await getClient().execute('SELECT 1');
      dbOk = true;
    } catch (e) {
      dbError = e.code === 'DB_UNAVAILABLE' ? 'not-configured' : String(e.message).slice(0, 120);
    }
    res.status(dbOk ? 200 : 503).json({
      ok: dbOk,
      db: local ? 'local-file' : activeUrl ? 'turso' : 'not-configured',
      fallback: local && String(config.url).startsWith('libsql'),
      error: dbError,
      user: req.currentUser ? req.currentUser.username : null,
    });
  } catch (e) {
    res.status(503).json({ ok: false, error: e.message });
  }
});

/* ---------- База не настроена/недоступна ---------- */
app.use((req, res, next) => {
  if (req.path === '/health' || req.path.startsWith('/css') || req.path.startsWith('/js')) return next();
  if (!res.locals.dbUnavailable) return next();
  res.status(503).render('db-unavailable', {
    title: 'База не подключена',
    reason: res.locals.dbUnavailable,
  });
});

/* ---------- Locals ---------- */
app.use(async (req, res, next) => {
  try {
    try {
      await all('SELECT 1 FROM settings LIMIT 1');
    } catch (e) {
      if (e.code === 'DB_UNAVAILABLE') {
        res.locals.dbUnavailable =
          String(config.url).startsWith('libsql') && String(config.token).length > 5
            ? 'Turso настроен, но недоступен из этой среды (нет соединения с *.turso.io).'
            : 'База данных не настроена: заполните URL и TOKEN в .env.';
        return res.status(503).render('db-unavailable', {
          title: 'База не подключена',
          reason: res.locals.dbUnavailable,
        });
      }
      throw e;
    }
    const settings = await getSettings();
    res.locals.settings = settings;
    res.locals.siteName = settings.site_name || config.siteName;
    res.locals.siteTagline = settings.site_tagline || config.siteTagline;
    res.locals.can = (perm) => hasPerm(req.currentUser, perm);
    res.locals.formatDate = formatDate;
    res.locals.formatFullDate = formatFullDate;
    res.locals.renderBody = renderBody;
    res.locals.userLink = userLink;
    res.locals.escapeHtml = escapeHtml;
    res.locals.initials = initials;
    res.locals.colorFromUsername = colorFromUsername;
    res.locals.excerpt = excerpt;
    res.locals.PERMISSIONS = PERMISSIONS;
    res.locals.PERMISSION_GROUPS = PERMISSION_GROUPS;
    res.locals.path = req.path;
    res.locals.query = req.query;
    res.locals.unreadCount = 0;
    res.locals.myRoles = req.currentUser?.roles || [];
    const cats = (await all('SELECT * FROM categories ORDER BY position, id')) || [];
    res.locals.navCategories = cats;
    res.locals.navTree = buildCategoryTree(cats);
    res.locals.registrationOpen = (settings.registration_open || '1') === '1';
    const localNow = String(activeUrl).startsWith('file:');
    res.locals.dbFallback = Boolean(localNow && String(config.url).startsWith('libsql'));
    res.locals.dbLocal = localNow;
    res.locals.announcement = settings.announcement || '';
    if (req.currentUser) {
      const n = await get(
        'SELECT COUNT(*) as c FROM notifications WHERE user_id = ? AND is_read = 0',
        [req.currentUser.id],
      );
      res.locals.unreadCount = Number(n?.c || 0);
    }
    next();
  } catch (err) {
    next(err);
  }
});

app.use(authRoutes);
app.use(forumRoutes);
app.use(userRoutes);
app.use(adminRoutes);

app.use((req, res) => {
  res.status(404).render('error', {
    title: 'Не найдено',
    code: 404,
    message: 'Такой страницы не существует. Возможно, тема была удалена.',
  });
});

app.use((err, req, res, next) => {
  console.error('[error]', err);
  if (res.headersSent) return next(err);

  // Понятные сообщения вместо «голых» 500
  if (err.code === 'FK') {
    return res.status(409).render('error', {
      title: 'Устаревшие данные',
      code: 409,
      message:
        'Сессия или связанная запись больше не существует (например, база была пересоздана). Обновите страницу и войдите заново.',
    });
  }
  if (String(err.message || '').includes('FOREIGN KEY constraint failed')) {
    return res.status(409).render('error', {
      title: 'Нарушена целостность данных',
      code: 409,
      message:
        'Связанная запись не найдена. Возможно, раздел или пользователь были удалены — обновите страницу.',
    });
  }
  res.status(500).render('error', {
    title: 'Ошибка сервера',
    code: 500,
    message: err.message || 'Что-то пошло не так.',
  });
});

const start = async () => {
  try {
    await ready();
    await cleanupExpiredSessions();
    app.listen(config.port, '0.0.0.0', () => {
      console.log(`\n  ⚡ ${config.siteName}`);
      console.log(`  ➜ http://localhost:${config.port}`);
      console.log(`  ➜ БД: ${dbMode === 'turso' ? 'Turso (remote)' : 'локальный файл'}`);
      if (isPlaceholder(process.env.URL) || isPlaceholder(process.env.TOKEN)) {
        console.log(
          '  ⚠  В .env стоят заглушки. Проверьте, что сервер работает: другая заглушка URL или TOKEN не пройдёт авторизацию Turso.\n',
        );
      }
    });
  } catch (err) {
    if (err.code === 'DB_UNAVAILABLE') {
      // Сервер поднимаем всё равно — чтобы показать понятную страницу и /health,
      // а не «мёртвое» превью.
      console.error('\n  ⚠  База недоступна:', err.message);
      console.error('  ⚠  Сайт будет показывать страницу настройки: /health\n');
      app.listen(config.port, '0.0.0.0', () => {
        console.log(`  ➜ http://localhost:${config.port} (без базы)`);
      });
      return;
    }
    console.error('Не удалось запустить сервер:', err.message);
    process.exit(1);
  }
};

start();
