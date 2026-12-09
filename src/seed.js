/**
 * Демо-данные: запускает схему, создаёт владельца и наполняет форум примерами.
 * Запуск: npm run seed   (безопасно — существующие записи не перезаписывает)
 */
import { get, run, ready, all } from './db.js';
import { hashPassword } from './security.js';
import { config } from './config.js';

const DEMO_USERS = [
  { name: 'Sheriff_Cole', role: 'Модератор', bio: 'Шериф округа Либерти. Следим за порядком.', color: '#3b82f6' },
  { name: 'Neon_Raven', role: 'Пользователь', bio: 'Игрок с 2023 года, люблю дрифт.', color: '#a855f7' },
  { name: 'Medic_Anna', role: 'Пользователь', bio: 'EMS Liberty State. Спасаю жизни.', color: '#22c55e' },
  { name: 'Ghost_77', role: 'Пользователь', bio: 'Ночной гонщик.', color: '#f97316' },
];

const DEMO_TOPICS = [
  {
    cat: 'official',
    prefix: 'Объявление',
    title: 'Обновление 4.2 — что нового',
    body: 'Всем привет!\n\nМы выпустили крупное обновление:\n\n- Новый район Downtown\n- Переработана система работ\n- Исправлены баги с транспортом\n\n[b]Сервер перезапустится в 20:00 по МСК.[/b]',
    author: 0,
    pinned: 1,
    replies: [
      'Отличное обновление, спасибо команде!',
      'А когда добавят новые машины?',
    ],
  },
  {
    cat: 'official',
    prefix: 'Правила',
    title: 'Правила форума — обязательны к прочтению',
    body: '1. Уважайте друг друга.\n2. Запрещён спам и флуд в тематических разделах.\n3. Запрещены оскорбления и разжигание конфликтов.\n4. Жалобы подаются только в разделе «Заявки и жалобы».\n\nЗа нарушения — предупреждения и баны.',
    author: 0,
    pinned: 1,
    replies: ['Ознакомился.'],
  },
  {
    cat: 'community',
    prefix: 'Обсуждение',
    title: 'Какая ваша любимая работа на сервере?',
    body: 'Интересно узнать, чем вы зарабатываете в штате. Я лично катал курьером, но теперь хочу попробовать полицию.',
    author: 1,
    replies: [
      'EMS — лучшая работа, каждый день что-то новое.',
      'Механик в автосервисе, топ за свои деньги.',
      'Дальнобойщик, спокойно и прибыльно.',
    ],
  },
  {
    cat: 'applications',
    prefix: 'Заявка',
    title: 'Заявка на должность модератора — Neon_Raven',
    body: '1. Имя: Neon_Raven\n2. Возраст: 19\n3. Опыт: 2 года администрирования RP-серверов\n4. Онлайн: 5–7 часов в день\n\nГотов помогать проекту и следить за порядком.',
    author: 1,
    replies: ['Заявка на рассмотрении администрацией.'],
  },
  {
    cat: 'tech',
    prefix: 'Баг',
    title: 'Баг с текстурой транспорта на Downtown',
    body: 'При въезде в Downtown у машин пропадают текстуры. Помогает только перезаход.\n\n[code]F8 -> reconnect[/code] — временно решает проблему.',
    author: 3,
    replies: ['Подтверждаю, у меня тоже самое.', 'Передали разработчикам.'],
  },
  {
    cat: 'offtopic',
    prefix: 'Вопрос',
    title: 'Кто идёт на ивент в субботу?',
    body: 'В субботу в 21:00 будет гонка по шоссе. Кто участвует? Собираем команды!',
    author: 2,
    replies: ['Я в деле!', 'Плюсую, возьму свою тачку.'],
  },
];

async function userByName(name) {
  return get('SELECT * FROM users WHERE username_lower = ?', [name.toLowerCase()]);
}

async function main() {
  await ready();
  console.log('Схема готова.');

  const admin = await userByName(config.defaultAdmin.username);
  if (!admin) throw new Error('Владелец не создан — проверьте seedDefaults');
  console.log(`Владелец: ${admin.username} (id ${admin.id})`);

  // Роли
  const roles = Object.fromEntries((await all('SELECT * FROM roles')).map((r) => [r.name, r]));
  const created = [admin.id];

  for (const u of DEMO_USERS) {
    let existing = await userByName(u.name);
    if (!existing) {
      const res = await run(
        `INSERT INTO users (username, username_lower, password_hash, role_id, avatar_color, bio, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, datetime('now'))`,
        [
          u.name,
          u.name.toLowerCase(),
          hashPassword('qwerty123'),
          roles[u.role]?.id || roles['Пользователь']?.id || null,
          u.color,
          u.bio,
        ],
      );
      existing = { id: Number(res.lastInsertRowid), username: u.name };
      console.log(`  + пользователь ${u.name} (пароль qwerty123)`);
    } else {
      console.log(`  = пользователь ${u.name} уже есть`);
    }
    created.push(existing.id);
  }

  const cats = Object.fromEntries((await all('SELECT * FROM categories')).map((c) => [c.slug, c]));
  const prefixes = Object.fromEntries((await all('SELECT * FROM prefixes')).map((p) => [p.name, p]));

  let made = 0;
  for (const t of DEMO_TOPICS) {
    const exists = await get('SELECT id FROM topics WHERE title = ?', [t.title]);
    if (exists) {
      console.log(`  = тема «${t.title}» уже есть`);
      continue;
    }
    const cat = cats[t.cat];
    if (!cat) continue;
    const slug = t.title
      .toLowerCase()
      .replace(/[^a-zа-я0-9]+/gi, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    const authorId = created[(t.author % (created.length - 1)) + 1] || admin.id;
    const res = await run(
      `INSERT INTO topics (category_id, author_id, prefix_id, title, slug, body, is_pinned, last_reply_at, last_reply_user_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), ?)`,
      [cat.id, authorId, prefixes[t.prefix]?.id || null, t.title, slug, t.body, t.pinned ? 1 : 0, authorId],
    );
    const topicId = Number(res.lastInsertRowid);
    let count = 0;
    for (let i = 0; i < (t.replies || []).length; i++) {
      const replyAuthor = created[(i + 1) % created.length];
      await run('INSERT INTO posts (topic_id, author_id, body) VALUES (?, ?, ?)', [
        topicId,
        replyAuthor,
        t.replies[i],
      ]);
      count++;
    }
    await run(
      'UPDATE topics SET replies_count = ?, last_reply_user_id = ? WHERE id = ?',
      [count, count ? created[count % created.length] : authorId, topicId],
    );
    made++;
    console.log(`  + тема «${t.title}»`);
  }

  await run(`UPDATE users SET posts_count = (SELECT COUNT(*) FROM posts WHERE posts.author_id = users.id)`);
  console.log(`\nГотово: добавлено тем — ${made}.`);
  console.log(`Вход владельца: ${config.defaultAdmin.username} / ${config.defaultAdmin.password}`);
  console.log('Пароль демо-пользователей: qwerty123\n');
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('Ошибка сида:', e);
    process.exit(1);
  });
