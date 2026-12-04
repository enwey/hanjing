import { get, run } from './db.js';

export const WX_MINI_PLATFORM = 'wx_mini';
const EDITORIAL_OPENID = 'editorial:xkm:community-official';
const LOCAL_DEV_OPENID = 'local_devtools_dedicated_user_v1';

export function isNonWechatOpenid(openid) {
  const value = String(openid || '').trim();
  return !value
    || value.startsWith('manual_')
    || value.startsWith('merged_')
    || value.startsWith('unbound_')
    || value === EDITORIAL_OPENID
    || value === LOCAL_DEV_OPENID;
}

export function isRealWechatOpenid(openid) {
  return !isNonWechatOpenid(openid);
}

function isMissingBindingsTableError(error) {
  return error?.code === 'ER_NO_SUCH_TABLE'
    || (error?.code === 'ER_BAD_FIELD_ERROR' && /user_oauth_bindings/i.test(error?.message || ''))
    || /doesn't exist|no such table/i.test(error?.message || '');
}

async function queryOne(read, sql, params) {
  const row = await read(sql, params);
  if (Array.isArray(row)) {
    return Array.isArray(row[0]) ? (row[0][0] || null) : (row[0] || null);
  }
  return row || null;
}

export async function upsertWechatBinding(execute, { userId, openid, unionid = null } = {}) {
  const safeOpenid = String(openid || '').trim();
  const safeUnionid = String(unionid || '').trim() || null;
  if (!userId || !isRealWechatOpenid(safeOpenid)) return;
  try {
    await execute(
      `INSERT INTO user_oauth_bindings (user_id, platform, openid, unionid, last_login_at)
       VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
       ON DUPLICATE KEY UPDATE
         user_id = VALUES(user_id),
         unionid = COALESCE(VALUES(unionid), unionid),
         last_login_at = CURRENT_TIMESTAMP`,
      [userId, WX_MINI_PLATFORM, safeOpenid, safeUnionid]
    );
  } catch (error) {
    if (!isMissingBindingsTableError(error)) throw error;
  }
}

export async function findUserByWechatIdentity(openid, unionid = null, read = get) {
  const safeOpenid = String(openid || '').trim();
  const safeUnionid = String(unionid || '').trim() || null;
  if (safeOpenid) {
    try {
      const boundUser = await queryOne(
        read,
        `SELECT u.*
         FROM user_oauth_bindings b
         JOIN users u ON u.id = b.user_id
         WHERE b.platform = ? AND b.openid = ?
         LIMIT 1`,
        [WX_MINI_PLATFORM, safeOpenid]
      );
      if (boundUser) return boundUser;
    } catch (error) {
      if (!isMissingBindingsTableError(error)) throw error;
    }
    const directUser = await queryOne(read, `SELECT * FROM users WHERE openid = ? LIMIT 1`, [safeOpenid]);
    if (directUser) return directUser;
  }
  if (safeUnionid) {
    try {
      const boundByUnion = await queryOne(
        read,
        `SELECT u.*
         FROM user_oauth_bindings b
         JOIN users u ON u.id = b.user_id
         WHERE b.platform = ? AND b.unionid = ?
         ORDER BY b.last_login_at DESC, b.id DESC
         LIMIT 1`,
        [WX_MINI_PLATFORM, safeUnionid]
      );
      if (boundByUnion) return boundByUnion;
    } catch (error) {
      if (!isMissingBindingsTableError(error)) throw error;
    }
    const unionUser = await queryOne(read, `SELECT * FROM users WHERE unionid = ? LIMIT 1`, [safeUnionid]);
    if (unionUser) return unionUser;
  }
  return null;
}

export async function userOwnsWechatOpenid(userId, openid, read = get) {
  const safeOpenid = String(openid || '').trim();
  if (!userId || !safeOpenid) return false;
  const user = await queryOne(read, `SELECT id, openid FROM users WHERE id = ? LIMIT 1`, [userId]);
  if (!user) return false;
  if (user.openid === safeOpenid) return true;
  try {
    const binding = await queryOne(
      read,
      `SELECT id FROM user_oauth_bindings WHERE user_id = ? AND platform = ? AND openid = ? LIMIT 1`,
      [userId, WX_MINI_PLATFORM, safeOpenid]
    );
    return Boolean(binding);
  } catch (error) {
    if (isMissingBindingsTableError(error)) return false;
    throw error;
  }
}

export async function resolvePreferredWechatOpenid(userId, preferredOpenid = '', read = get) {
  const candidate = String(preferredOpenid || '').trim();
  if (isRealWechatOpenid(candidate) && await userOwnsWechatOpenid(userId, candidate, read)) {
    return candidate;
  }
  try {
    const latestBinding = await queryOne(
      read,
      `SELECT openid
       FROM user_oauth_bindings
       WHERE user_id = ? AND platform = ?
         AND openid IS NOT NULL AND openid <> ''
         AND openid NOT LIKE 'manual_%'
         AND openid NOT LIKE 'merged_%'
         AND openid <> ?
       ORDER BY last_login_at DESC, id DESC
       LIMIT 1`,
      [userId, WX_MINI_PLATFORM, EDITORIAL_OPENID]
    );
    if (latestBinding && isRealWechatOpenid(latestBinding.openid)) {
      return latestBinding.openid;
    }
  } catch (error) {
    if (!isMissingBindingsTableError(error)) throw error;
  }
  const user = await queryOne(read, `SELECT openid FROM users WHERE id = ? LIMIT 1`, [userId]);
  return user && isRealWechatOpenid(user.openid) ? user.openid : '';
}

export async function migrateWechatBindings(execute, sourceUserId, targetUserId) {
  if (!sourceUserId || !targetUserId || Number(sourceUserId) === Number(targetUserId)) return;
  try {
    await execute(
      `UPDATE user_oauth_bindings SET user_id = ? WHERE user_id = ?`,
      [targetUserId, sourceUserId]
    );
  } catch (error) {
    if (!isMissingBindingsTableError(error)) throw error;
  }
}

export async function ensureUserWechatBindingRow(user, execute = run) {
  if (!user || !user.id || !isRealWechatOpenid(user.openid)) return;
  await upsertWechatBinding(execute, { userId: user.id, openid: user.openid, unionid: user.unionid });
}
