import { Router } from 'express';
import { all, get, normalizeRole, run } from '../db.js';
import { hasPerm, PERMISSION_KEYS, PERMISSIONS } from '../permissions.js';
import { hashPassword } from '../security.js';
import { logAction, notify, setSetting, slugify, formatFullDate, isBanned } from '../helpers.js';
import { buildCategoryTree, flattenTree, canSetParent, descendantIds } from '../categories.js';

const router = Router();

/* Обёртка доступа */
function guard(perm) {
  return (req, res, next) => {
    if (!req.currentUser) return res.redirect('/login');
    if (!hasPerm(req.currentUser, perm)) {
      return res.status(403).render('error', {
        title: 'Нет доступа',
        code: 403,
        message: 'У вас нет прав для этого действия.',
      });
    }
    next();
  };
}

function parsePermsFromBody(body) {
  const list = body.perms ? (Array.isArray(body.perms) ? body.perms : [body.perms]) : [];
  return list.filter((p) => PERMISSION_KEYS.includes(p));
}

router.use('/admin', (req, res, next) => {
  if (!req.currentUser) return res.redirect('/login');
  if (!hasPerm(req.currentUser, 'admin.panel') && !req.currentUser.is_superadmin) {
    return res.status(403).render('error', {
      title: 'Нет доступа',
      code: 403,
      message: 'Админ-панель доступна только персоналу.',
    });
  }
  res.locals.adminNav = true;
  next();
});

/* ================= Дашборд ================= */
router.get('/admin', async (req, res, next) => {
  try {
    const stats = {
      users: Number((await get('SELECT COUNT(*) c FROM users'))?.c || 0),
      topics: Number((await get('SELECT COUNT(*) c FROM topics WHERE is_deleted = 0'))?.c || 0),
      posts: Number((await get('SELECT COUNT(*) c FROM posts WHERE is_deleted = 0'))?.c || 0),
      bans: Number((await get('SELECT COUNT(*) c FROM bans WHERE is_active = 1'))?.c || 0),
      reports: Number((await get('SELECT COUNT(*) c FROM reports WHERE status = \'open\''))?.c || 0),
      roles: Number((await get('SELECT COUNT(*) c FROM roles'))?.c || 0),
    };
    const reports = await all(
      `SELECT r.*, u.username reporter FROM reports r LEFT JOIN users u ON u.id = r.reporter_id
       WHERE r.status = 'open' ORDER BY r.id DESC LIMIT 10`,
    );
    const logs = await all(
      `SELECT l.*, u.username actor FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id
       ORDER BY l.id DESC LIMIT 12`,
    );
    const { activeUrl, dbMode: mode } = await import('../db.js');
    const isLocal = String(activeUrl).startsWith('file:');
    res.render('admin/dashboard', {
      title: 'Админ-панель',
      stats,
      reports,
      logs,
      storage: {
        local: isLocal,
        turso: mode === 'turso',
        configured: String(process.env.URL || '').startsWith('libsql'),
        url: isLocal ? 'data/forum.db (локальный файл)' : String(activeUrl).replace(/\?.*$/, ''),
      },
    });
  } catch (err) {
    next(err);
  }
});

/* ================= Роли ================= */
router.get('/admin/roles', guard('admin.panel'), async (req, res, next) => {
  try {
    const roles = (await all('SELECT * FROM roles ORDER BY priority DESC, id')).map(normalizeRole);
    const counts = await all(
      'SELECT role_id, COUNT(*) c FROM users GROUP BY role_id',
    );
    const countMap = Object.fromEntries(counts.map((c) => [c.role_id, Number(c.c)]));
    res.render('admin/roles', { title: 'Роли и права', roles, countMap });
  } catch (err) {
    next(err);
  }
});

router.get('/admin/roles/new', guard('role.create'), async (req, res, next) => {
  res.render('admin/role-edit', {
    title: 'Новая роль',
    role: { name: '', description: '', color: '#3b82f6', icon: '', priority: 10, is_staff: 0, is_system: 0, perms: [] },
    error: null,
    isNew: true,
  });
});

router.get('/admin/roles/:id', guard('admin.panel'), async (req, res, next) => {
  try {
    const role = normalizeRole(await get('SELECT * FROM roles WHERE id = ?', [req.params.id]));
    if (!role) return next();
    const canEdit = role.is_system ? req.currentUser.is_superadmin : hasPerm(req.currentUser, 'role.edit');
    res.render('admin/role-edit', {
      title: `Роль: ${role.name}`,
      role,
      error: null,
      isNew: false,
      canEdit,
      userCount: Number((await get('SELECT COUNT(*) c FROM users WHERE role_id = ?', [role.id]))?.c || 0),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/roles', guard('role.create'), async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    if (name.length < 2) return res.redirectFlash('/admin/roles', 'error', 'Название роли слишком короткое.');
    if (await get('SELECT id FROM roles WHERE name = ?', [name])) {
      return res.redirectFlash('/admin/roles', 'error', 'Роль с таким названием уже есть.');
    }
    const perms = parsePermsFromBody(req.body);
    await run(
      `INSERT INTO roles (name, description, color, icon, priority, is_staff, perms)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        String(req.body.description || ''),
        /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : '#3b82f6',
        String(req.body.icon || '').slice(0, 8),
        Number(req.body.priority) || 0,
        req.body.is_staff ? 1 : 0,
        JSON.stringify(perms),
      ],
    );
    await logAction(req.currentUser.id, 'role.create', `Создана роль «${name}»`, req.ipReal);
    res.redirectFlash('/admin/roles', 'success', `Роль «${name}» создана.`);
  } catch (err) {
    next(err);
  }
});

router.post('/admin/roles/:id', guard('role.edit'), async (req, res, next) => {
  try {
    const role = normalizeRole(await get('SELECT * FROM roles WHERE id = ?', [req.params.id]));
    if (!role) return next();
    if (role.is_system && !req.currentUser.is_superadmin) {
      return res.redirectFlash(`/admin/roles/${role.id}`, 'error', 'Системную роль может менять только владелец.');
    }
    const perms = parsePermsFromBody(req.body);
    await run(
      `UPDATE roles SET description = ?, color = ?, icon = ?, priority = ?, is_staff = ?, perms = ? WHERE id = ?`,
      [
        String(req.body.description || ''),
        /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : role.color,
        String(req.body.icon || '').slice(0, 8),
        Number(req.body.priority) || 0,
        req.body.is_staff ? 1 : 0,
        JSON.stringify(perms),
        role.id,
      ],
    );
    await logAction(
      req.currentUser.id,
      'role.edit',
      `Роль «${role.name}»: ${perms.length} прав`,
      req.ipReal,
    );
    res.redirectFlash(`/admin/roles/${role.id}`, 'success', 'Роль сохранена.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/roles/:id/delete', guard('role.delete'), async (req, res, next) => {
  try {
    const role = await get('SELECT * FROM roles WHERE id = ?', [req.params.id]);
    if (!role) return next();
    if (role.is_system) return res.redirectFlash('/admin/roles', 'error', 'Системную роль удалить нельзя.');
    const fallback = await get(`SELECT id FROM roles ORDER BY priority ASC LIMIT 1`);
    await run('UPDATE users SET role_id = ? WHERE role_id = ?', [fallback?.id || null, role.id]);
    await run('DELETE FROM roles WHERE id = ?', [role.id]);
    await logAction(req.currentUser.id, 'role.delete', `Удалена роль «${role.name}»`, req.ipReal);
    res.redirectFlash('/admin/roles', 'success', 'Роль удалена, её пользователи переведены на базовую.');
  } catch (err) {
    next(err);
  }
});

/* ================= Пользователи ================= */
router.get('/admin/users', guard('user.edit'), async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = 25;
    const where = q ? 'WHERE u.username LIKE ?' : '';
    const args = q ? [`%${q}%`] : [];
    const total = Number((await get(`SELECT COUNT(*) c FROM users u ${where}`, args))?.c || 0);
    const users = await all(
      `SELECT u.*, r.name role_name, r.color role_color FROM users u LEFT JOIN roles r ON r.id = u.role_id
       ${where} ORDER BY u.id ASC LIMIT ? OFFSET ?`,
      [...args, perPage, (page - 1) * perPage],
    );
    res.render('admin/users', {
      title: 'Пользователи',
      users,
      q,
      page,
      pages: Math.max(1, Math.ceil(total / perPage)),
      total,
    });
  } catch (err) {
    next(err);
  }
});

router.get('/admin/users/:id', guard('user.edit'), async (req, res, next) => {
  try {
    const user = await get(
      `SELECT u.*, r.name role_name, r.color role_color, r.priority role_priority
       FROM users u LEFT JOIN roles r ON r.id = u.role_id WHERE u.id = ?`,
      [req.params.id],
    );
    if (!user) return next();
    const roles = (await all('SELECT * FROM roles ORDER BY priority DESC, id')).map(normalizeRole);
    const secondary = JSON.parse(user.secondary_roles || '[]');
    const bans = await all(
      `SELECT b.*, m.username mod FROM bans b LEFT JOIN users m ON m.id = b.moderator_id
       WHERE b.user_id = ? ORDER BY b.id DESC LIMIT 20`,
      [user.id],
    );
    const warnings = await all(
      `SELECT w.*, m.username mod FROM warnings w LEFT JOIN users m ON m.id = w.moderator_id
       WHERE w.user_id = ? ORDER BY w.id DESC LIMIT 20`,
      [user.id],
    );
    const notes = await all(
      `SELECT n.*, a.username author FROM user_notes n LEFT JOIN users a ON a.id = n.author_id
       WHERE n.user_id = ? ORDER BY n.id DESC`,
      [user.id],
    );
    const sessions = hasPerm(req.currentUser, 'user.see_ips')
      ? await all('SELECT * FROM sessions WHERE user_id = ? ORDER BY id DESC LIMIT 20', [user.id])
      : [];
    res.render('admin/user-edit', {
      title: `Пользователь: ${user.username}`,
      user,
      roles,
      secondary,
      bans,
      warnings,
      notes,
      sessions,
      isBannedNow: isBanned(user),
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id', guard('user.edit'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    const back = `/admin/users/${user.id}`;
    if (user.is_superadmin && !req.currentUser.is_superadmin) {
      return res.redirectFlash(back, 'error', 'Владельца может менять только владелец.');
    }
    const rolesCache = await all('SELECT id, priority FROM roles');
    const roleId = Number(req.body.role_id) || user.role_id;
    const secondary = req.body.secondary_roles
      ? (Array.isArray(req.body.secondary_roles) ? req.body.secondary_roles : [req.body.secondary_roles])
          .map(Number)
          .filter(Boolean)
      : [];
    if (hasPerm(req.currentUser, 'user.rank')) {
      // нельзя выдать роль с приоритетом выше своего (кроме владельца)
      if (!req.currentUser.is_superadmin) {
        const myPriority = Math.max(0, ...req.currentUser.roles.map((r) => r.priority));
        const wanted = [roleId, ...secondary]
          .map((id) => rolesCache.find((r) => r.id === id))
          .filter(Boolean);
        if (wanted.some((r) => r.priority > myPriority)) {
          return res.redirectFlash(back, 'error', 'Нельзя выдать роль выше собственной.');
        }
      }
      await run('UPDATE users SET role_id = ?, secondary_roles = ? WHERE id = ?', [
        roleId,
        JSON.stringify(secondary),
        user.id,
      ]);
    }
    await run('UPDATE users SET bio = ?, signature = ? WHERE id = ?', [
      String(req.body.bio || '').slice(0, 500),
      String(req.body.signature || '').slice(0, 300),
      user.id,
    ]);
    if (req.currentUser.is_superadmin && req.body.is_superadmin !== undefined) {
      await run('UPDATE users SET is_superadmin = ? WHERE id = ?', [req.body.is_superadmin ? 1 : 0, user.id]);
    }
    await logAction(req.currentUser.id, 'user.edit', `Изменён пользователь ${user.username}`, req.ipReal);
    res.redirectFlash(back, 'success', 'Пользователь обновлён.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/ban', guard('moderation.ban'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    const back = `/admin/users/${user.id}`;
    if (user.is_superadmin) return res.redirectFlash(back, 'error', 'Нельзя забанить владельца.');
    if (user.id === req.currentUser.id) return res.redirectFlash(back, 'error', 'Нельзя забанить себя.');
    const reason = String(req.body.reason || 'Нарушение правил');
    const days = Number(req.body.days) || 0;
    const until = days > 0 ? new Date(Date.now() + days * 86400000).toISOString() : null;
    await run(
      `UPDATE users SET is_banned = 1, ban_reason = ?, ban_until = ?, banned_by = ? WHERE id = ?`,
      [reason, until, req.currentUser.id, user.id],
    );
    await run('INSERT INTO bans (user_id, moderator_id, reason, until) VALUES (?, ?, ?, ?)', [
      user.id,
      req.currentUser.id,
      reason,
      until,
    ]);
    await run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
    await logAction(req.currentUser.id, 'moderation.ban', `Забанен ${user.username}: ${reason}`, req.ipReal);
    await notify(user.id, 'ban', `Вы забанены: ${reason}${until ? ` до ${formatFullDate(until)}` : ' навсегда'}`, null);
    res.redirectFlash(back, 'success', `${user.username} забанен.`);
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/unban', guard('moderation.unban'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    await run('UPDATE users SET is_banned = 0, ban_reason = NULL, ban_until = NULL, banned_by = NULL WHERE id = ?', [
      user.id,
    ]);
    await run('UPDATE bans SET is_active = 0 WHERE user_id = ?', [user.id]);
    await logAction(req.currentUser.id, 'moderation.unban', `Разбанен ${user.username}`, req.ipReal);
    await notify(user.id, 'unban', 'Ваш бан снят.', null);
    res.redirectFlash(`/admin/users/${user.id}`, 'success', `${user.username} разбанен.`);
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/mute', guard('moderation.mute'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    const back = `/admin/users/${user.id}`;
    if (req.body.unmute) {
      await run('UPDATE users SET is_muted = 0, mute_reason = NULL, mute_until = NULL WHERE id = ?', [user.id]);
      return res.redirectFlash(back, 'success', 'Мут снят.');
    }
    const hours = Number(req.body.hours) || 1;
    const reason = String(req.body.reason || 'Нарушение правил');
    const until = new Date(Date.now() + hours * 3600000).toISOString();
    await run('UPDATE users SET is_muted = 1, mute_reason = ?, mute_until = ? WHERE id = ?', [
      reason,
      until,
      user.id,
    ]);
    await logAction(req.currentUser.id, 'moderation.mute', `Мут ${user.username} на ${hours}ч`, req.ipReal);
    res.redirectFlash(back, 'success', `Мут на ${hours} ч. выдан.`);
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/warn', guard('moderation.warn'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    const reason = String(req.body.reason || '').trim();
    if (reason.length < 3) return res.redirectFlash(`/admin/users/${user.id}`, 'error', 'Укажите причину.');
    await run('INSERT INTO warnings (user_id, moderator_id, reason, points) VALUES (?, ?, ?, ?)', [
      user.id,
      req.currentUser.id,
      reason,
      Number(req.body.points) || 1,
    ]);
    await run('UPDATE users SET warnings = warnings + 1 WHERE id = ?', [user.id]);
    await notify(user.id, 'warn', `Предупреждение: ${reason}`, null);
    await logAction(req.currentUser.id, 'moderation.warn', `Варн ${user.username}: ${reason}`, req.ipReal);
    res.redirectFlash(`/admin/users/${user.id}`, 'success', 'Предупреждение выдано.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/note', guard('moderation.notes'), async (req, res, next) => {
  try {
    const text = String(req.body.text || '').trim();
    if (text.length < 2) return res.redirectFlash(`/admin/users/${req.params.id}`, 'error', 'Пустая заметка.');
    await run('INSERT INTO user_notes (user_id, author_id, text) VALUES (?, ?, ?)', [
      req.params.id,
      req.currentUser.id,
      text,
    ]);
    res.redirectFlash(`/admin/users/${req.params.id}`, 'success', 'Заметка добавлена.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/password', guard('user.password'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    if (user.is_superadmin && !req.currentUser.is_superadmin) {
      return res.redirectFlash(`/admin/users/${user.id}`, 'error', 'Недостаточно прав.');
    }
    const pass = String(req.body.password || '');
    if (pass.length < 6) return res.redirectFlash(`/admin/users/${user.id}`, 'error', 'Пароль короткий.');
    await run('UPDATE users SET password_hash = ? WHERE id = ?', [hashPassword(pass), user.id]);
    await run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
    await logAction(req.currentUser.id, 'user.password', `Сброс пароля ${user.username}`, req.ipReal);
    res.redirectFlash(`/admin/users/${user.id}`, 'success', 'Пароль сброшен, сессии завершены.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/users/:id/delete', guard('user.delete'), async (req, res, next) => {
  try {
    const user = await get('SELECT * FROM users WHERE id = ?', [req.params.id]);
    if (!user) return next();
    if (user.is_superadmin || user.id === req.currentUser.id) {
      return res.redirectFlash(`/admin/users/${user.id}`, 'error', 'Этого пользователя удалить нельзя.');
    }
    await run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
    await run('DELETE FROM notifications WHERE user_id = ?', [user.id]);
    await run('DELETE FROM user_notes WHERE user_id = ?', [user.id]);
    await run('DELETE FROM warnings WHERE user_id = ?', [user.id]);
    await run('DELETE FROM bans WHERE user_id = ?', [user.id]);
    await run('DELETE FROM users WHERE id = ?', [user.id]);
    await logAction(req.currentUser.id, 'user.delete', `Удалён ${user.username}`, req.ipReal);
    res.redirectFlash('/admin/users', 'success', 'Пользователь удалён.');
  } catch (err) {
    next(err);
  }
});

/* ================= Категории (с вложенностью) ================= */
async function categoryAdminData() {
  const rows = await all('SELECT * FROM categories ORDER BY position, id');
  const tree = buildCategoryTree(rows);
  const flat = flattenTree(tree);
  const counts = Object.fromEntries(
    (
      await all(
        `SELECT c.id,
                (SELECT COUNT(*) FROM topics t WHERE t.category_id = c.id AND t.is_deleted = 0) topics,
                (SELECT COUNT(*) FROM topics t WHERE t.category_id = c.id) topics_all
         FROM categories c`,
      )
    ).map((r) => [r.id, { topics: Number(r.topics || 0), topicsAll: Number(r.topics_all || 0) }]),
  );
  return { rows, tree, flat, counts };
}

router.get('/admin/categories', guard('admin.panel'), async (req, res, next) => {
  try {
    const { rows, tree, counts } = await categoryAdminData();
    res.render('admin/categories', {
      title: 'Разделы',
      categories: rows,
      tree,
      counts,
      error: null,
      editId: req.query.edit ? Number(req.query.edit) : null,
    });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/categories', guard('category.create'), async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    if (name.length < 2) return res.redirectFlash('/admin/categories', 'error', 'Название слишком короткое.');
    const parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
    const { rows } = await categoryAdminData();
    if (parentId && !rows.some((r) => r.id === parentId)) {
      return res.redirectFlash('/admin/categories', 'error', 'Родительский раздел не найден.');
    }
    let slug = slugify(req.body.slug || name) || 'section';
    let n = 1;
    const base = slug;
    while (await get('SELECT id FROM categories WHERE slug = ?', [slug])) slug = `${base}-${n++}`;
    const res2 = await run(
      `INSERT INTO categories (name, slug, description, icon, color, position, parent_id) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        slug,
        String(req.body.description || ''),
        String(req.body.icon || '💬').slice(0, 8),
        /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : '#3b82f6',
        // новые разделы ставим в конец, если позиция не задана
        req.body.position === '' || req.body.position === undefined
          ? (rows.reduce((m, r) => Math.max(m, r.position || 0), 0) || 0) + 1
          : Number(req.body.position) || 0,
        parentId,
      ],
    );
    await logAction(
      req.currentUser.id,
      'category.create',
      `Создан раздел «${name}»${parentId ? ` в #${parentId}` : ''}`,
      req.ipReal,
    );
    res.redirectFlash(
      '/admin/categories',
      'success',
      parentId ? 'Подраздел создан.' : 'Раздел создан.',
    );
  } catch (err) {
    next(err);
  }
});

router.post('/admin/categories/:id', guard('category.edit'), async (req, res, next) => {
  try {
    const cat = await get('SELECT * FROM categories WHERE id = ?', [req.params.id]);
    if (!cat) return next();
    const { rows } = await categoryAdminData();
    const parentId = req.body.parent_id ? Number(req.body.parent_id) : null;
    const check = canSetParent(rows, cat.id, parentId);
    if (!check.ok) return res.redirectFlash('/admin/categories', 'error', check.error);

    // slug можно менять (с проверкой уникальности)
    let slug = cat.slug;
    const wanted = String(req.body.slug || '').trim();
    if (wanted && slugify(wanted) !== cat.slug) {
      let candidate = slugify(wanted) || cat.slug;
      const base = candidate;
      let n = 1;
      while (await get('SELECT id FROM categories WHERE slug = ? AND id != ?', [candidate, cat.id])) {
        candidate = `${base}-${n++}`;
      }
      slug = candidate;
    }

    await run(
      `UPDATE categories SET name = ?, slug = ?, description = ?, icon = ?, color = ?, position = ?, parent_id = ?, is_archived = ? WHERE id = ?`,
      [
        String(req.body.name || cat.name).trim(),
        slug,
        String(req.body.description || ''),
        String(req.body.icon || cat.icon).slice(0, 8),
        /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : cat.color,
        Number(req.body.position) || 0,
        parentId,
        req.body.is_archived ? 1 : 0,
        cat.id,
      ],
    );
    await logAction(req.currentUser.id, 'category.edit', `Изменён раздел «${cat.name}»`, req.ipReal);
    res.redirectFlash('/admin/categories', 'success', 'Раздел обновлён.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/categories/:id/delete', guard('category.delete'), async (req, res, next) => {
  try {
    const cat = await get('SELECT * FROM categories WHERE id = ?', [req.params.id]);
    if (!cat) return next();
    const { rows, counts } = await categoryAdminData();
    const kids = rows.filter((r) => r.parent_id === cat.id);
    const topicsHere = counts[cat.id]?.topicsAll || 0;

    // Перенос в другой раздел (если указан)
    const moveTo = req.body.move_to ? Number(req.body.move_to) : null;
    if (moveTo) {
      if (!rows.some((r) => r.id === moveTo) || descendantIds(rows, cat.id).has(moveTo)) {
        return res.redirectFlash('/admin/categories', 'error', 'Нельзя перенести темы в этот раздел.');
      }
      await run('UPDATE topics SET category_id = ? WHERE category_id = ?', [moveTo, cat.id]);
      // подразделы тоже переносим, чтобы не потерять структуру
      for (const k of kids) {
        await run('UPDATE categories SET parent_id = ? WHERE id = ?', [moveTo, k.id]);
      }
      await run('DELETE FROM categories WHERE id = ?', [cat.id]);
      await logAction(req.currentUser.id, 'category.delete', `Раздел «${cat.name}» удалён, темы перенесены`, req.ipReal);
      return res.redirectFlash('/admin/categories', 'success', 'Раздел удалён, темы и подразделы перенесены.');
    }

    if (topicsHere > 0) {
      return res.redirectFlash(
        '/admin/categories',
        'error',
        `В разделе ${topicsHere} тем (с подразделами). Выберите, куда перенести темы, или удалите их.`,
      );
    }
    // подразделы поднимаем на уровень выше, чтобы не потерять ветку
    for (const k of kids) await run('UPDATE categories SET parent_id = ? WHERE id = ?', [cat.parent_id || null, k.id]);
    await run('DELETE FROM categories WHERE id = ?', [cat.id]);
    await logAction(req.currentUser.id, 'category.delete', `Удалён раздел «${cat.name}»`, req.ipReal);
    res.redirectFlash('/admin/categories', 'success', 'Раздел удалён.');
  } catch (err) {
    next(err);
  }
});

/* ================= Префиксы ================= */
router.get('/admin/prefixes', guard('prefix.manage'), async (req, res, next) => {
  try {
    const prefixes = await all('SELECT * FROM prefixes ORDER BY position, id');
    res.render('admin/prefixes', { title: 'Префиксы', prefixes });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/prefixes', guard('prefix.manage'), async (req, res, next) => {
  try {
    const name = String(req.body.name || '').trim();
    if (name.length < 1) return res.redirectFlash('/admin/prefixes', 'error', 'Введите название префикса.');
    await run(
      'INSERT INTO prefixes (name, color, text_color, group_name, position) VALUES (?, ?, ?, ?, ?)',
      [
        name.slice(0, 24),
        /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : '#3b82f6',
        /^#[0-9a-fA-F]{6}$/.test(req.body.text_color) ? req.body.text_color : '#ffffff',
        String(req.body.group_name || 'Основное').slice(0, 24),
        Number(req.body.position) || 0,
      ],
    );
    res.redirectFlash('/admin/prefixes', 'success', 'Префикс добавлен.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/prefixes/:id', guard('prefix.manage'), async (req, res, next) => {
  try {
    const p = await get('SELECT * FROM prefixes WHERE id = ?', [req.params.id]);
    if (!p) return next();
    await run('UPDATE prefixes SET name = ?, color = ?, text_color = ?, group_name = ?, position = ? WHERE id = ?', [
      String(req.body.name || p.name).slice(0, 24),
      /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : p.color,
      /^#[0-9a-fA-F]{6}$/.test(req.body.text_color) ? req.body.text_color : p.text_color,
      String(req.body.group_name || p.group_name).slice(0, 24),
      Number(req.body.position) || 0,
      p.id,
    ]);
    res.redirectFlash('/admin/prefixes', 'success', 'Префикс обновлён.');
  } catch (err) {
    next(err);
  }
});

router.post('/admin/prefixes/:id/delete', guard('prefix.manage'), async (req, res, next) => {
  try {
    await run('UPDATE topics SET prefix_id = NULL WHERE prefix_id = ?', [req.params.id]);
    await run('DELETE FROM prefixes WHERE id = ?', [req.params.id]);
    res.redirectFlash('/admin/prefixes', 'success', 'Префикс удалён.');
  } catch (err) {
    next(err);
  }
});

/* ================= Жалобы ================= */
router.get('/admin/reports', guard('report.handle'), async (req, res, next) => {
  try {
    const reports = await all(
      `SELECT r.*, u.username reporter, h.username handler FROM reports r
       LEFT JOIN users u ON u.id = r.reporter_id LEFT JOIN users h ON h.id = r.handled_by
       ORDER BY CASE r.status WHEN 'open' THEN 0 ELSE 1 END, r.id DESC LIMIT 100`,
    );
    res.render('admin/reports', { title: 'Жалобы', reports });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/reports/:id/:action', guard('report.handle'), async (req, res, next) => {
  try {
    const status = req.params.action === 'resolve' ? 'resolved' : 'rejected';
    await run('UPDATE reports SET status = ?, handled_by = ? WHERE id = ?', [
      status,
      req.currentUser.id,
      req.params.id,
    ]);
    res.redirectFlash('/admin/reports', 'success', 'Жалоба обработана.');
  } catch (err) {
    next(err);
  }
});

/* ================= Настройки ================= */
router.get('/admin/settings', guard('forum.settings'), async (req, res, next) => {
  try {
    const settings = Object.fromEntries((await all('SELECT * FROM settings')).map((r) => [r.key, r.value]));
    res.render('admin/settings', { title: 'Настройки форума', settings });
  } catch (err) {
    next(err);
  }
});

router.post('/admin/settings', guard('forum.settings'), async (req, res, next) => {
  try {
    const keys = ['site_name', 'site_tagline', 'announcement', 'discord', 'min_post_length'];
    for (const k of keys) {
      if (req.body[k] !== undefined) await setSetting(k, String(req.body[k]).slice(0, 500));
    }
    await setSetting('registration_open', req.body.registration_open ? '1' : '0');
    await logAction(req.currentUser.id, 'settings.edit', 'Изменены настройки форума', req.ipReal);
    res.redirectFlash('/admin/settings', 'success', 'Настройки сохранены.');
  } catch (err) {
    next(err);
  }
});

/* ================= Логи ================= */
router.get('/admin/logs', guard('admin.logs'), async (req, res, next) => {
  try {
    const logs = await all(
      `SELECT l.*, u.username actor FROM audit_log l LEFT JOIN users u ON u.id = l.actor_id
       ORDER BY l.id DESC LIMIT 300`,
    );
    res.render('admin/logs', { title: 'Журнал действий', logs });
  } catch (err) {
    next(err);
  }
});

/* ================= Права (справочник) ================= */
router.get('/admin/permissions', guard('admin.panel'), async (req, res, next) => {
  try {
    const roles = (await all('SELECT * FROM roles ORDER BY priority DESC')).map(normalizeRole);
    res.render('admin/permissions', { title: 'Матрица прав', roles, PERMISSIONS });
  } catch (err) {
    next(err);
  }
});

export default router;
