import { Router } from 'express';
import { all, get, run } from '../db.js';
import { hasPerm } from '../permissions.js';
import {
  buildCategoryTree,
  flattenTree,
  categoryPath,
  descendantIds,
  countsDeep,
} from '../categories.js';
import {
  slugify,
  excerpt,
  isMuted,
  logAction,
  notify,
  formatDate,
} from '../helpers.js';

const router = Router();

/* ================= Главная ================= */
router.get('/', async (req, res, next) => {
  try {
    const categories = await all('SELECT * FROM categories ORDER BY position, id');
    const stats = {
      users: Number((await get('SELECT COUNT(*) c FROM users'))?.c || 0),
      topics: Number((await get('SELECT COUNT(*) c FROM topics WHERE is_deleted = 0'))?.c || 0),
      posts: Number(
        (
          await get(
            `SELECT (SELECT COUNT(*) FROM topics WHERE is_deleted=0) + (SELECT COUNT(*) FROM posts WHERE is_deleted=0) c`,
          )
        )?.c || 0,
      ),
      online: Number(
        (await get(`SELECT COUNT(*) c FROM users WHERE last_seen > datetime('now','-15 minutes')`))?.c || 0,
      ),
    };

    // Счётчики по каждому разделу (свои темы/сообщения)
    const ownCounts = new Map();
    for (const row of await all(
      `SELECT c.id,
              (SELECT COUNT(*) FROM topics t WHERE t.category_id = c.id AND t.is_deleted = 0) topics,
              (SELECT COUNT(*) FROM posts p JOIN topics t ON t.id = p.topic_id
                WHERE t.category_id = c.id AND t.is_deleted = 0 AND p.is_deleted = 0) posts
       FROM categories c`,
    )) {
      ownCounts.set(row.id, { topics: Number(row.topics || 0), posts: Number(row.posts || 0) });
    }
    const deepCounts = countsDeep(categories, ownCounts);
    const tree = buildCategoryTree(categories);
    // На главной — ТОЛЬКО разделы верхнего уровня. Подразделы видны внутри раздела,
    // чтобы список не разрастался и не путал.
    const listFor = tree;

    const catsOut = [];
    for (const cat of listFor) {
      const topics = await all(
        `SELECT t.*, u.username, r.color as role_color, p.name as prefix_name, p.color as prefix_color,
                p.text_color as prefix_text
         FROM topics t
         JOIN users u ON u.id = t.author_id
         LEFT JOIN roles r ON r.id = u.role_id
         LEFT JOIN prefixes p ON p.id = t.prefix_id
         WHERE t.category_id = ? AND t.is_deleted = 0
         ORDER BY t.is_pinned DESC, COALESCE(t.last_reply_at, t.created_at) DESC
         LIMIT 3`,
        [cat.id],
      );
      const deep = deepCounts.get(cat.id) || { topics: 0, posts: 0 };
      catsOut.push({
        ...cat,
        // у корневых разделов детей показываем счётчиком, а не списком
        childCount: (cat.children || []).length,
        hasChildren: (cat.children || []).length > 0,
        topicsPreview: topics,
        topicsCount: deep.topics,
        postsCount: deep.posts,
        ownTopics: ownCounts.get(cat.id)?.topics || 0,
      });
    }

    const recent = await all(
      `SELECT t.id, t.title, t.last_reply_at, t.created_at, c.name cat_name, c.color cat_color,
              u.username author, p.name prefix_name, p.color prefix_color
       FROM topics t JOIN categories c ON c.id = t.category_id JOIN users u ON u.id = t.author_id
       LEFT JOIN prefixes p ON p.id = t.prefix_id
       WHERE t.is_deleted = 0 ORDER BY COALESCE(t.last_reply_at, t.created_at) DESC LIMIT 8`,
    );

    const latestUsers = await all(
      'SELECT id, username, avatar_color, created_at FROM users ORDER BY id DESC LIMIT 6',
    );

    res.render('index', {
      title: 'Форум',
      categories: catsOut,
      stats,
      recent,
      latestUsers,
    });
  } catch (err) {
    next(err);
  }
});

/* ================= Категория ================= */
router.get('/c/:slug', async (req, res, next) => {
  try {
    const allCats = await all('SELECT * FROM categories ORDER BY position, id');
    const cat = allCats.find((c) => c.slug === req.params.slug);
    if (!cat) return next();

    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = 20;
    const sort = ['new', 'views'].includes(req.query.sort) ? req.query.sort : 'active';
    const order =
      sort === 'new'
        ? 't.created_at DESC'
        : sort === 'views'
        ? 't.views DESC'
        : 't.is_pinned DESC, COALESCE(t.last_reply_at, t.created_at) DESC';

    // подразделы (прямые дети)
    const childIds = allCats.filter((c) => c.parent_id === cat.id).map((c) => c.id);
    const ownCounts = new Map();
    for (const row of await all(
      `SELECT c.id,
              (SELECT COUNT(*) FROM topics t WHERE t.category_id = c.id AND t.is_deleted = 0) topics,
              (SELECT COUNT(*) FROM posts p JOIN topics t ON t.id = p.topic_id
                WHERE t.category_id = c.id AND t.is_deleted = 0 AND p.is_deleted = 0) posts
       FROM categories c`,
    )) {
      ownCounts.set(row.id, { topics: Number(row.topics || 0), posts: Number(row.posts || 0) });
    }
    const deep = countsDeep(allCats, ownCounts);
    const subcats = allCats
      .filter((c) => c.parent_id === cat.id)
      .sort((a, b) => (a.position || 0) - (b.position || 0) || a.id - b.id)
      .map((c) => ({
        ...c,
        ...(deep.get(c.id) || { topics: 0, posts: 0 }),
        hasChildren: allCats.some((x) => x.parent_id === c.id),
      }));

    // темы самого раздела и всех вложенных (если включён фильтр)
    const includeSub = req.query.deep === '1';
    const scopeIds = cat.id ? [...(includeSub ? descendantIds(allCats, cat.id) : new Set([cat.id]))] : [];
    const scopePlaceholders = scopeIds.map(() => '?').join(',');

    const total = Number(
      (
        await get(
          `SELECT COUNT(*) c FROM topics WHERE category_id IN (${scopePlaceholders}) AND is_deleted = 0`,
          scopeIds,
        )
      )?.c || 0,
    );
    const topics = await all(
      `SELECT t.*, u.username, u.avatar_color, r.color role_color, r.name role_name,
              p.name prefix_name, p.color prefix_color, p.text_color prefix_text,
              lu.username last_user, c.name cat_name, c.color cat_color
       FROM topics t
       JOIN users u ON u.id = t.author_id
       LEFT JOIN roles r ON r.id = u.role_id
       LEFT JOIN prefixes p ON p.id = t.prefix_id
       LEFT JOIN users lu ON lu.id = t.last_reply_user_id
       JOIN categories c ON c.id = t.category_id
       WHERE t.category_id IN (${scopePlaceholders}) AND t.is_deleted = 0
       ORDER BY ${order}
       LIMIT ? OFFSET ?`,
      [...scopeIds, perPage, (page - 1) * perPage],
    );
    const prefixes = await all('SELECT * FROM prefixes ORDER BY position, id');
    const catPath = categoryPath(allCats, cat.id);
    const subCount = childIds.length;

    res.render('category', {
      title: cat.name,
      cat,
      catPath,
      topics,
      prefixes,
      subcats,
      subCount,
      includeSub,
      total,
      page,
      perPage,
      pages: Math.max(1, Math.ceil(total / perPage)),
      sort,
      emptyScope: scopeIds.length === 0,
    });
  } catch (err) {
    next(err);
  }
});

/* ================= Новая тема ================= */
async function topicFormData() {
  const allCats = await all('SELECT * FROM categories ORDER BY position, id');
  const tree = flattenTree(buildCategoryTree(allCats));
  const categories = tree.map((c) => ({ ...c, label: `${'— '.repeat(c.depth)}${c.name}` }));
  const prefixes = await all('SELECT * FROM prefixes ORDER BY position, id');
  return { categories, prefixes, allCats };
}

router.get('/new-topic', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    if (!hasPerm(req.currentUser, 'topic.create')) {
      return res.status(403).render('error', {
        title: 'Нет доступа',
        code: 403,
        message: 'У вас нет права создавать темы.',
      });
    }
    if (isMuted(req.currentUser)) {
      return res.status(403).render('error', {
        title: 'Мут',
        code: 403,
        message: 'Вам запрещено писать сообщения (мут).',
      });
    }
    const { categories, prefixes } = await topicFormData();
    res.render('new-topic', {
      title: 'Создать тему',
      categories,
      prefixes,
      selectedCategory: req.query.category || '',
      error: null,
      values: {},
    });
  } catch (err) {
    next(err);
  }
});

router.post('/new-topic', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    if (!hasPerm(req.currentUser, 'topic.create') || isMuted(req.currentUser)) {
      return res.status(403).render('error', {
        title: 'Нет доступа',
        code: 403,
        message: 'Создавать темы нельзя.',
      });
    }
    const { categories, prefixes, allCats } = await topicFormData();
    const catId = Number(req.body.category_id);
    const title = String(req.body.title || '').trim();
    const body = String(req.body.body || '').trim();
    const prefixId = req.body.prefix_id ? Number(req.body.prefix_id) : null;
    const values = { category_id: catId, title, body, prefix_id: prefixId };

    const fail = (msg, code = 400) =>
      res.status(code).render('new-topic', {
        title: 'Создать тему',
        categories,
        prefixes,
        selectedCategory: catId,
        error: msg,
        values,
      });

    const cat = allCats.find((c) => c.id === catId);
    if (!cat) return fail('Выберите раздел — он мог быть удалён. Обновите страницу.');
    if (title.length < 3 || title.length > 150) return fail('Заголовок: от 3 до 150 символов.');
    if (body.length < 10) return fail('Сообщение слишком короткое (минимум 10 символов).');
    if (prefixId && !prefixes.find((p) => p.id === prefixId)) return fail('Неверный префикс.');
    if (prefixId && !hasPerm(req.currentUser, 'topic.prefix')) {
      return fail('У вас нет права ставить префикс.');
    }

    const slug = slugify(title) + '-' + Date.now().toString(36).slice(-4);
    let result;
    try {
      result = await run(
        `INSERT INTO topics (category_id, author_id, prefix_id, title, slug, body, last_reply_at, last_reply_user_id)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'), ?)`,
        [catId, req.currentUser.id, prefixId, title, slug, body, req.currentUser.id],
      );
    } catch (e) {
      if (e.code === 'FK') {
        return res.status(409).render('error', {
          title: 'Не удалось создать тему',
          code: 409,
          message:
            'Одна из связанных записей больше не существует (например, раздел был удалён, или сессия устарела после пересоздания базы). Обновите страницу или войдите заново.',
        });
      }
      throw e;
    }
    const topicId = Number(result.lastInsertRowid);
    await run('UPDATE users SET posts_count = posts_count + 1 WHERE id = ?', [req.currentUser.id]);
    await logAction(req.currentUser.id, 'topic.create', `Создана тема #${topicId} «${title}»`, req.ipReal);
    res.redirectFlash(`/t/${topicId}-${slug}`, 'success', 'Тема успешно создана!');
  } catch (err) {
    next(err);
  }
});

/* ================= Тема ================= */
async function loadTopic(idOrSlug) {
  const match = String(idOrSlug).match(/^(\d+)(?:-|$)/);
  const id = match ? Number(match[1]) : null;
  const topic = await get(
    `SELECT t.*, u.username author_name, u.avatar_color author_color, r.color role_color, r.name role_name,
            p.name prefix_name, p.color prefix_color, p.text_color prefix_text,
            c.name cat_name, c.slug cat_slug, c.color cat_color
     FROM topics t
     JOIN users u ON u.id = t.author_id
     LEFT JOIN roles r ON r.id = u.role_id
     LEFT JOIN prefixes p ON p.id = t.prefix_id
     JOIN categories c ON c.id = t.category_id
     WHERE ${id ? 't.id = ?' : 't.slug = ?'}`,
    [id || String(idOrSlug)],
  );
  return topic;
}

router.get('/t/:id', async (req, res, next) => {
  try {
    const topic = await loadTopic(req.params.id);
    if (!topic || topic.is_deleted) return next();
    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = 15;
    const total = Number((await get('SELECT COUNT(*) c FROM posts WHERE topic_id = ? AND is_deleted = 0', [topic.id]))?.c || 0);
    const pages = Math.max(1, Math.ceil(total / perPage));
    if (page > pages) return res.redirect(`/t/${topic.id}-${topic.slug}?page=${pages}`);

    const posts = await all(
      `SELECT p.*, u.username, u.avatar_color, u.posts_count, u.reputation, u.created_at joined,
              r.color role_color, r.name role_name,
              (SELECT GROUP_CONCAT(rr.name, '||') FROM roles rr WHERE rr.id IN (SELECT value FROM json_each(u.secondary_roles))) extra_roles
       FROM posts p JOIN users u ON u.id = p.author_id
       LEFT JOIN roles r ON r.id = u.role_id
       WHERE p.topic_id = ? AND p.is_deleted = 0
       ORDER BY p.id ASC LIMIT ? OFFSET ?`,
      [topic.id, perPage, (page - 1) * perPage],
    );

    await run('UPDATE topics SET views = views + 1 WHERE id = ?', [topic.id]);

    const prefixes = hasPerm(req.currentUser, 'topic.prefix')
      ? await all('SELECT * FROM prefixes ORDER BY position, id')
      : [];
    const categories = hasPerm(req.currentUser, 'topic.move')
      ? (await topicFormData()).categories
      : [];

    res.render('topic', {
      title: topic.title,
      topic,
      posts,
      page,
      pages,
      prefixes,
      categories,
      canReply:
        req.currentUser &&
        hasPerm(req.currentUser, 'topic.reply') &&
        (!topic.is_closed || hasPerm(req.currentUser, 'topic.lock_overrides')) &&
        !isMuted(req.currentUser),
    });
  } catch (err) {
    next(err);
  }
});

/* ================= Ответ ================= */
router.post('/t/:id/reply', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const topic = await loadTopic(req.params.id);
    if (!topic || topic.is_deleted) return next();
    const back = `/t/${topic.id}-${topic.slug}${req.body.page ? `?page=${req.body.page}` : ''}`;

    if (!hasPerm(req.currentUser, 'topic.reply')) {
      return res.redirectFlash(back, 'error', 'У вас нет права отвечать.');
    }
    if (isMuted(req.currentUser)) {
      return res.redirectFlash(back, 'error', 'Вы в муте и не можете писать.');
    }
    if (topic.is_closed && !hasPerm(req.currentUser, 'topic.lock_overrides')) {
      return res.redirectFlash(back, 'error', 'Тема закрыта для ответов.');
    }
    const body = String(req.body.body || '').trim();
    if (body.length < 2) return res.redirectFlash(back, 'error', 'Слишком короткий ответ.');

    await run(
      `INSERT INTO posts (topic_id, author_id, body) VALUES (?, ?, ?)`,
      [topic.id, req.currentUser.id, body],
    );
    await run(
      `UPDATE topics SET replies_count = replies_count + 1, last_reply_at = datetime('now'), last_reply_user_id = ? WHERE id = ?`,
      [req.currentUser.id, topic.id],
    );
    await run('UPDATE users SET posts_count = posts_count + 1 WHERE id = ?', [req.currentUser.id]);
    if (topic.author_id !== req.currentUser.id) {
      await notify(topic.author_id, 'reply', `Новый ответ в теме «${topic.title}»`, `/t/${topic.id}-${topic.slug}`);
    }
    const lastPage = Math.max(
      1,
      Math.ceil((Number((await get('SELECT COUNT(*) c FROM posts WHERE topic_id=? AND is_deleted=0', [topic.id]))?.c || 1)) / 15),
    );
    res.redirect(`/t/${topic.id}-${topic.slug}?page=${lastPage}#post-last`);
  } catch (err) {
    next(err);
  }
});

/* ================= Редактирование темы ================= */
router.get('/t/:id/edit', async (req, res, next) => {
  try {
    const topic = await loadTopic(req.params.id);
    if (!topic || topic.is_deleted) return next();
    const isAuthor = req.currentUser && topic.author_id === req.currentUser.id;
    if (!isAuthor && !hasPerm(req.currentUser, 'topic.edit')) {
      return res.status(403).render('error', { title: 'Нет доступа', code: 403, message: 'Редактировать тему нельзя.' });
    }
    const { categories, prefixes } = await topicFormData();
    res.render('edit-topic', { title: `Редактировать: ${topic.title}`, topic, categories, prefixes, error: null });
  } catch (err) {
    next(err);
  }
});

router.post('/t/:id/edit', async (req, res, next) => {
  try {
    const topic = await loadTopic(req.params.id);
    if (!topic || topic.is_deleted) return next();
    const isAuthor = req.currentUser && topic.author_id === req.currentUser.id;
    if (!isAuthor && !hasPerm(req.currentUser, 'topic.edit')) {
      return res.status(403).render('error', { title: 'Нет доступа', code: 403, message: 'Редактировать тему нельзя.' });
    }
    const title = String(req.body.title || '').trim();
    const body = String(req.body.body || '').trim();
    if (title.length < 3 || body.length < 10) {
      const { categories, prefixes } = await topicFormData();
      return res.status(400).render('edit-topic', {
        title: `Редактировать: ${topic.title}`,
        topic: { ...topic, title, body },
        categories,
        prefixes,
        error: 'Заголовок от 3 символов, текст от 10.',
      });
    }
    const prefixId = req.body.prefix_id ? Number(req.body.prefix_id) : null;
    const canPrefix = hasPerm(req.currentUser, 'topic.prefix');
    const newPrefix = canPrefix && prefixId ? prefixId : topic.prefix_id;
    const newCat = hasPerm(req.currentUser, 'topic.move') && req.body.category_id
      ? Number(req.body.category_id)
      : topic.category_id;

    try {
      await run(
        `UPDATE topics SET title = ?, body = ?, prefix_id = ?, category_id = ?, edited_at = datetime('now'), edited_by = ? WHERE id = ?`,
        [title, body, newPrefix, newCat, req.currentUser.id, topic.id],
      );
    } catch (e) {
      if (e.code === 'FK') {
        return res.status(409).render('error', {
          title: 'Не удалось сохранить',
          code: 409,
          message: 'Раздел или префикс больше не существует. Обновите страницу.',
        });
      }
      throw e;
    }
    await logAction(req.currentUser.id, 'topic.edit', `Изменена тема #${topic.id}`, req.ipReal);
    res.redirectFlash(`/t/${topic.id}-${topic.slug}`, 'success', 'Тема обновлена.');
  } catch (err) {
    next(err);
  }
});

/* ================= Модерация темы ================= */
router.post('/t/:id/moderate', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const topic = await loadTopic(req.params.id);
    if (!topic) return next();
    const back = `/t/${topic.id}-${topic.slug}`;
    const action = String(req.body.action || '');

    const map = {
      close: 'topic.close',
      open: 'topic.close',
      pin: 'topic.pin',
      unpin: 'topic.pin',
      feature: 'topic.feature',
      unfeature: 'topic.feature',
      delete: 'topic.delete',
    };
    const need = map[action];
    if (!need) return res.redirectFlash(back, 'error', 'Неизвестное действие.');
    if (!hasPerm(req.currentUser, need)) {
      return res.redirectFlash(back, 'error', 'Недостаточно прав.');
    }

    if (action === 'close') await run(`UPDATE topics SET is_closed = 1 WHERE id = ?`, [topic.id]);
    if (action === 'open') await run(`UPDATE topics SET is_closed = 0 WHERE id = ?`, [topic.id]);
    if (action === 'pin') await run(`UPDATE topics SET is_pinned = 1 WHERE id = ?`, [topic.id]);
    if (action === 'unpin') await run(`UPDATE topics SET is_pinned = 0 WHERE id = ?`, [topic.id]);
    if (action === 'feature') await run(`UPDATE topics SET is_featured = 1 WHERE id = ?`, [topic.id]);
    if (action === 'unfeature') await run(`UPDATE topics SET is_featured = 0 WHERE id = ?`, [topic.id]);
    if (action === 'delete') {
      await run(`UPDATE topics SET is_deleted = 1 WHERE id = ?`, [topic.id]);
      await logAction(req.currentUser.id, 'topic.delete', `Удалена тема #${topic.id}`, req.ipReal);
      return res.redirectFlash(`/c/${topic.cat_slug}`, 'success', 'Тема удалена.');
    }

    await logAction(req.currentUser.id, `topic.${action}`, `Тема #${topic.id}`, req.ipReal);
    res.redirectFlash(back, 'success', 'Готово.');
  } catch (err) {
    next(err);
  }
});

/* ================= Префикс темы ================= */
router.post('/t/:id/prefix', async (req, res, next) => {
  try {
    if (!req.currentUser || !hasPerm(req.currentUser, 'topic.prefix')) return res.redirect('/login');
    const topic = await loadTopic(req.params.id);
    if (!topic) return next();
    const prefixId = req.body.prefix_id ? Number(req.body.prefix_id) : null;
    await run('UPDATE topics SET prefix_id = ? WHERE id = ?', [prefixId, topic.id]);
    res.redirectFlash(`/t/${topic.id}-${topic.slug}`, 'success', prefixId ? 'Префикс установлен.' : 'Префикс снят.');
  } catch (err) {
    next(err);
  }
});

/* ================= Перемещение темы ================= */
router.post('/t/:id/move', async (req, res, next) => {
  try {
    if (!req.currentUser || !hasPerm(req.currentUser, 'topic.move')) return res.redirect('/login');
    const topic = await loadTopic(req.params.id);
    if (!topic) return next();
    const catId = Number(req.body.category_id);
    const cat = await get('SELECT * FROM categories WHERE id = ?', [catId]);
    if (!cat) return res.redirectFlash(`/t/${topic.id}-${topic.slug}`, 'error', 'Раздел не найден.');
    try {
      await run('UPDATE topics SET category_id = ? WHERE id = ?', [catId, topic.id]);
    } catch (e) {
      if (e.code === 'FK') return res.redirectFlash(`/t/${topic.id}-${topic.slug}`, 'error', 'Раздел не найден.');
      throw e;
    }
    res.redirectFlash(`/t/${topic.id}-${topic.slug}`, 'success', `Тема перемещена в «${cat.name}».`);
  } catch (err) {
    next(err);
  }
});

/* ================= Ответы: редактирование/удаление ================= */
router.post('/post/:id/edit', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const post = await get(
      `SELECT p.*, t.slug topic_slug, t.id topic_id FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ?`,
      [req.params.id],
    );
    if (!post) return next();
    const isAuthor = post.author_id === req.currentUser.id;
    if (!isAuthor && !hasPerm(req.currentUser, 'post.edit')) {
      return res.redirectFlash(`/t/${post.topic_id}-${post.topic_slug}`, 'error', 'Нет прав на редактирование.');
    }
    const body = String(req.body.body || '').trim();
    if (body.length < 2) return res.redirectFlash(`/t/${post.topic_id}-${post.topic_slug}`, 'error', 'Пустое сообщение.');
    await run(`UPDATE posts SET body = ?, edited_at = datetime('now'), edited_by = ? WHERE id = ?`, [
      body,
      req.currentUser.id,
      post.id,
    ]);
    res.redirectFlash(`/t/${post.topic_id}-${post.topic_slug}`, 'success', 'Сообщение изменено.');
  } catch (err) {
    next(err);
  }
});

router.post('/post/:id/delete', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const post = await get(
      `SELECT p.*, t.slug topic_slug, t.id topic_id FROM posts p JOIN topics t ON t.id = p.topic_id WHERE p.id = ?`,
      [req.params.id],
    );
    if (!post) return next();
    const isAuthor = post.author_id === req.currentUser.id;
    if (!isAuthor && !hasPerm(req.currentUser, 'post.delete')) {
      return res.redirectFlash(`/t/${post.topic_id}-${post.topic_slug}`, 'error', 'Нет прав на удаление.');
    }
    await run('UPDATE posts SET is_deleted = 1 WHERE id = ?', [post.id]);
    await run(
      `UPDATE topics SET replies_count = MAX(0, replies_count - 1) WHERE id = ?`,
      [post.topic_id],
    );
    await logAction(req.currentUser.id, 'post.delete', `Удалён пост #${post.id}`, req.ipReal);
    res.redirectFlash(`/t/${post.topic_id}-${post.topic_slug}`, 'success', 'Сообщение удалено.');
  } catch (err) {
    next(err);
  }
});

/* ================= Жалоба ================= */
router.post('/report', async (req, res, next) => {
  try {
    if (!req.currentUser) return res.redirect('/login');
    const type = String(req.body.target_type || '');
    const targetId = Number(req.body.target_id);
    const reason = String(req.body.reason || '').trim();
    const back = String(req.body.back || '/');
    if (!['topic', 'post', 'user'].includes(type) || !targetId || reason.length < 5) {
      return res.redirectFlash(back, 'error', 'Опишите причину жалобы (минимум 5 символов).');
    }
    await run(
      'INSERT INTO reports (reporter_id, target_type, target_id, reason) VALUES (?, ?, ?, ?)',
      [req.currentUser.id, type, targetId, reason],
    );
    res.redirectFlash(back, 'success', 'Жалоба отправлена модерации.');
  } catch (err) {
    next(err);
  }
});

/* ================= Поиск ================= */
router.get('/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    let topics = [];
    let posts = [];
    if (q.length >= 2) {
      topics = await all(
        `SELECT t.id, t.title, t.slug, t.created_at, t.replies_count, c.name cat_name, c.color cat_color,
                u.username author, p.name prefix_name, p.color prefix_color
         FROM topics t JOIN categories c ON c.id = t.category_id JOIN users u ON u.id = t.author_id
         LEFT JOIN prefixes p ON p.id = t.prefix_id
         WHERE t.is_deleted = 0 AND (t.title LIKE ? OR t.body LIKE ?)
         ORDER BY t.is_pinned DESC, t.id DESC LIMIT 30`,
        [`%${q}%`, `%${q}%`],
      );
      posts = await all(
        `SELECT p.id, p.body, p.created_at, u.username, t.id topic_id, t.title topic_title, t.slug topic_slug
         FROM posts p JOIN users u ON u.id = p.author_id JOIN topics t ON t.id = p.topic_id
         WHERE p.is_deleted = 0 AND t.is_deleted = 0 AND p.body LIKE ? ORDER BY p.id DESC LIMIT 20`,
        [`%${q}%`],
      );
    }
    res.render('search', { title: 'Поиск', q, topics, posts, excerpt });
  } catch (err) {
    next(err);
  }
});

/* ================= Участники ================= */
router.get('/members', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim();
    const page = Math.max(1, Number(req.query.page) || 1);
    const perPage = 30;
    const where = q ? 'WHERE u.username LIKE ?' : '';
    const args = q ? [`%${q}%`] : [];
    const total = Number((await get(`SELECT COUNT(*) c FROM users u ${where}`, args))?.c || 0);
    const users = await all(
      `SELECT u.*, r.name role_name, r.color role_color, r.priority role_priority
       FROM users u LEFT JOIN roles r ON r.id = u.role_id
       ${where} ORDER BY r.priority DESC, u.id ASC LIMIT ? OFFSET ?`,
      [...args, perPage, (page - 1) * perPage],
    );
    res.render('members', {
      title: 'Участники',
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

export default router;
