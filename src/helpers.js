import { all, get } from './db.js';
import { PERMISSION_GROUPS, PERMISSIONS, hasPerm } from './permissions.js';

export function slugify(text) {
  return (
    String(text)
      .toLowerCase()
      .replace(/[а-яё]/g, (ch) => {
        const map = {
          а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i',
          й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't',
          у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '',
          э: 'e', ю: 'yu', я: 'ya',
        };
        return map[ch] ?? '';
      })
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 80) || 'topic'
  );
}

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];

export function formatDate(value) {
  if (!value) return '—';
  const d = new Date(String(value).includes('T') ? value : String(value).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return '—';
  const now = Date.now();
  const diff = Math.floor((now - d.getTime()) / 1000);
  if (diff >= 0 && diff < 60) return 'только что';
  if (diff >= 60 && diff < 3600) return `${Math.floor(diff / 60)} мин. назад`;
  if (diff >= 3600 && diff < 86400) return `${Math.floor(diff / 3600)} ч. назад`;
  if (diff >= 86400 && diff < 604800) return `${Math.floor(diff / 86400)} дн. назад`;
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm}`;
}

export function formatFullDate(value) {
  if (!value) return '—';
  const d = new Date(String(value).includes('T') ? value : String(value).replace(' ', 'T') + 'Z');
  if (Number.isNaN(d.getTime())) return '—';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}, ${hh}:${mm}`;
}

const NAMES = [
  'Phantom', 'Void', 'Shadow', 'Neon', 'Crimson', 'Frost', 'Storm', 'Raven', 'Ghost', 'Blaze',
  'Nova', 'Echo', 'Onyx', 'Zenith', 'Rogue', 'Pixel', 'Nitro', 'Lunar', 'Titan', 'Vortex',
];
const SUFFIX = ['X', 'RP', '77', '01', 'Z', 'HD', 'Pro', 'GG', 'Prime', 'Zero'];

export function colorFromUsername(name) {
  const hues = [210, 260, 320, 350, 20, 45, 90, 140, 175, 190, 230, 285];
  let sum = 0;
  for (const ch of String(name)) sum = (sum * 31 + ch.charCodeAt(0)) % 100000;
  const h = hues[sum % hues.length];
  return `hsl(${h} 70% 55%)`;
}

export function initials(name) {
  return String(name || '?')
    .replace(/[^\p{L}\p{N}_ ]/gu, '')
    .split(/[_\s]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join('');
}

export function excerpt(text, len = 160) {
  const clean = String(text || '')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.length > len ? clean.slice(0, len).trimEnd() + '…' : clean;
}

/** Простейший безопасный «markdown-lite» рендер (без XSS) */
export function renderBody(text) {
  const esc = String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

  let html = esc
    .replace(/\[b\]([\s\S]+?)\[\/b\]/gi, '<strong>$1</strong>')
    .replace(/\[i\]([\s\S]+?)\[\/i\]/gi, '<em>$1</em>')
    .replace(/\[u\]([\s\S]+?)\[\/u\]/gi, '<u>$1</u>')
    .replace(/\[s\]([\s\S]+?)\[\/s\]/gi, '<s>$1</s>')
    .replace(/\[code\]([\s\S]+?)\[\/code\]/gi, '<code>$1</code>')
    .replace(/\[quote\]([\s\S]+?)\[\/quote\]/gi, '<blockquote>$1</blockquote>')
    .replace(/\[color=(#[0-9a-f]{3,8})\]([\s\S]+?)\[\/color\]/gi, '<span style="color:$1">$2</span>')
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|\s)\*([^*\n]+)\*/g, '$1<em>$2</em>')
    .replace(/`([^`\n]+)`/g, '<code>$1</code>')
    .replace(/\[url=(https?:\/\/[^\s\]]+)\]([\s\S]+?)\[\/url\]/gi, '<a href="$1" target="_blank" rel="noopener nofollow">$2</a>')
    .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/gi, '$1<a href="$2" target="_blank" rel="noopener nofollow">$2</a>');

  // списки
  const lines = html.split(/\r?\n/);
  const out = [];
  let inList = false;
  for (const line of lines) {
    if (/^\s*[-*]\s+/.test(line)) {
      if (!inList) {
        out.push('<ul>');
        inList = true;
      }
      out.push(`<li>${line.replace(/^\s*[-*]\s+/, '')}</li>`);
    } else {
      if (inList) {
        out.push('</ul>');
        inList = false;
      }
      out.push(line);
    }
  }
  if (inList) out.push('</ul>');
  html = out.join('\n');

  const blocks = html
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) =>
      /^<(ul|blockquote|code)/.test(b) ? b : `<p>${b.replace(/\n/g, '<br>')}</p>`,
    );
  return blocks.join('\n');
}

export function userLink(user, cls = '') {
  if (!user) return '<span class="muted">Гость</span>';
  const name = escapeHtml(user.username);
  const color = user.primaryRole?.color || colorFromUsername(user.username);
  return `<a class="user-link ${cls}" href="/u/${encodeURIComponent(user.username)}" style="--u-color:${color}"><span class="mini-avatar" style="background:${color}">${initials(
    user.username,
  )}</span><span>${name}</span></a>`;
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export async function getSettings() {
  const rows = await all('SELECT key, value FROM settings');
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

export async function setSetting(key, value) {
  const { run } = await import('./db.js');
  await run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', [
    key,
    String(value ?? ''),
  ]);
}

export async function logAction(actorId, action, details, ip) {
  const { run } = await import('./db.js');
  await run('INSERT INTO audit_log (actor_id, action, details, ip) VALUES (?, ?, ?, ?)', [
    actorId || null,
    action,
    details || '',
    ip || '',
  ]);
}

export async function notify(userId, type, text, link) {
  const { run } = await import('./db.js');
  if (!userId) return;
  await run('INSERT INTO notifications (user_id, type, text, link) VALUES (?, ?, ?, ?)', [
    userId,
    type,
    text,
    link || null,
  ]);
}

export function isBanned(user) {
  if (!user) return false;
  if (!user.is_banned) return false;
  if (user.ban_until) {
    const until = new Date(String(user.ban_until).includes('T') ? user.ban_until : user.ban_until + 'Z');
    if (until.getTime() < Date.now()) return false;
  }
  return true;
}

export function isMuted(user) {
  if (!user) return false;
  if (!user.is_muted) return false;
  if (user.mute_until) {
    const until = new Date(String(user.mute_until).includes('T') ? user.mute_until : user.mute_until + 'Z');
    if (until.getTime() < Date.now()) return false;
  }
  return true;
}

export function csrfToken(req) {
  return req.csrfToken;
}

export function can(user, perm) {
  return hasPerm(user, perm);
}

export { PERMISSIONS, PERMISSION_GROUPS, hasPerm };
