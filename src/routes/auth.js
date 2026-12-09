import { Router } from 'express';
import { config } from '../config.js';
import { get, run } from '../db.js';
import { hashPassword, verifyPassword } from '../security.js';
import {
  createSession,
  setSessionCookie,
  clearSessionCookie,
  getSessionUser,
  destroySession,
} from '../auth.js';
import { getSettings, isBanned, logAction } from '../helpers.js';
import { colorFromUsername } from '../helpers.js';
import { DEFAULT_USER_PERMS } from '../permissions.js';

const router = Router();

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;

router.get('/login', (req, res) => {
  if (req.currentUser) return res.redirect('/');
  res.render('auth/login', { title: 'Вход', error: null, username: '' });
});

router.post('/login', async (req, res, next) => {
  try {
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const user = await get('SELECT * FROM users WHERE username_lower = ?', [username.toLowerCase()]);
    if (!user || !verifyPassword(password, user.password_hash)) {
      return res.status(401).render('auth/login', {
        title: 'Вход',
        error: 'Неверное имя пользователя или пароль',
        username,
      });
    }
    if (isBanned(user)) {
      return res.status(403).render('auth/login', {
        title: 'Вход',
        error: `Аккаунт заблокирован${user.ban_reason ? `: ${user.ban_reason}` : ''}`,
        username,
      });
    }
    const token = await createSession(user.id, req.ipReal, req.headers['user-agent']);
    setSessionCookie(res, token);
    await run(`UPDATE users SET last_ip = ?, last_seen = datetime('now') WHERE id = ?`, [req.ipReal, user.id]);
    await logAction(user.id, 'login', `Вход с IP ${req.ipReal}`, req.ipReal);
    res.redirectFlash('/', 'success', `С возвращением, ${user.username}!`);
  } catch (err) {
    next(err);
  }
});

router.get('/register', (req, res) => {
  if (req.currentUser) return res.redirect('/');
  res.render('auth/register', { title: 'Регистрация', error: null, values: {} });
});

router.post('/register', async (req, res, next) => {
  try {
    const settings = await getSettings();
    if ((settings.registration_open || '1') !== '1') {
      return res.status(403).render('auth/register', {
        title: 'Регистрация',
        error: 'Регистрация временно закрыта администрацией.',
        values: req.body,
      });
    }
    const username = String(req.body.username || '').trim();
    const password = String(req.body.password || '');
    const confirm = String(req.body.confirm || '');
    const values = { username };

    if (!USERNAME_RE.test(username)) {
      return res.status(400).render('auth/register', {
        title: 'Регистрация',
        error: 'Имя: 3–20 символов, только латиница, цифры и «_».',
        values,
      });
    }
    if (password.length < 6) {
      return res.status(400).render('auth/register', {
        title: 'Регистрация',
        error: 'Пароль должен быть не короче 6 символов.',
        values,
      });
    }
    if (password !== confirm) {
      return res.status(400).render('auth/register', {
        title: 'Регистрация',
        error: 'Пароли не совпадают.',
        values,
      });
    }
    const exists = await get('SELECT id FROM users WHERE username_lower = ?', [username.toLowerCase()]);
    if (exists) {
      return res.status(409).render('auth/register', {
        title: 'Регистрация',
        error: 'Такое имя уже занято.',
        values,
      });
    }
    const role = await get(`SELECT id FROM roles WHERE name = 'Пользователь'`)
      || await get('SELECT id FROM roles ORDER BY priority ASC LIMIT 1');

    const result = await run(
      `INSERT INTO users (username, username_lower, password_hash, role_id, avatar_color, last_ip)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        username,
        username.toLowerCase(),
        hashPassword(password),
        role?.id || null,
        colorFromUsername(username),
        req.ipReal,
      ],
    );
    const userId = Number(result.lastInsertRowid);
    const token = await createSession(userId, req.ipReal, req.headers['user-agent']);
    setSessionCookie(res, token);
    await logAction(userId, 'register', `Регистрация ${username}`, req.ipReal);
    res.redirectFlash('/', 'success', `Добро пожаловать на форум, ${username}!`);
  } catch (err) {
    next(err);
  }
});

router.post('/logout', async (req, res, next) => {
  try {
    await destroySession(req.sessionTokenHash);
    clearSessionCookie(res);
    res.redirectFlash('/', 'success', 'Вы вышли из аккаунта.');
  } catch (err) {
    next(err);
  }
});

export default router;
