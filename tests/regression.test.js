/**
 * Регресс-тесты (без внешних зависимостей): npm test
 * Проверяют баг, из-за которого user.id подменялся id сессии.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { hashPassword, verifyPassword, sha256, signCookie, unsignCookie } from '../src/security.js';
import { slugify, renderBody, escapeHtml } from '../src/helpers.js';
import { buildCategoryTree, categoryPath, descendantIds, canSetParent } from '../src/categories.js';
import { PERMISSION_KEYS, hasPerm } from '../src/permissions.js';

const results = [];
async function test(name, fn) {
  try {
    await fn();
    results.push(['✅', name]);
  } catch (e) {
    results.push(['❌', name, e.message]);
    process.exitCode = 1;
  }
}

/* ---------- loadUser: SQL не должен давать дублей имён ---------- */
await test('loadUser выбирает только пользователя (нет s.*)', async () => {
  const src = await import('node:fs').then((fs) =>
    fs.readFileSync(new URL('../src/auth.js', import.meta.url), 'utf8'),
  );
  const sqlBlock = src.slice(
    src.indexOf('const row = await get('),
    src.indexOf('if (!row) return null'),
  );
  assert.ok(sqlBlock.includes('SELECT u.* FROM sessions s'), 'ожидается SELECT u.*');
  assert.ok(!/\bSELECT\s+s\.\*/i.test(sqlBlock), 'нельзя выбирать s.* — это перетирает user.id');
  // в запросе должен быть ровно один звёздочный селектор — по пользователю
  const stars = (sqlBlock.match(/\b[a-z]\.\*/gi) || []).map((x) => x.toLowerCase());
  assert.deepEqual(stars, ['u.*'], `звёздочных селекторов должно быть ровно ['u.*'], а есть ${JSON.stringify(stars)}`);
});

await test('нет дублей id в JOIN sessions/users', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../src/auth.js', import.meta.url), 'utf8');
  assert.ok(!/s\.id\s+as\s+session_id/i.test(src), 'лишний session_id из старого запроса должен быть убран');
  // страховка от подмены id
  assert.ok(src.includes('user.id = Number(row.id)'));
});

/* ---------- Безопасность ---------- */
await test('пароли хешируются и проверяются', () => {
  const hash = hashPassword('lokaloka1472');
  assert.ok(hash.startsWith('scrypt$'));
  assert.ok(verifyPassword('lokaloka1472', hash));
  assert.ok(!verifyPassword('неверный', hash));
  assert.ok(!verifyPassword('lokaloka1472', 'мусор'));
});

await test('подпись cookie проверяется и подделка отклоняется', () => {
  const signed = signCookie('token123', 'secret');
  assert.equal(unsignCookie(signed, 'secret'), 'token123');
  assert.equal(unsignCookie(signed, 'другой-секрет'), null);
  assert.equal(unsignCookie('token123.подделка', 'secret'), null);
  assert.equal(sha256('x').length, 64);
});

/* ---------- Права ---------- */
await test('суперадмин проходит любую проверку', () => {
  const admin = { is_superadmin: 1, perms: [] };
  for (const perm of PERMISSION_KEYS) assert.ok(hasPerm(admin, perm), `должно быть право ${perm}`);
});

await test('гость и обычный пользователь ограничены', () => {
  assert.equal(hasPerm(null, 'topic.create'), false);
  const user = { is_superadmin: 0, perms: ['topic.create', 'topic.reply'] };
  assert.ok(hasPerm(user, 'topic.create'));
  assert.equal(hasPerm(user, 'moderation.ban'), false);
  assert.equal(hasPerm(user, 'role.create'), false);
});

/* ---------- Дерево разделов ---------- */
const cats = [
  { id: 1, name: 'Фракции', parent_id: null, position: 1 },
  { id: 2, name: 'Гос. фракции', parent_id: 1, position: 1 },
  { id: 3, name: 'Полиция', parent_id: 2, position: 1 },
  { id: 4, name: 'EMS', parent_id: 2, position: 2 },
];

await test('дерево разделов строится с глубиной', () => {
  const tree = buildCategoryTree(cats);
  assert.equal(tree.length, 1);
  assert.equal(tree[0].children[0].name, 'Гос. фракции');
  assert.equal(tree[0].children[0].children[0].depth, 2);
});

await test('путь и потомки считаются верно', () => {
  assert.deepEqual(categoryPath(cats, 3).map((c) => c.name), ['Фракции', 'Гос. фракции', 'Полиция']);
  assert.deepEqual([...descendantIds(cats, 2)].sort(), [2, 3, 4]);
});

await test('нельзя вложить раздел в своего потомка', () => {
  assert.equal(canSetParent(cats, 1, 3).ok, false);
  assert.equal(canSetParent(cats, 3, 1).ok, true);
  assert.equal(canSetParent(cats, 3, 3).ok, false);
});

/* ---------- Текст ---------- */
await test('bb-код экранируется от XSS', () => {
  const html = renderBody('[b]<script>alert(1)</script>[/b]');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(html.includes('<strong>'));
  assert.equal(escapeHtml('<img src=x onerror=1>'), '&lt;img src=x onerror=1&gt;');
});

await test('slugify транслитерирует кириллицу', () => {
  assert.equal(slugify('Полиция LSPD'), 'policiya-lspd');
  assert.ok(/^[a-z0-9-]+$/.test(slugify('Фракции и банды')));
});

/* ---------- Отчёт ---------- */
console.log('\nРегресс-тесты:\n');
for (const [icon, name, err] of results) {
  console.log(`  ${icon} ${name}${err ? `\n      └─ ${err}` : ''}`);
}
const failed = results.filter((r) => r[0] === '❌').length;
console.log(`\n${results.length - failed}/${results.length} прошло${failed ? `, ПРОВАЛЕНО: ${failed}` : ''}\n`);
