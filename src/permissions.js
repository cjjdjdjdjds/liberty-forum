/**
 * Реестр прав форума.
 * superadmin — всё; у ролей — набор галочек.
 */
export const PERMISSIONS = [
  // ——— Модерация ———
  { key: 'moderation.warn', group: 'Модерация', label: 'Выдавать предупреждения', desc: 'Предупреждать пользователей' },
  { key: 'moderation.ban', group: 'Модерация', label: 'Банить пользователей', desc: 'Временные и бессрочные баны' },
  { key: 'moderation.unban', group: 'Модерация', label: 'Разбанивать', desc: 'Снимать баны' },
  { key: 'moderation.mute', group: 'Модерация', label: 'Мутить (запрет письма)', desc: 'Пользователь не может писать' },
  { key: 'moderation.notes', group: 'Модерация', label: 'Смотреть и писать заметки', desc: 'Внутренние заметки о пользователе' },

  // ——— Темы ———
  { key: 'topic.create', group: 'Темы', label: 'Создавать темы', desc: 'Базовое право любого пользователя' },
  { key: 'topic.reply', group: 'Темы', label: 'Отвечать в темах', desc: 'Базовое право' },
  { key: 'topic.edit', group: 'Темы', label: 'Редактировать темы', desc: 'Свои — автору, чужие — модератору' },
  { key: 'topic.delete', group: 'Темы', label: 'Удалять темы', desc: 'Восстановимые при желании' },
  { key: 'topic.close', group: 'Темы', label: 'Закрывать/открывать темы', desc: 'Блокировка ответов' },
  { key: 'topic.pin', group: 'Темы', label: 'Закреплять темы', desc: 'Вверх списка' },
  { key: 'topic.feature', group: 'Темы', label: 'Выделять темы (feature)', desc: 'Подсветка важных тем' },
  { key: 'topic.move', group: 'Темы', label: 'Перемещать темы', desc: 'В другой раздел' },
  { key: 'topic.prefix', group: 'Темы', label: 'Выбирать префиксы', desc: 'Ставить префикс темы' },
  { key: 'topic.lock_overrides', group: 'Темы', label: 'Игнорировать закрытие темы', desc: 'Отвечать в закрытых темах' },
  { key: 'post.edit', group: 'Темы', label: 'Редактировать ответы', desc: 'Чужие ответы — модератору' },
  { key: 'post.delete', group: 'Темы', label: 'Удалять ответы', desc: 'Чужие ответы — модератору' },

  // ——— Структура ———
  { key: 'category.create', group: 'Разделы', label: 'Создавать категории', desc: 'Новые разделы форума' },
  { key: 'category.edit', group: 'Разделы', label: 'Редактировать категории', desc: 'Названия, описания, позиции' },
  { key: 'category.delete', group: 'Разделы', label: 'Удалять категории', desc: 'Только пустые или с переносом' },
  { key: 'prefix.manage', group: 'Разделы', label: 'Управлять префиксами', desc: 'Создавать префиксы и цвета' },
  { key: 'forum.settings', group: 'Администрирование', label: 'Настройки форума', desc: 'Название, описание, объявления' },

  // ——— Пользователи ———
  { key: 'user.view', group: 'Пользователи', label: 'Смотреть профили', desc: 'Базовое право' },
  { key: 'user.edit', group: 'Пользователи', label: 'Редактировать пользователей', desc: 'Профиль, статус' },
  { key: 'user.rank', group: 'Пользователи', label: 'Выдавать роли', desc: 'Менять роли пользователей' },
  { key: 'user.password', group: 'Пользователи', label: 'Сбрасывать пароли', desc: 'Смена пароля без старого' },
  { key: 'user.delete', group: 'Пользователи', label: 'Удалять пользователей', desc: 'Безвозвратно' },
  { key: 'user.see_ips', group: 'Пользователи', label: 'Видеть IP / входы', desc: 'Приватная информация' },

  // ——— Роли ———
  { key: 'role.create', group: 'Роли', label: 'Создавать роли', desc: 'Новые группы прав' },
  { key: 'role.edit', group: 'Роли', label: 'Редактировать роли', desc: 'Названия, цвета, права' },
  { key: 'role.delete', group: 'Роли', label: 'Удалять роли', desc: 'Кроме системных' },
  { key: 'role.assign', group: 'Роли', label: 'Назначать роли', desc: 'Выдавать роли пользователям' },

  // ——— Прочее ———
  { key: 'admin.panel', group: 'Администрирование', label: 'Доступ в админ-панель', desc: 'Открывать /admin' },
  { key: 'admin.logs', group: 'Администрирование', label: 'Журнал действий', desc: 'Аудит модерации' },
  { key: 'report.handle', group: 'Модерация', label: 'Рассматривать жалобы', desc: 'Очередь жалоб' },
];

export const PERMISSION_KEYS = PERMISSIONS.map((p) => p.key);

export const PERMISSION_GROUPS = PERMISSIONS.reduce((acc, p) => {
  (acc[p.group] ||= []).push(p);
  return acc;
}, {});

/** Права обычного пользователя по умолчанию */
export const DEFAULT_USER_PERMS = [
  'topic.create',
  'topic.reply',
  'topic.edit',
  'topic.prefix',
  'user.view',
];

/** Права гостя */
export const GUEST_PERMS = [];

/** Все права — для суперадмина */
export const ALL_PERMS = PERMISSION_KEYS;

export function hasPerm(user, perm) {
  if (!user) return GUEST_PERMS.includes(perm);
  if (user.is_superadmin) return true;
  return Array.isArray(user.perms) && user.perms.includes(perm);
}

export function hasAny(user, perms = []) {
  return perms.some((p) => hasPerm(user, p));
}
