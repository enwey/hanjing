const CODE_PATTERN = /^BP[a-f0-9]{24}$/i;
const REFERRAL_KEYS = ['ref', 'code', 'inviteCode', 'invite_code', 'referralCode', 'referral_code'];
const RETENTION_DAYS_STORAGE_KEY = 'backend_referral_retention_days';
const DEFAULT_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;
let scanRevision = 0;

function normalizeRetentionDays(value) {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') return null;
  const days = Number(value);
  return Number.isInteger(days) && days >= 0 && days <= 3650 ? days : null;
}

function getRetentionDays() {
  try {
    const stored = normalizeRetentionDays(wx.getStorageSync(RETENTION_DAYS_STORAGE_KEY));
    return stored === null ? DEFAULT_RETENTION_DAYS : stored;
  } catch (e) {
    return DEFAULT_RETENTION_DAYS;
  }
}

function computeExpiresAt(capturedAt, retentionDays) {
  return retentionDays === 0 ? null : capturedAt + retentionDays * DAY_MS;
}

function setRetentionDays(value) {
  const days = normalizeRetentionDays(value);
  if (days === null) return getRetentionDays();
  try {
    wx.setStorageSync(RETENTION_DAYS_STORAGE_KEY, days);
    const stored = wx.getStorageSync('backend_referral');
    if (stored && CODE_PATTERN.test(stored.code)) {
      const capturedAt = Number.isFinite(Number(stored.capturedAt))
        ? Number(stored.capturedAt)
        : (Number.isFinite(Number(stored.expiresAt)) ? Number(stored.expiresAt) - DEFAULT_RETENTION_DAYS * DAY_MS : Date.now());
      wx.setStorageSync('backend_referral', {
        ...stored,
        capturedAt,
        expiresAt: computeExpiresAt(capturedAt, days),
      });
    }
  } catch (e) {}
  return days;
}

function safeDecode(val, stopAtFields = false) {
  if (typeof val !== 'string' || !val) return '';
  let str = val;
  for (let i = 0; i < 3; i++) {
    if (stopAtFields && str.includes('=')) break;
    try {
      const decoded = decodeURIComponent(str);
      if (decoded === str) break;
      str = decoded;
    } catch (e) {
      return i === 0 ? '' : str;
    }
  }
  return str;
}

function readCode(value) {
  const code = safeDecode(value).trim();
  return CODE_PATTERN.test(code) ? code : '';
}

function decodeScene(scene) {
  return safeDecode(scene, true).trim();
}

function readScene(scene) {
  const decoded = decodeScene(scene);
  if (!decoded.includes('=')) return readCode(decoded);
  for (const entry of decoded.split('&')) {
    const separator = entry.indexOf('=');
    if (separator < 0 || !REFERRAL_KEYS.includes(entry.slice(0, separator))) continue;
    const code = readCode(entry.slice(separator + 1));
    if (code) return code;
  }
  return '';
}

function extractCode(target) {
  if (!target) return '';
  if (typeof target === 'string') return readScene(target);
  if (typeof target !== 'object') return '';

  if (target.query && typeof target.query === 'object') {
    const fromQuery = extractCode(target.query);
    if (fromQuery) return fromQuery;
  }

  for (const key of REFERRAL_KEYS) {
    const code = readCode(target[key]);
    if (code) return code;
  }
  return readScene(target.scene);
}

function capture(options) {
  if (!options) return;
  const code = extractCode(options);
  if (code) {
    try {
      const now = Date.now();
      const retentionDays = getRetentionDays();
      wx.setStorageSync('backend_referral', {
        code,
        capturedAt: now,
        expiresAt: computeExpiresAt(now, retentionDays),
        scanRevision: ++scanRevision,
      });
    } catch (e) {}
  }
}

function snapshot() {
  try {
    const value = wx.getStorageSync('backend_referral');
    if (!value || !CODE_PATTERN.test(value.code)) return undefined;
    const retentionDays = getRetentionDays();
    if (retentionDays === 0) return value;
    if (Number.isFinite(Number(value.capturedAt))) {
      return Number(value.capturedAt) + retentionDays * DAY_MS > Date.now() ? value : undefined;
    }
    return value.expiresAt === null || value.expiresAt > Date.now() ? value : undefined;
  } catch (e) {
    return undefined;
  }
}

function current() {
  return snapshot()?.code;
}

function clearSnapshot(submitted) {
  if (!submitted) return;
  try {
    const stored = wx.getStorageSync('backend_referral');
    if (stored && stored.code === submitted.code && stored.expiresAt === submitted.expiresAt &&
        stored.scanRevision === submitted.scanRevision) {
      wx.removeStorageSync('backend_referral');
    }
  } catch (e) {}
}

function clear(code) {
  try {
    const value = wx.getStorageSync('backend_referral');
    if (!code || (value && value.code === code)) {
      wx.removeStorageSync('backend_referral');
    }
  } catch (e) {}
}

module.exports = {
  capture, current, clear, snapshot, clearSnapshot, decodeScene,
  getRetentionDays, setRetentionDays,
  isBackendCode: value => Boolean(readScene(value)),
};

