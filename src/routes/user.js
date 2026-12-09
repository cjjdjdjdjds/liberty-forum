import { Router } from 'express';
import { all, get, run } from '../db.js';
import { hasPerm } from '../permissions.js';
import { hashPassword, verifyPassword } from '../security.js';
import { isMuted, logAction, notify } from '../helpers.js';

const router = Router();

/* Профиль */
router.get('/u/:username', async (req, res, next) => {
  try {
    const user = await get(
      `SELECT u.*, r.name role_name, r.color role_color, r.priority role_priority
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
       WHERE u.username_lower = ?`,
      [String(req.params.username).toLowerCase()],
    );
    if (!user) return next();

    const topics = await all(
      `SELECT t.id, t.title, t.slug, t.created_at, t.replies_count, c.name cat_name, c.color cat_color
       FROM topics t JOIN categories c ON c.id = t.category_id
       WHERE t.author_id = ? AND t.is_deleted = 0 ORDER BY t.id DESC LIMIT 10`,
      [user.id],
    );
    const posts = await all(
      `SELECT p.id, substr(p.body, 1, 180) body, p.created_at, t.id topic_id, t.title topic_title, t.slug topic_slug
       FROM posts p JOIN topics t ON t.id = p.topic_id
       WHERE p.author_id = ? AND p.is_deleted = 0 AND t.is_deleted = 0 ORDER BY p.id DESC LIMIT 10`,
      [user.id],
    );
    const roles = await all('SELECT * FROM roles ORDER BY priority DESC');
    const myRoleIds = [user.role_id, ...(JSON.parse(user.secondary_roles || '[]') || [])];
    const userRoles = roles.filter((r) => myRoleIds.includes(r.id));
    const canEdit = req.currentUser && (req.currentUser.id === user.id || hasPerm(req.currentUser, 'user.edit'));
    const notes = hasPerm(req.currentUser, 'moderation.notes')
      ? await all(
          `SELECT n.*, u.username author FROM user_notes n LEFT JOIN users u ON u.id = n.author_id
           WHERE n.user_id = ? ORDER BY n.id DESC`,
          [user.id],
        )
      : [];
    const warns = hasPerm(req.currentUser, 'moderation.warn')
      ? await all(
          `SELECT w.*, u.username mod FROM warnings w LEFT JOIN users u ON u.id = w.moderator_id
           WHERE w.user_id = ? ORDER BY w.id DESC`,
          [user.id],
        )
      : [];

    res.render('profile', {
      title: user.username,
      profile: user,
      topics,
      posts,
      userRoles,
      canEdit,
      notes,
      warns,
    });
  } catch (err) {
    next(err);
  }
});

/* Настройки профиля */
router.get('/settings', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const notes = await all(
      'SELECT * FROM notifications WHERE user_id = ? ORDER BY id DESC LIMIT 30',
      [req.currentUser.id],
    );
    await run('UPDATE notifications SET is_read = 1 WHERE user_id = ?', [req.currentUser.id]);
    res.render('settings', { title: 'Настройки', notifications: notes, error: null });
  } catch (err) {
    next(err);
  }
});

router.post('/settings/profile', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const bio = String(req.body.bio || '').slice(0, 500);
    const signature = String(req.body.signature || '').slice(0, 300);
    const avatarColor = /^#[0-9a-fA-F]{6}$/.test(req.body.avatar_color || '')
      ? req.body.avatar_color
      : req.currentUser.avatar_color;
    await run('UPDATE users SET bio = ?, signature = ?, avatar_color = ? WHERE id = ?', [
      bio,
      signature,
      avatarColor,
      req.currentUser.id,
    ]);
    res.redirectFlash('/settings', 'success', 'Профиль обновлён.');
  } catch (err) {
    next(err);
  }
});

router.post('/settings/password', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const oldPass = String(req.body.old_password || '');
    const newPass = String(req.body.new_password || '');
    const user = await get('SELECT password_hash FROM users WHERE id = ?', [req.currentUser.id]);
    if (!verifyPassword(oldPass, user.password_hash)) {
      return res.redirectFlash('/settings', 'error', 'Текущий пароль неверен.');
    }
    if (newPass.length < 6) return res.redirectFlash('/settings', 'error', 'Новый пароль слишком короткий.');
    await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(newPass), req.currentUser.id]);
    await run('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?', [
      req.currentUser.id,
      req.sessionTokenHash,
    ]);
    await logAction(req.currentUser.id, 'password.change', 'Смена пароля', req.ipReal);
    res.redirectFlash('/settings', 'success', 'Пароль изменён. Прочие сессии завершены.');
  } catch (err) {
    next(err);
  }
});

export default router;
