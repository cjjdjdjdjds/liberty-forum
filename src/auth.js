import { config } from './config.js';
import { all, get, normalizeRole, normalizeUser, run } from './db.js';
import { randomToken, sha256, signCookie, unsignCookie } from './security.js';

const COOKIE = config.sessionCookie;

function parseCookies(header = '') {
  const out = {};
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

export function getSessionUser(req) {
  return req.currentUser || null;
}

export async function loadUser(req) {
  const cookies = parseCookies(req.headers.cookie);
  const raw = cookies[COOKIE];
  const token = unsignCookie(raw, config.sessionSecret);
  if (!token) return null;

  const tokenHash = sha256(token);
  const session = await get(
    `SELECT s.*, u.* , s.id as session_id, s.created_at as session_created
     FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > datetime('now')`,
    [tokenHash],
  );
  if (!session) return null;

  const user = normalizeUser(session);
  const roleIds = [];
  if (user.role_id) roleIds.push(user.role_id);
  for (const rid of user.secondary_roles || []) {
    if (!roleIds.includes(rid)) roleIds.push(rid);
  }
  let roles = [];
  if (roleIds.length) {
    roles = (
      await all(`SELECT * FROM roles WHERE id IN (${roleIds.map(() => '?').join(',')})`, roleIds)
    ).map(normalizeRole);
  }
  const perms = [...new Set(roles.flatMap((r) => r.perms))];
  user.roles = roles.sort((a, b) => b.priority - a.priority);
  user.primaryRole = user.roles[0] || null;
  user.perms = perms;
  user.session_token_hash = tokenHash;
  req.sessionTokenHash = tokenHash;
  return user;
}

export async function createSession(userId, ip, userAgent) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + config.sessionTtlDays * 86400000);
  await run(
    `INSERT INTO sessions (user_id, token_hash, ip, user_agent, expires_at) VALUES (?, ?, ?, ?, ?)`,
    [userId, sha256(token), ip || '', String(userAgent || '').slice(0, 300), expires.toISOString()],
  );
  return token;
}

export async function destroySession(tokenHash) {
  if (!tokenHash) return;
  await run('DELETE FROM sessions WHERE token_hash = ?', [tokenHash]);
}

export function setSessionCookie(res, token) {
  const signed = signCookie(token, config.sessionSecret);
  res.append(
    'Set-Cookie',
    `${COOKIE}=${encodeURIComponent(signed)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${
      config.sessionTtlDays * 86400
    }`,
  );
}

export function clearSessionCookie(res) {
  res.append('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

export async function cleanupExpiredSessions() {
  try {
    await run(`DELETE FROM sessions WHERE expires_at <= datetime('now')`);
  } catch {}
}
