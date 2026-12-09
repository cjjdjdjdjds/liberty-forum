/**
 * Починка данных, испорченных старым багом в loadUser()
 * (в user.id попадал id СЕССИИ => автор темы/поста мог записаться не тем числом).
 *
 * Восстановление: если author_id не существует среди users, но совпадает с id
 * сессии — берём user_id этой сессии.
 *
 * Запуск:
 *   npm run repair          — только показать, что будет исправлено (dry-run)
 *   npm run repair -- --apply  — применить изменения
 */
import { all, get, run, ready } from './db.js';
import { dbDiagnostics } from './config.js';

const APPLY = process.argv.includes('--apply');

async function main() {
  await ready();
  const diag = dbDiagnostics();
  console.log(`Источник БД: ${diag.source} · ${diag.url}`);
  console.log(APPLY ? 'РЕЖИМ: применение изменений\n' : 'РЕЖИМ: только проверка (добавьте -- --apply, чтобы исправить)\n');

  const broken = {
    topics: await all(
      `SELECT t.id, t.author_id, t.title FROM topics t
        LEFT JOIN users u ON u.id = t.author_id
        WHERE u.id IS NULL ORDER BY t.id`,
    ),
    posts: await all(
      `SELECT p.id, p.author_id, p.topic_id FROM posts p
        LEFT JOIN users u ON u.id = p.author_id
        WHERE u.id IS NULL ORDER BY p.id`,
    ),
    topicLastReply: await all(
      `SELECT t.id, t.last_reply_user_id FROM topics t
        LEFT JOIN users u ON u.id = t.last_reply_user_id
        WHERE t.last_reply_user_id IS NOT NULL AND u.id IS NULL`,
    ),
    audit: await all(
      `SELECT l.id, l.actor_id, l.action FROM audit_log l
        LEFT JOIN users u ON u.id = l.actor_id
        WHERE l.actor_id IS NOT NULL AND u.id IS NULL ORDER BY l.id`,
    ),
    notifications: await all(
      `SELECT n.id, n.user_id FROM notifications n
        LEFT JOIN users u ON u.id = n.user_id
        WHERE u.id IS NULL`,
    ),
  };

  const total =
    broken.topics.length +
    broken.posts.length +
    broken.topicLastReply.length +
    broken.audit.length +
    broken.notifications.length;

  if (!total) {
    console.log('✅ Битых ссылок на пользователей не найдено — данные в порядке.');
    return;
  }

  console.log(`Найдено проблем: ${total}`);
  for (const [name, rows] of Object.entries(broken)) {
    if (!rows.length) continue;
    console.log(`\n${name}: ${rows.length}`);
    for (const r of rows.slice(0, 20)) console.log('  ', JSON.stringify(r));
    if (rows.length > 20) console.log(`   … ещё ${rows.length - 20}`);
  }

  /** id сессии -> user_id (именно так баг подменял автора) */
  async function resolveUser(id) {
    const session = await get('SELECT user_id FROM sessions WHERE id = ?', [id]);
    if (session?.user_id) {
      const exists = await get('SELECT id FROM users WHERE id = ?', [session.user_id]);
      if (exists) return { userId: Number(session.user_id), how: `по сессии #${id}` };
    }
    return { userId: null, how: 'не найдено' };
  }

  let fixed = 0;
  let skipped = 0;

  for (const t of broken.topics) {
    const { userId, how } = await resolveUser(t.author_id);
    if (!userId) {
      console.log(`  ⚠ тема #${t.id} «${t.title}»: автора восстановить не удалось (author_id=${t.author_id})`);
      skipped++;
      continue;
    }
    console.log(`  → тема #${t.id} «${t.title}»: author_id ${t.author_id} → ${userId} (${how})`);
    if (APPLY) await run('UPDATE topics SET author_id = ? WHERE id = ?', [userId, t.id]);
    fixed++;
  }

  for (const p of broken.posts) {
    const { userId, how } = await resolveUser(p.author_id);
    if (!userId) {
      console.log(`  ⚠ пост #${p.id}: автора восстановить не удалось (author_id=${p.author_id})`);
      skipped++;
      continue;
    }
    console.log(`  → пост #${p.id} (тема #${p.topic_id}): author_id ${p.author_id} → ${userId} (${how})`);
    if (APPLY) await run('UPDATE posts SET author_id = ? WHERE id = ?', [userId, p.id]);
    fixed++;
  }

  for (const t of broken.topicLastReply) {
    const { userId } = await resolveUser(t.last_reply_user_id);
    if (!userId) continue;
    console.log(`  → тема #${t.id}: last_reply_user_id ${t.last_reply_user_id} → ${userId}`);
    if (APPLY) await run('UPDATE topics SET last_reply_user_id = ? WHERE id = ?', [userId, t.id]);
    fixed++;
  }

  for (const l of broken.audit) {
    const { userId } = await resolveUser(l.actor_id);
    if (!userId) continue;
    if (APPLY) await run('UPDATE audit_log SET actor_id = ? WHERE id = ?', [userId, l.id]);
    fixed++;
  }

  for (const n of broken.notifications) {
    if (APPLY) await run('DELETE FROM notifications WHERE id = ?', [n.id]);
    fixed++;
  }

  console.log(
    `\n${APPLY ? 'Исправлено' : 'Будет исправлено'}: ${fixed}${skipped ? ` · пропущено: ${skipped}` : ''}`,
  );
  if (!APPLY) console.log('Ничего не изменено. Для применения: npm run repair -- --apply');
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error('Ошибка:', e.message);
    process.exit(1);
  });
