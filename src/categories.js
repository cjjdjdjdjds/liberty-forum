/**
 * Работа с иерархией разделов (неограниченная вложенность):
 * Фракции → Гос. фракции → Полиция → темы
 */

/** Дерево из плоского списка (дети в children, сортировка position, id) */
export function buildCategoryTree(rows) {
  const byId = new Map(rows.map((r) => [r.id, { ...r, children: [], depth: 0 }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parent_id ? byId.get(node.parent_id) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortRec = (list) => {
    list.sort((a, b) => (a.position || 0) - (b.position || 0) || a.id - b.id);
    list.forEach((n) => sortRec(n.children));
  };
  sortRec(roots);
  // глубина
  const walk = (list, depth) => {
    for (const n of list) {
      n.depth = depth;
      walk(n.children, depth + 1);
    }
  };
  walk(roots, 0);
  return roots;
}

/** Плоский список с отступами: [{ ...cat, depth, label }] */
export function flattenTree(tree, out = []) {
  for (const node of tree) {
    out.push({ ...node, label: `${'— '.repeat(node.depth)}${node.name}` });
    flattenTree(node.children, out);
  }
  return out;
}

/** Путь от корня до раздела включительно: [root, ..., cat] */
export function categoryPath(rows, id) {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const path = [];
  let cur = byId.get(id);
  const guard = new Set();
  while (cur && !guard.has(cur.id)) {
    guard.add(cur.id);
    path.unshift(cur);
    cur = cur.parent_id ? byId.get(cur.parent_id) : null;
  }
  return path;
}

/** Все id раздела и его потомков */
export function descendantIds(rows, id) {
  const childrenOf = new Map();
  for (const r of rows) {
    if (!r.parent_id) continue;
    if (!childrenOf.has(r.parent_id)) childrenOf.set(r.parent_id, []);
    childrenOf.get(r.parent_id).push(r.id);
  }
  const out = new Set();
  const stack = [Number(id)];
  while (stack.length) {
    const cur = stack.pop();
    if (out.has(cur)) continue;
    out.add(cur);
    for (const ch of childrenOf.get(cur) || []) stack.push(ch);
  }
  return out;
}

/** Проверка: можно ли назначить parentId разделу (без циклов и самоссылок) */
export function canSetParent(rows, categoryId, parentId) {
  if (!parentId) return { ok: true };
  if (!rows.some((r) => r.id === Number(parentId))) return { ok: false, error: 'Родительский раздел не найден.' };
  if (Number(parentId) === Number(categoryId)) return { ok: false, error: 'Раздел не может быть родителем сам себе.' };
  if (!categoryId) return { ok: true };
  const descendants = descendantIds(rows, categoryId);
  if (descendants.has(Number(parentId))) {
    return { ok: false, error: 'Нельзя вложить раздел в его собственный подраздел.' };
  }
  return { ok: true };
}

/** Счётчики тем/сообщений для всего дерева (с учётом потомков) */
export function countsDeep(rows, countsByCat) {
  const result = new Map();
  const compute = (id) => {
    let topics = 0;
    let posts = 0;
    for (const r of rows) {
      if (r.parent_id === id) {
        const sub = compute(r.id);
        topics += sub.topics;
        posts += sub.posts;
      }
    }
    const own = countsByCat.get(id) || { topics: 0, posts: 0 };
    topics += own.topics;
    posts += own.posts;
    const res = { topics, posts };
    result.set(id, res);
    return res;
  };
  for (const r of rows) if (!r.parent_id) compute(r.id);
  return result;
}
