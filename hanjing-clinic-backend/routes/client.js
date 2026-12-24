import {
  getWechatAuthorization, getWechatWithdrawalConfig, prepareWechatWithdrawal, storeWechatWithdrawal
} from '../wechat-withdrawals.js';
import { resolveImPatient, validateImText } from '../im-access.js';
import { recordCommunityLike } from '../community-notifications.js';
import { writeNotification, notifyBusiness, runAndNotify, installNotificationRoutes } from '../notification-center.js';
import { triggerWecomAppointmentPaidNotification } from '../wecom-notifier.js';
import { toAbsoluteAssetUrl } from '../public-urls.js';
import { createInviteQrCache } from '../distribution-invite-qr.js';
import { publicAvatar } from '../brand-avatar.js';
import { recordReschedule } from '../appointment-reschedule-history.js';
import { nextAppointmentNumber } from '../appointment-number.js';
import { chargeAmount, prepareCharge, settleOnlineCharge, queueCancelledChargeRefunds, completeChargeRefund, readAppointmentCharge } from '../appointment-charges.js';
import { communityPublisher } from '../article-publisher.js';
import { canUseLocalDevLogin } from '../local-dev-login.js';
import { getCurrentUserMembership, getMemberLevelRules, syncUserMembership } from '../membership.js';
import { createPaidFulfillment } from '../paid-fulfillment.js';
import { syncDirectChildrenSecondLevel } from '../distribution-relationships.js';
import { authorizeUpload, signPrivateUploadResponses, registerPrivateUpload, privateUploadPath, publicAvatarUploadPath, canReadPrivateUpload } from '../private-uploads.js';
import { applyRefund, completeRefund } from '../refunds.js';
import express from 'express';
import { createAsyncRouter } from '../async-router.js';
import jwt from 'jsonwebtoken';
import { businessError, publicWithdrawAccount, readCommissionLedger } from '../distribution-ledger.js';
import {
  bankWithdrawalSnapshot, lockBankCard, mergeWithdrawBankCards, presentBankCard,
  storeSubmittedBankCard, validateBankCard
} from '../withdraw-bank-cards.js';
import { assertFutureAppointmentTime, lockAppointmentChange, RESCHEDULABLE_STATUSES, assertAppointmentFeesPaid, orderCoversAppointmentFees, settlePaidAppointmentOrder } from '../appointment-workflow.js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { query, get, run, transaction, autoUpdateExpiredAppointments } from '../db.js';
import { attachAppointmentReferral, attachBoundBackendReferral, snapshotReferralOrder, createReferralCommissions } from '../backend-referrals.js';
import { sendWechatSubscribeMessage } from '../wechatSubscribe.js';
import {
  WX_MINI_PLATFORM,
  ensureUserWechatBindingRow,
  findUserByWechatIdentity,
  isRealWechatOpenid,
  migrateWechatBindings,
  upsertWechatBinding
} from '../oauth-bindings.js';
import { generateUniquePatientNo } from '../patientNo.js';
import {
  JWT_SECRET,
  checkStoreIsOpen,
  verifyPatientAccess,
  verifyUserAccess,
  maskPhone,
  logAdminAction,
  authenticateWxToken,
  escapeHtml,
  encryptPII,
  decryptPII,
  getShanghaiNow,
  formatShanghaiDate,
  formatShanghaiDateTime,
  addShanghaiDays,
  hashPassword,
  verifyPassword
} from '../helpers.js';
import { getSubscribeTemplateMap, recordVisitReminderAuthorization } from '../wechatSubscribe.js';
import {
  buildPaymentParams as serviceBuildPaymentParams,
  decryptWechatPayResource as serviceDecryptWechatPayResource,
  queryOrderByOutTradeNo,
  queryMicroPayOrderByOutTradeNo,
  closeOrderByOutTradeNo,
  getMissingWechatPayConfig,
  verifyWechatPayCallback
} from '../wechatPay.js';
import { getWechatMiniAccessToken, isWechatAccessTokenInvalid } from '../wechatMiniToken.js';
import { checkWechatText, checkWechatImage, rejectUncheckedContent } from '../wechatContentSecurity.js';

const app = createAsyncRouter();
app.use(signPrivateUploadResponses);
const APPOINTMENT_TYPES = new Set(['first', 'followup', 'adjust']);
const APPOINTMENT_SLOT_STATUSES = ['pending_payment', 'pending', 'confirmed', 'checked_in', 'arrived'];
const APPOINTMENT_SLOT_STATUSES_SQL = APPOINTMENT_SLOT_STATUSES.map(status => `'${status}'`).join(', ');

const normalizeAppointmentType = (type) => {
  const value = String(type || 'first').trim();
  return APPOINTMENT_TYPES.has(value) ? value : null;
};

function clampText(value, maxLength) {
  return String(value === null || value === undefined ? '' : value).trim().slice(0, maxLength);
}

function normalizeLogLevel(level) {
  const value = clampText(level, 20).toLowerCase();
  return ['debug', 'info', 'warn', 'error'].includes(value) ? value : 'info';
}

function parseBearerToken(req) {
  const header = String(req.headers.authorization || '');
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : '';
}

function tryDecodeWxUser(req) {
  const token = parseBearerToken(req);
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (error) {
    return null;
  }
}

function safeExtraPayload(extra) {
  if (!extra || typeof extra !== 'object' || Array.isArray(extra)) {
    return null;
  }
  const blockedKeys = new Set(['token', 'access_token', 'refresh_token', 'authorization', 'phone', 'phoneCode', 'code', 'password']);
  const output = {};
  Object.keys(extra).slice(0, 30).forEach((key) => {
    const normalizedKey = String(key || '').trim();
    if (!normalizedKey || blockedKeys.has(normalizedKey)) return;
    const value = extra[key];
    if (value === null || value === undefined) {
      output[normalizedKey] = value;
    } else if (typeof value === 'object') {
      output[normalizedKey] = JSON.stringify(value).slice(0, 500);
    } else {
      output[normalizedKey] = String(value).slice(0, 500);
    }
  });
  return Object.keys(output).length ? output : null;
}

async function writeMiniProgramLog(req, payload) {
  const decodedUser = tryDecodeWxUser(req);
  const extra = safeExtraPayload(payload.extra);
  await run(
    `INSERT INTO mini_program_logs (
      user_id, openid, level, event, route, message, api_url, method, status_code,
      trace_id, env_version, app_version, platform, device_model, sdk_version,
      network_type, extra, ip_address
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      decodedUser?.id || null,
      clampText(decodedUser?.openid || '', 64),
      normalizeLogLevel(payload.level),
      clampText(payload.event || 'server_event', 80),
      clampText(payload.route, 160),
      clampText(payload.message, 255),
      clampText(payload.apiUrl || req.originalUrl || req.url, 255),
      clampText(payload.method || req.method, 12).toUpperCase(),
      payload.statusCode === null || payload.statusCode === undefined ? null : Number(payload.statusCode) || null,
      clampText(payload.traceId || req.headers['x-trace-id'], 64),
      clampText(payload.envVersion, 30),
      clampText(payload.appVersion, 50),
      clampText(payload.platform, 50),
      clampText(payload.deviceModel, 120),
      clampText(payload.sdkVersion, 50),
      clampText(payload.networkType, 30),
      extra ? JSON.stringify(extra) : null,
      clampText(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '', 45)
    ]
  );
}

function allowDevMockWxLogin() {
  return false;
}

const SENSITIVE_WORDS = ['广告', '疗效', '包治', '神药', '加微信', '兼职', '刷单'];
const PLACEHOLDER_TREATMENT_DEVICE_NAME = '待适配阻鼾器';

const MEMBER_DISCOUNT_RATE_MAP = {
  normal: 1,
  silver: 0.95,
  gold: 0.9,
  diamond: 0.85,
};

function getMemberDiscountRate(level) {
  return MEMBER_DISCOUNT_RATE_MAP[String(level || 'normal')] || 1;
}

function checkSensitiveWords(text) {
  if (!text) return false;
  return SENSITIVE_WORDS.some(word => text.includes(word));
}

const formatDate = (dateVal) => {
  if (!dateVal) return '';
  if (dateVal instanceof Date) {
    const year = dateVal.getFullYear();
    const month = String(dateVal.getMonth() + 1).padStart(2, '0');
    const day = String(dateVal.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  return String(dateVal).slice(0, 10);
};

const calculateAgeFromBirthday = (birthday) => {
  const birthdayText = formatDate(birthday);
  if (!birthdayText) return null;
  const birthdayDate = new Date(`${birthdayText}T00:00:00+08:00`);
  if (Number.isNaN(birthdayDate.getTime())) return null;

  const today = getShanghaiNow();
  let age = today.getFullYear() - birthdayDate.getFullYear();
  const monthDiff = today.getMonth() - birthdayDate.getMonth();
  const dayDiff = today.getDate() - birthdayDate.getDate();
  if (monthDiff < 0 || (monthDiff === 0 && dayDiff < 0)) {
    age -= 1;
  }
  return age >= 0 ? age : null;
};

const formatDateTimeInShanghai = (dateVal) => {
  if (!dateVal) return '';
  const date = dateVal instanceof Date ? dateVal : new Date(dateVal);
  if (Number.isNaN(date.getTime())) {
    return String(dateVal);
  }
  return date
    .toLocaleString('sv-SE', {
      timeZone: 'Asia/Shanghai',
      hour12: false,
    })
    .replace(',', '');
};

async function exchangeWechatMiniCode(code) {
  const appId = process.env.WX_MINI_APP_ID;
  const appSecret = process.env.WX_MINI_APP_SECRET;
  if (!appId || !appSecret) {
    if (allowDevMockWxLogin()) {
      const normalizedCode = String(code || '').trim() || 'dev-login';
      const digest = crypto.createHash('md5').update(normalizedCode).digest('hex').slice(0, 24);
      return {
        openid: `mock_openid_${digest}`,
        sessionKey: `mock_session_${digest}`,
        unionid: '',
      };
    }
    const error = new Error('未配置微信小程序 AppID / AppSecret');
    error.statusCode = 400;
    throw error;
  }

  const url = `https://api.weixin.qq.com/sns/jscode2session?appid=${encodeURIComponent(appId)}&secret=${encodeURIComponent(appSecret)}&js_code=${encodeURIComponent(code)}&grant_type=authorization_code`;
  const response = await fetch(url);
  const data = await response.json();
  if (!response.ok || data.errcode || !data.openid) {
    const error = new Error(data.errmsg || '获取微信用户标识失败');
    error.statusCode = 502;
    error.data = data;
    throw error;
  }
  return {
    openid: String(data.openid || ''),
    sessionKey: String(data.session_key || ''),
    unionid: String(data.unionid || ''),
  };
}

async function getWechatMiniPhoneNumber(code) {
  const phoneCode = String(code || '').trim();
  if (!phoneCode) {
    const error = new Error('缺少微信手机号授权参数');
    error.statusCode = 400;
    throw error;
  }
  if (/^1\d{10}$/.test(phoneCode)) {
    if (allowDevMockWxLogin()) {
      return phoneCode;
    }
    const error = new Error('Mock phone login is disabled');
    error.statusCode = 400;
    error.code = 'MOCK_PHONE_LOGIN_DISABLED';
    throw error;
  }

  const requestPhoneNumber = async (forceRefresh = false) => {
    const accessToken = await getWechatMiniAccessToken({ forceRefresh });
    const response = await fetch(
      `https://api.weixin.qq.com/wxa/business/getuserphonenumber?access_token=${encodeURIComponent(accessToken)}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: phoneCode })
      }
    );
    const data = await response.json().catch(() => ({}));
    return { response, data };
  };

  let { response, data } = await requestPhoneNumber(false);
  if ((!response.ok || data?.errcode) && isWechatAccessTokenInvalid(data)) {
    ({ response, data } = await requestPhoneNumber(true));
  }

  const phone = String(
    data?.phone_info?.purePhoneNumber ||
    data?.phone_info?.phoneNumber ||
    ''
  ).trim();
  if (!response.ok || data?.errcode || !/^1\d{10}$/.test(phone)) {
    const error = new Error(data?.errmsg || '获取微信手机号失败');
    error.statusCode = 502;
    error.data = data;
    throw error;
  }
  return phone;
}


async function syncUserMemberLevel(userId) {
  const user = await get(`SELECT id, points FROM users WHERE id = ?`, [userId]);
  if (!user) return null;
  const syncedUser = await syncUserMembership(userId);
  return { ...user, ...syncedUser };
}

async function ensureUserPatientLink(userId, patientId, relation = 'other') {
  const normalizedRelation = relation ? escapeHtml(String(relation)) : 'other';
  await run(
    `INSERT INTO user_patient_links (user_id, patient_id, relation)
     VALUES (?, ?, ?)
     ON DUPLICATE KEY UPDATE relation = VALUES(relation), updated_at = CURRENT_TIMESTAMP`,
    [userId, patientId, normalizedRelation]
  );
}

async function getLinkedPatientsForUser(userId) {
  return query(
    `SELECT p.*, upl.relation AS link_relation
     FROM user_patient_links upl
     JOIN patients p ON p.id = upl.patient_id
     WHERE upl.user_id = ? AND p.user_id = upl.user_id
     ORDER BY CASE WHEN p.user_id = ? AND p.relation = 'self' THEN 0 ELSE 1 END, upl.created_at ASC, upl.id ASC`,
    [userId, userId]
  );
}

function isPlaceholderSelfName(name) {
  const value = String(name || '').trim();
  return !value || value === '本人' || value === '微信用户' || value.startsWith('微信用户_');
}

async function getIdentityMatchedPatient({ userId, phoneEnc = null, idCardEnc = null }) {
  if (!userId) return null;
  if (idCardEnc) {
    return get(`SELECT * FROM patients WHERE id_card = ? AND user_id = ? ORDER BY id ASC LIMIT 1`, [idCardEnc, userId]);
  }
  if (phoneEnc) {
    const phoneMatchedPatient = await get(`SELECT * FROM patients WHERE phone = ? AND user_id = ? ORDER BY id ASC LIMIT 1`, [phoneEnc, userId]);
    if (phoneMatchedPatient && !phoneMatchedPatient.id_card) {
      return phoneMatchedPatient;
    }
  }
  return null;
}

async function getSelfPatientForUser(userId) {
  const explicitSelf = await get(
    `SELECT p.*
     FROM users u
     JOIN patients p ON p.id = u.self_patient_id
     WHERE u.id = ? AND p.user_id = u.id
     LIMIT 1`,
    [userId]
  );
  if (explicitSelf) return explicitSelf;

  const legacySelf = await get(`SELECT * FROM patients WHERE user_id = ? AND relation = 'self' LIMIT 1`, [userId]);
  if (legacySelf) return legacySelf;

  return get(
    `SELECT p.*
     FROM user_patient_links upl
     JOIN patients p ON p.id = upl.patient_id
     WHERE upl.user_id = ? AND upl.relation = 'self' AND p.user_id = upl.user_id
     ORDER BY upl.id ASC
     LIMIT 1`,
    [userId]
  );
}

async function getSelfPatientForUserWithConn(conn, userId) {
  const [[explicitRows]] = await conn.execute(
    `SELECT p.*
     FROM users u
     JOIN patients p ON p.id = u.self_patient_id
     WHERE u.id = ? AND p.user_id = u.id
     LIMIT 1`,
    [userId]
  );
  if (explicitRows) return explicitRows;

  const [[legacyRows]] = await conn.execute(
    `SELECT * FROM patients WHERE user_id = ? AND relation = 'self' LIMIT 1`,
    [userId]
  );
  if (legacyRows) return legacyRows;

  const [[linkedRows]] = await conn.execute(
    `SELECT p.*
     FROM user_patient_links upl
     JOIN patients p ON p.id = upl.patient_id
     WHERE upl.user_id = ? AND upl.relation = 'self' AND p.user_id = upl.user_id
     ORDER BY upl.id ASC
     LIMIT 1`,
    [userId]
  );
  return linkedRows || null;
}

async function getDefaultPatientForUser(userId) {
  const selfPatient = await getSelfPatientForUser(userId);
  if (selfPatient) return selfPatient;
  return get(
    `SELECT p.*
     FROM user_patient_links upl
     JOIN patients p ON p.id = upl.patient_id
     WHERE upl.user_id = ? AND p.user_id = upl.user_id
     ORDER BY upl.created_at ASC, upl.id ASC
     LIMIT 1`,
    [userId]
  );
}

async function getLinkedPatientIdentityFilter(userId, tableAlias = 'p') {
  const linkedPatients = await getLinkedPatientsForUser(userId);
  const conditions = linkedPatients.map(() => `${tableAlias}.id = ?`);
  const params = linkedPatients.map(patient => patient.id);
  return { conditions, params };
}

function buildSqlPlaceholders(values = []) {
  return values.map(() => '?').join(',');
}

function getPatientRecordNo(patient) {
  return String(patient?.patient_no || patient?.card_no || '').trim();
}

async function getPatientDataScope(patient) {
  if (!patient) {
    return { primaryPatient: null, patientIds: [], patients: [], isSelfScope: false };
  }

  const isSelfScope = patient.link_relation === 'self' || patient.relation === 'self';
  let scopedPatients = [patient];

  if (isSelfScope) {
    if (patient.id_card) {
      scopedPatients = await query(
        `SELECT * FROM patients
          WHERE id_card = ? AND user_id = ?
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id ASC`,
        [patient.id_card, patient.user_id, patient.id]
      );
    } else if (patient.phone) {
      scopedPatients = await query(
        `SELECT * FROM patients
          WHERE phone = ? AND user_id = ?
           AND (id_card IS NULL OR id_card = '')
         ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id ASC`,
        [patient.phone, patient.user_id, patient.id]
      );
    }
  }

  const patientMap = new Map();
  for (const scopedPatient of scopedPatients) {
    if (scopedPatient && scopedPatient.id) {
      patientMap.set(Number(scopedPatient.id), scopedPatient);
    }
  }
  patientMap.set(Number(patient.id), patient);

  const patients = Array.from(patientMap.values());
  return {
    primaryPatient: patient,
    patientIds: patients.map((item) => Number(item.id)),
    patients,
    isSelfScope
  };
}

async function resolvePatientScope(req, patientIdSource = 'query') {
  const patient = await resolveUserPatient(req, patientIdSource);
  return getPatientDataScope(patient);
}

async function getAccessiblePatientIdsForUser(userId) {
  const linkedPatients = await getLinkedPatientsForUser(userId);
  const patientIds = new Set();
  for (const linkedPatient of linkedPatients) {
    const scope = await getPatientDataScope(linkedPatient);
    for (const patientId of scope.patientIds) {
      patientIds.add(Number(patientId));
    }
  }
  return Array.from(patientIds);
}

async function getIdentityMatchedPatientWithConn(conn, { userId, phoneEnc = null, idCardEnc = null, excludePatientId = null }) {
  if (!userId) return null;
  if (idCardEnc) {
    const params = [idCardEnc, userId];
    let sql = `SELECT * FROM patients WHERE id_card = ? AND user_id = ?`;
    if (excludePatientId) {
      sql += ` AND id != ?`;
      params.push(excludePatientId);
    }
    sql += ` ORDER BY id ASC LIMIT 1`;
    const [[patient]] = await conn.execute(sql, params);
    return patient || null;
  }
  if (phoneEnc) {
    const params = [phoneEnc, userId];
    let sql = `SELECT * FROM patients WHERE phone = ? AND user_id = ?`;
    if (excludePatientId) {
      sql += ` AND id != ?`;
      params.push(excludePatientId);
    }
    sql += ` ORDER BY id ASC LIMIT 1`;
    const [[patient]] = await conn.execute(sql, params);
    if (patient && !patient.id_card) {
      return patient;
    }
  }
  return null;
}

async function reassignPatientDataWithConn(conn, fromPatientId, toPatientId) {
  await conn.execute(`UPDATE appointments SET patient_id = ? WHERE patient_id = ?`, [toPatientId, fromPatientId]);
  await conn.execute(`UPDATE medical_records SET patient_id = ? WHERE patient_id = ?`, [toPatientId, fromPatientId]);
  await conn.execute(`UPDATE treatment_records SET patient_id = ? WHERE patient_id = ?`, [toPatientId, fromPatientId]);
  await conn.execute(`UPDATE follow_up_tasks SET patient_id = ? WHERE patient_id = ?`, [toPatientId, fromPatientId]);
  await conn.execute(`UPDATE ess_assessments SET patient_id = ? WHERE patient_id = ?`, [toPatientId, fromPatientId]);
  await conn.execute(`UPDATE snore_assessments SET patient_id = ? WHERE patient_id = ?`, [toPatientId, fromPatientId]);
}

async function createPatientCloneForLinkWithConn(conn, sourcePatient, { name, gender, age, phoneEnc, idCardEnc, cardNo, avatarUrl, birthday, storeId, region, address }) {
  const patientNo = cardNo || await generateUniquePatientNo(async (candidate) => {
    const row = await get(`SELECT id FROM patients WHERE patient_no = ? LIMIT 1`, [candidate]);
    return Boolean(row);
  });
  const [created] = await conn.execute(
    `INSERT INTO patients (patient_no, user_id, name, relation, gender, age, phone, id_card, card_no, avatar_url, birthday, store_id, region, address, source, has_snore, medical_history)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      patientNo,
      sourcePatient.user_id || null,
      name,
      sourcePatient.relation || 'other',
      gender,
      age,
      phoneEnc,
      idCardEnc,
      patientNo,
      avatarUrl,
      birthday,
      storeId,
      region,
      address,
      sourcePatient.source || 'mini_app',
      Number(sourcePatient.has_snore || 0),
      sourcePatient.medical_history || null
    ]
  );
  const [[patient]] = await conn.execute(`SELECT * FROM patients WHERE id = ? LIMIT 1`, [created.insertId]);
  return patient || null;
}

async function bindUserToSelfPatient(userId, patientId, { phoneEnc = null, idCardEnc = null } = {}) {
  return transaction(async (conn) => {
    const [[patient]] = await conn.execute(`SELECT * FROM patients WHERE id = ? LIMIT 1`, [patientId]);
    if (!patient) {
      const err = new Error('患者档案不存在');
      err.statusCode = 404;
      throw err;
    }

    if (Number(patient.user_id) !== Number(userId)) throw businessError('不能认领其他账号的患者档案，请联系门店核验', 403);

    const [[user]] = await conn.execute(`SELECT * FROM users WHERE id = ? LIMIT 1`, [userId]);
    if (!user) {
      const err = new Error('用户不存在');
      err.statusCode = 404;
      throw err;
    }

    const currentSelf = await getSelfPatientForUserWithConn(conn, userId);

    if (currentSelf && Number(currentSelf.id) !== Number(patientId)) {
      await conn.execute(`UPDATE appointments SET patient_id = ? WHERE patient_id = ?`, [patientId, currentSelf.id]);
      await conn.execute(`UPDATE medical_records SET patient_id = ? WHERE patient_id = ?`, [patientId, currentSelf.id]);
      await conn.execute(`UPDATE treatment_records SET patient_id = ? WHERE patient_id = ?`, [patientId, currentSelf.id]);
      await conn.execute(`UPDATE follow_up_tasks SET patient_id = ? WHERE patient_id = ?`, [patientId, currentSelf.id]);
      await conn.execute(`UPDATE ess_assessments SET patient_id = ? WHERE patient_id = ?`, [patientId, currentSelf.id]);
      await conn.execute(`UPDATE snore_assessments SET patient_id = ? WHERE patient_id = ?`, [patientId, currentSelf.id]);
      await conn.execute(`DELETE FROM user_patient_links WHERE user_id = ? AND patient_id = ?`, [userId, currentSelf.id]);

      const [[remainingLinks]] = await conn.execute(`SELECT COUNT(*) AS count FROM user_patient_links WHERE patient_id = ?`, [currentSelf.id]);
      if (remainingLinks && Number(remainingLinks.count) === 0) {
        await conn.execute(`DELETE FROM patients WHERE id = ?`, [currentSelf.id]);
      }
    }

    const nextPatientPhone = patient.phone || phoneEnc || null;
    const nextPatientIdCard = patient.id_card || idCardEnc || null;

    await conn.execute(
      `UPDATE patients
       SET user_id = ?, relation = 'self', phone = ?, id_card = ?
       WHERE id = ?`,
      [userId, nextPatientPhone, nextPatientIdCard, patientId]
    );
    await conn.execute(
      `INSERT INTO user_patient_links (user_id, patient_id, relation)
       VALUES (?, ?, 'self')
       ON DUPLICATE KEY UPDATE relation = 'self', updated_at = CURRENT_TIMESTAMP`,
      [userId, patientId]
    );
    await conn.execute(
      `UPDATE users SET self_patient_id = ?, phone = COALESCE(phone, ?) WHERE id = ?`,
      [patientId, phoneEnc, userId]
    );
  });
}

async function autoBindExactIdentityPatientWithConn(conn, userId, { phoneEnc, idCardEnc } = {}) {
  if (!phoneEnc || !idCardEnc) return null;

  const [matchedPatients] = await conn.execute(
    `SELECT p.*, owner.self_patient_id AS owner_self_patient_id
     FROM patients p
     LEFT JOIN users owner ON owner.id = p.user_id
     WHERE p.phone = ?
       AND p.id_card = ?
       AND (p.user_id IS NULL OR p.user_id != ?)
       AND (owner.self_patient_id IS NULL OR owner.self_patient_id != p.id)
     ORDER BY p.id ASC
     LIMIT 2
     FOR UPDATE`,
    [phoneEnc, idCardEnc, userId]
  );
  // 身份存在歧义时不自动合并，更不能暴露任何既有档案。
  if (matchedPatients.length !== 1) return null;

  const matchedPatient = matchedPatients[0];
  const currentSelf = await getSelfPatientForUserWithConn(conn, userId);
  if (currentSelf && Number(currentSelf.id) !== Number(matchedPatient.id)) {
    const patientReferences = [
      ['appointments', 'patient_id'],
      ['medical_records', 'patient_id'],
      ['treatment_records', 'patient_id'],
      ['follow_up_tasks', 'patient_id'],
      ['ess_assessments', 'patient_id'],
      ['snore_assessments', 'patient_id'],
      ['patient_devices', 'patient_id'],
      ['wearing_logs', 'patient_id'],
      ['patient_crm_records', 'patient_id'],
      ['im_messages', 'patient_id'],
      ['treatment_timelines', 'patient_id']
    ];
    for (const [table, column] of patientReferences) {
      await conn.execute(`UPDATE \`${table}\` SET \`${column}\` = ? WHERE \`${column}\` = ?`, [matchedPatient.id, currentSelf.id]);
    }
    await conn.execute(`DELETE FROM user_patient_links WHERE user_id = ? AND patient_id = ?`, [userId, currentSelf.id]);
  }

  // 命中后患者成为新注册账户的本人档案；旧家庭账户不再保留可访问的关联，避免病历共享。
  await conn.execute(`DELETE FROM user_patient_links WHERE patient_id = ?`, [matchedPatient.id]);
  await conn.execute(
    `UPDATE patients
     SET user_id = ?, relation = 'self'
     WHERE id = ?`,
    [userId, matchedPatient.id]
  );
  await conn.execute(
    `INSERT INTO user_patient_links (user_id, patient_id, relation)
     VALUES (?, ?, 'self')`,
    [userId, matchedPatient.id]
  );
  await conn.execute(`UPDATE users SET self_patient_id = ? WHERE id = ?`, [matchedPatient.id, userId]);

  if (currentSelf && Number(currentSelf.id) !== Number(matchedPatient.id)) {
    const [[remainingLinks]] = await conn.execute(
      `SELECT COUNT(*) AS count FROM user_patient_links WHERE patient_id = ?`,
      [currentSelf.id]
    );
    if (Number(remainingLinks?.count || 0) === 0) {
      await conn.execute(`DELETE FROM patients WHERE id = ?`, [currentSelf.id]);
    }
  }
  return matchedPatient;
}

async function mergeUserAccountIntoExistingUser(sourceUserId, targetUserId, { openid = null, unionid = null, phoneEnc = null } = {}) {
  if (!sourceUserId || !targetUserId || Number(sourceUserId) === Number(targetUserId)) {
    return get(`SELECT * FROM users WHERE id = ?`, [targetUserId || sourceUserId]);
  }

  return transaction(async (conn) => {
    await conn.execute('SELECT id FROM distributors WHERE user_id=? FOR UPDATE', [sourceUserId]);
    const [[sourceUser]] = await conn.execute(`SELECT * FROM users WHERE id = ? LIMIT 1 FOR UPDATE`, [sourceUserId]);
    const [[targetUser]] = await conn.execute(`SELECT * FROM users WHERE id = ? LIMIT 1`, [targetUserId]);
    if (!sourceUser || !targetUser) {
      const err = new Error('待合并账号不存在');
      err.statusCode = 404;
      throw err;
    }

    const [[payout]] = await conn.execute(
      `SELECT t.withdraw_id FROM wechat_withdraw_transfers t JOIN withdraw_records w ON w.id=t.withdraw_id
       WHERE w.user_id=? AND w.status IN ('pending','approved') LIMIT 1`, [sourceUserId]
    );
    if (payout) throw businessError('账号还有一笔微信零钱提现正在处理，请在提现结束后再合并账号', 409);

    if (openid && sourceUser.openid === openid) {
      const releasedOpenid = `merged_${sourceUserId}_${Date.now()}`;
      await conn.execute(`UPDATE users SET openid = ? WHERE id = ?`, [releasedOpenid, sourceUserId]);
    }

    const sourceSelf = await getSelfPatientForUserWithConn(conn, sourceUserId);
    const targetSelf = await getSelfPatientForUserWithConn(conn, targetUserId);

    if (sourceSelf && targetSelf && Number(sourceSelf.id) !== Number(targetSelf.id)) {
      await conn.execute(`UPDATE appointments SET patient_id = ? WHERE patient_id = ?`, [targetSelf.id, sourceSelf.id]);
      await conn.execute(`UPDATE medical_records SET patient_id = ? WHERE patient_id = ?`, [targetSelf.id, sourceSelf.id]);
      await conn.execute(`UPDATE treatment_records SET patient_id = ? WHERE patient_id = ?`, [targetSelf.id, sourceSelf.id]);
      await conn.execute(`UPDATE follow_up_tasks SET patient_id = ? WHERE patient_id = ?`, [targetSelf.id, sourceSelf.id]);
      await conn.execute(`UPDATE ess_assessments SET patient_id = ? WHERE patient_id = ?`, [targetSelf.id, sourceSelf.id]);
      await conn.execute(`UPDATE snore_assessments SET patient_id = ? WHERE patient_id = ?`, [targetSelf.id, sourceSelf.id]);
      const inheritedAvatar = sourceSelf.avatar_url || sourceUser.avatar_url || targetUser.avatar_url || null;
      if (inheritedAvatar) {
        await conn.execute(
          `UPDATE patients SET avatar_url = COALESCE(NULLIF(avatar_url, ''), ?) WHERE id = ?`,
          [inheritedAvatar, targetSelf.id]
        );
      }
      await conn.execute(`DELETE FROM user_patient_links WHERE user_id = ? AND patient_id = ?`, [sourceUserId, sourceSelf.id]);

      const [[remainingLinks]] = await conn.execute(`SELECT COUNT(*) AS count FROM user_patient_links WHERE patient_id = ?`, [sourceSelf.id]);
      if (remainingLinks && Number(remainingLinks.count) === 0) {
        await conn.execute(`DELETE FROM patients WHERE id = ?`, [sourceSelf.id]);
      }
    } else if (sourceSelf && !targetSelf) {
      await conn.execute(
        `UPDATE patients
         SET user_id = ?, relation = 'self', phone = COALESCE(phone, ?),
             avatar_url = COALESCE(NULLIF(avatar_url, ''), ?)
         WHERE id = ?`,
        [targetUserId, phoneEnc || targetUser.phone || null, sourceUser.avatar_url || targetUser.avatar_url || null, sourceSelf.id]
      );
      await conn.execute(
        `INSERT INTO user_patient_links (user_id, patient_id, relation)
         VALUES (?, ?, 'self')
         ON DUPLICATE KEY UPDATE relation = 'self', updated_at = CURRENT_TIMESTAMP`,
        [targetUserId, sourceSelf.id]
      );
      await conn.execute(`UPDATE users SET self_patient_id = ? WHERE id = ?`, [sourceSelf.id, targetUserId]);
    }

    const [sourceLinks] = await conn.execute(
      `SELECT patient_id, relation FROM user_patient_links WHERE user_id = ?`,
      [sourceUserId]
    );
    for (const link of sourceLinks) {
      if (link.relation === 'self') {
        continue;
      }
      const normalizedRelation = link.relation === 'self' ? 'other' : link.relation;
      await conn.execute(
        `INSERT INTO user_patient_links (user_id, patient_id, relation)
         VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE relation = VALUES(relation), updated_at = CURRENT_TIMESTAMP`,
        [targetUserId, link.patient_id, normalizedRelation]
      );
    }
    await conn.execute(`DELETE FROM user_patient_links WHERE user_id = ?`, [sourceUserId]);

    await conn.execute(`UPDATE orders SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE user_notifications SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE treatment_timelines SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE IGNORE snore_assessments SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`DELETE FROM snore_assessments WHERE user_id = ?`, [sourceUserId]);
    await conn.execute(`UPDATE ess_assessments SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE appointments SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE user_membership_history SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE appointment_evaluations SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE appointment_pre_exams SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE user_coupons SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE device_maintenance SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE device_feedback SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE points_logs SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE withdraw_records SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE private_uploads SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE community_posts SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE post_comments SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE community_reports SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE wechat_subscribe_logs SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    await conn.execute(`UPDATE mini_program_logs SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
    for (const table of ['community_post_likes', 'community_post_favorites', 'community_post_views', 'post_comment_likes']) {
      await conn.execute(`UPDATE IGNORE ${table} SET user_id = ? WHERE user_id = ?`, [targetUserId, sourceUserId]);
      await conn.execute(`DELETE FROM ${table} WHERE user_id = ?`, [sourceUserId]);
    }
    await conn.execute(`UPDATE IGNORE distribution_relationships SET parent_user_id = ? WHERE parent_user_id = ? AND child_user_id <> ?`, [targetUserId, sourceUserId, targetUserId]);
    await conn.execute(`DELETE FROM distribution_relationships WHERE parent_user_id = ?`, [sourceUserId]);
    await conn.execute(`UPDATE IGNORE distribution_relationships SET child_user_id = ? WHERE child_user_id = ? AND parent_user_id <> ?`, [targetUserId, sourceUserId, targetUserId]);
    await conn.execute(`DELETE FROM distribution_relationships WHERE child_user_id = ?`, [sourceUserId]);

    const [[sourceDist]] = await conn.execute(`SELECT * FROM distributors WHERE user_id = ? LIMIT 1 FOR UPDATE`, [sourceUserId]);
    const [[targetDist]] = await conn.execute(`SELECT * FROM distributors WHERE user_id = ? LIMIT 1 FOR UPDATE`, [targetUserId]);
    if (sourceDist && !targetDist) {
      await conn.execute(`UPDATE distributors SET user_id = ? WHERE id = ?`, [targetUserId, sourceDist.id]);
    } else if (sourceDist && targetDist && Number(sourceDist.id) !== Number(targetDist.id)) {
      await conn.execute(`UPDATE distribution_orders SET distributor_id = ? WHERE distributor_id = ?`, [targetDist.id, sourceDist.id]);
      await conn.execute(`UPDATE promoter_conversions SET distributor_id = ? WHERE distributor_id = ?`, [targetDist.id, sourceDist.id]);
      await conn.execute(`UPDATE withdraw_records SET distributor_id = ? WHERE distributor_id = ?`, [targetDist.id, sourceDist.id]);
      await conn.execute(
        `UPDATE distributors
         SET total_commission = total_commission + ?,
             available_commission = available_commission + ?,
             withdrawn_amount = withdrawn_amount + ?
         WHERE id = ?`,
        [Number(sourceDist.total_commission || 0), Number(sourceDist.available_commission || 0), Number(sourceDist.withdrawn_amount || 0), targetDist.id]
      );
      await conn.execute(`DELETE FROM distributors WHERE id = ?`, [sourceDist.id]);
    }

    await mergeWithdrawBankCards(conn, sourceUserId, targetUserId);
    await conn.execute('UPDATE wechat_withdraw_authorizations SET user_id=? WHERE user_id=?', [targetUserId, sourceUserId]);
    await conn.execute('UPDATE IGNORE wechat_withdraw_transfers SET user_id=? WHERE user_id=?', [targetUserId, sourceUserId]);
    await conn.execute('DELETE FROM wechat_withdraw_transfers WHERE user_id=?', [sourceUserId]);
    await ensureUserWechatBindingRow(targetUser, conn.execute.bind(conn));
    await migrateWechatBindings(conn.execute.bind(conn), sourceUserId, targetUserId);
    if (isRealWechatOpenid(openid)) {
      await upsertWechatBinding(conn.execute.bind(conn), { userId: targetUserId, openid, unionid });
    }
    if (isRealWechatOpenid(sourceUser.openid)) {
      await upsertWechatBinding(conn.execute.bind(conn), { userId: targetUserId, openid: sourceUser.openid, unionid: sourceUser.unionid });
    }

    const nextTargetOpenid = isRealWechatOpenid(targetUser.openid)
      ? targetUser.openid
      : (isRealWechatOpenid(openid) ? openid : (isRealWechatOpenid(sourceUser.openid) ? sourceUser.openid : targetUser.openid));

    await conn.execute(
      `UPDATE users
       SET openid = ?,
           phone = COALESCE(phone, ?),
           avatar_url = COALESCE(NULLIF(avatar_url, ''), ?),
           self_patient_id = COALESCE(self_patient_id, ?),
           bound_promoter_id = COALESCE(bound_promoter_id, ?)
       WHERE id = ?`,
      [nextTargetOpenid, phoneEnc, sourceUser.avatar_url || sourceSelf?.avatar_url || targetSelf?.avatar_url || null, targetSelf?.id || sourceSelf?.id || null, sourceUser.bound_promoter_id || null, targetUserId]
    );
    await conn.execute(`DELETE FROM users WHERE id = ?`, [sourceUserId]);

    const [[mergedUser]] = await conn.execute(`SELECT * FROM users WHERE id = ? LIMIT 1`, [targetUserId]);
    return mergedUser;
  });
}

async function resolveUserPatient(req, patientIdSource = 'query') {
  const source = patientIdSource === 'body' ? req.body : req.query;
  const rawPatientId = source?.patientId || source?.memberId;
  if (rawPatientId && rawPatientId !== 'pat-self') {
    const patient = await get(
      `SELECT p.*
       FROM user_patient_links upl
       JOIN patients p ON p.id = upl.patient_id
        WHERE upl.user_id = ? AND upl.patient_id = ? AND p.user_id = upl.user_id`,
      [req.user.id, rawPatientId]
    );
    if (!patient) {
      const err = new Error('就诊人不存在或无权访问');
      err.statusCode = 404;
      throw err;
    }
    return patient;
  }
  return getDefaultPatientForUser(req.user.id);
}

async function resolveTreatmentForPatient(patient, treatmentId) {
  if (!patient) return null;
  const scope = await getPatientDataScope(patient);
  if (!scope.patientIds.length) return null;
  const placeholders = buildSqlPlaceholders(scope.patientIds);
  if (treatmentId) {
    return get(
      `SELECT * FROM treatment_records WHERE id = ? AND patient_id IN (${placeholders})`,
      [treatmentId, ...scope.patientIds]
    );
  }
  return get(
    `SELECT * FROM treatment_records
     WHERE patient_id IN (${placeholders}) AND status = 'active'
     ORDER BY start_date DESC, id DESC LIMIT 1`,
    scope.patientIds
  );
}

async function resolvePatientDeviceForPatient(patient, treatmentId = null) {
  if (!patient) return null;
  const scope = await getPatientDataScope(patient);
  if (!scope.patientIds.length) return null;
  const placeholders = buildSqlPlaceholders(scope.patientIds);
  if (treatmentId) {
    return get(
      `SELECT pd.*, tr.medical_record_id, tr.created_at as treatment_created_at
       FROM patient_devices pd
       LEFT JOIN treatment_records tr ON tr.id = pd.bind_treatment_record_id
       WHERE pd.patient_id IN (${placeholders})
         AND (pd.id = ? OR pd.bind_treatment_record_id = ?)
       ORDER BY pd.id DESC
       LIMIT 1`,
      [...scope.patientIds, treatmentId, treatmentId]
    );
  }
  return get(
    `SELECT pd.*, tr.medical_record_id, tr.created_at as treatment_created_at
     FROM patient_devices pd
     LEFT JOIN treatment_records tr ON tr.id = pd.bind_treatment_record_id
     WHERE pd.patient_id IN (${placeholders}) AND pd.status = 'active'
     ORDER BY pd.bound_at DESC, pd.id DESC
     LIMIT 1`,
    scope.patientIds
  );
}

function isPlaceholderTreatmentRecord(record) {
  if (!record) return false;
  const deviceName = String(record.device_product_name || record.device_name_snapshot || record.device_model || '').trim();
  const medicalRecordId = record.medical_record_id ?? record.bind_medical_record_id ?? null;
  return !medicalRecordId && deviceName === PLACEHOLDER_TREATMENT_DEVICE_NAME;
}

async function getMiniProgramWearingLogsForPatientScope(scope, options = {}) {
  if (!scope?.primaryPatient) {
    return { patientDevice: null, logs: [] };
  }
  const patientDevice = await resolvePatientDeviceForPatient(scope.primaryPatient, options.treatmentId);
  const hasRealPatientDevice = patientDevice && !isPlaceholderTreatmentRecord(patientDevice);
  const params = ['mini_program_checkin'];
  let sql = `SELECT * FROM wearing_logs WHERE source = ?`;
  if (options.treatmentId && hasRealPatientDevice) {
    sql += ` AND patient_device_id = ?`;
    params.push(patientDevice.id);
  } else if (Array.isArray(scope.patientIds) && scope.patientIds.length) {
    const placeholders = scope.patientIds.map(() => '?').join(',');
    sql += ` AND patient_id IN (${placeholders})`;
    params.push(...scope.patientIds);
  } else if (hasRealPatientDevice) {
    sql += ` AND patient_device_id = ?`;
    params.push(patientDevice.id);
  } else {
    return { patientDevice: null, logs: [] };
  }
  if (options.limit) {
    sql += ` ORDER BY date DESC LIMIT ${Number(options.limit)}`;
  } else {
    sql += ` ORDER BY date DESC`;
  }
  const logs = await query(sql, params);
  return { patientDevice: hasRealPatientDevice ? patientDevice : null, logs };
}

async function createDefaultSelfPatientForUser(user) {
  const patientNo = await generateUniquePatientNo(async (candidate) => {
    const row = await get(`SELECT id FROM patients WHERE patient_no = ? LIMIT 1`, [candidate]);
    return Boolean(row);
  });
  const rawPhone = typeof user?.phone === 'string' ? user.phone.trim() : '';
  // Stored user phones are already encrypted; keep the same value on the self profile.
  const phoneEnc = rawPhone ? (rawPhone.startsWith('det:') ? rawPhone : encryptPII(rawPhone)) : null;
  const displayName = '';
  const created = await run(
    `INSERT INTO patients (patient_no, user_id, name, relation, gender, age, phone, card_no, source, has_snore)
     VALUES (?, ?, ?, 'self', 0, NULL, ?, ?, 'mini_app', 0)`,
    [patientNo, user.id, displayName, phoneEnc, patientNo]
  );
  await ensureUserPatientLink(user.id, created.id, 'self');
  await run(`UPDATE users SET self_patient_id = ? WHERE id = ?`, [created.id, user.id]);
  return get(`SELECT * FROM patients WHERE id = ?`, [created.id]);
}

function buildTreatmentPhases(treatment, adjustments = []) {
  if (!treatment) return [];
  const start = new Date(treatment.start_date || treatment.bound_at || treatment.created_at);
  const formatYmd = (date) => formatDate(date);
  const firstAdjustment = adjustments.length > 0 ? adjustments[adjustments.length - 1] : null;
  const latestAdjustment = adjustments.length > 0 ? adjustments[0] : null;
  const observationEnd = new Date(start.getTime() + 30 * 24 * 60 * 60 * 1000);
  const phases = [
    { name: '治疗建档', desc: `绑定设备：${treatment.device_product_name || treatment.device_name_snapshot || treatment.device_model}`, date: formatYmd(start), status: 'completed', dot: '1' },
    { name: '初始适配', desc: `初始前伸量 ${Number(treatment.initial_advancement || 0)}mm`, date: formatYmd(start), status: 'completed', dot: '2' },
    {
      name: '舒适观察',
      desc: '持续佩戴并记录每日舒适度',
      date: `${formatYmd(start)} ~ ${formatYmd(observationEnd)}`,
      status: latestAdjustment ? 'completed' : 'active',
      dot: '3'
    },
    {
      name: '参数调整',
      desc: latestAdjustment ? `最近调整至 ${Number(latestAdjustment.adjusted_advancement || treatment.current_advancement)}mm` : '等待医生根据佩戴反馈调整',
      date: latestAdjustment ? formatYmd(latestAdjustment.adjust_date) : (treatment.next_adjust_date ? `预计 ${formatYmd(treatment.next_adjust_date)}` : '待定'),
      status: latestAdjustment ? 'active' : 'pending',
      dot: '4'
    },
    {
      name: '效果巩固',
      desc: '复诊评估鼾声、嗜睡和佩戴依从性',
      date: treatment.next_adjust_date ? formatYmd(treatment.next_adjust_date) : '长期',
      status: firstAdjustment && treatment.status === 'active' ? 'pending' : 'pending',
      dot: '5'
    }
  ];
  return phases;
}

function normalizeNumericId(raw) {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

async function getBookingDateWindow() {
  const row = await get("SELECT key_value FROM system_settings WHERE key_name = 'booking_advance_days'");
  const configured = String(row?.key_value ?? '').trim();
  const days = Number(configured);
  const advanceDays = configured && Number.isSafeInteger(days) && days >= 0 ? days : 7;
  const today = getShanghaiNow();
  return {
    today,
    todayStr: formatShanghaiDate(today),
    maxDateStr: formatShanghaiDate(addShanghaiDays(today, advanceDays))
  };
}

async function rejectOutsideBookingWindow(date, res) {
  const { todayStr, maxDateStr } = await getBookingDateWindow();
  if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= todayStr && date <= maxDateStr) return false;
  res.status(400).json({ code: 400, message: `请选择 ${todayStr} 至 ${maxDateStr} 之间的预约日期` });
  return true;
}

async function getBookingIntervalMinutes() {
  const row = await get(`SELECT key_value FROM system_settings WHERE key_name = 'booking_interval'`);
  const interval = Number(row?.key_value || 30);
  return Number.isFinite(interval) && interval > 0 ? interval : 30;
}

async function getBookingCancelLimit() {
  const row = await get(`SELECT key_value FROM system_settings WHERE key_name = 'booking_cancel_limit'`);
  const match = /^就诊前\s*(\d+(?:\.\d+)?)\s*(小时|天)$/.exec(String(row?.key_value || '').trim());
  const hours = match ? Number(match[1]) * (match[2] === '天' ? 24 : 1) : 0;
  return Number.isFinite(hours) && hours > 0
    ? { cancelLimit: match[0], cancelLimitHours: hours }
    : { cancelLimit: '就诊前2小时', cancelLimitHours: 2 };
}

function buildScheduleSlots(schedule, intervalMinutes = 30) {
  const startParts = String(schedule.start_time || '').slice(0, 5).split(':').map(Number);
  const endParts = String(schedule.end_time || '').slice(0, 5).split(':').map(Number);
  const startMins = (startParts[0] || 0) * 60 + (startParts[1] || 0);
  const endMins = (endParts[0] || 0) * 60 + (endParts[1] || 0);
  if (endMins <= startMins) return [];
  const override = Number(schedule.slot_interval_minutes);
  const fallback = Number(intervalMinutes);
  const safeInterval = override > 0 && Number.isInteger(override) ? override
    : fallback > 0 && Number.isInteger(fallback) ? fallback : 30;
  const lunchStartMins = 12 * 60;
  const lunchEndMins = 14 * 60;
  const slots = [];
  let idx = 0;
  for (let slotStart = startMins; slotStart < endMins; slotStart += safeInterval) {
    const slotEnd = Math.min(slotStart + safeInterval, endMins);
    if (slotStart < lunchEndMins && slotEnd > lunchStartMins) {
      continue;
    }
    const startH = Math.floor(slotStart / 60);
    const startM = slotStart % 60;
    const endH = Math.floor(slotEnd / 60);
    const endM = slotEnd % 60;
    slots.push({
      id: `slot-${schedule.id}-${idx}`,
      scheduleId: schedule.id,
      startTime: `${String(startH).padStart(2, '0')}:${String(startM).padStart(2, '0')}`,
      endTime: `${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`,
      label: `${String(startH).padStart(2, '0')}:${String(startM).padStart(2, '0')}-${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`
    });
    idx++;
  }
  return slots;
}

function getSlotStatusPriority(status) {
  if (status === 'available') return 3;
  if (status === 'booked') return 2;
  if (status === 'disabled') return 1;
  return 0;
}

function mergeSlotsByLabel(slots) {
  const slotMap = new Map();
  (Array.isArray(slots) ? slots : []).forEach((slot) => {
    const key = String(slot?.label || '').trim();
    if (!key) return;
    const existing = slotMap.get(key);
    if (!existing || getSlotStatusPriority(slot.status) > getSlotStatusPriority(existing.status)) {
      slotMap.set(key, slot);
    }
  });
  return Array.from(slotMap.values()).sort((a, b) => a.label.localeCompare(b.label));
}

function getAppointmentStartTime(dateValue, appointmentTime) {
  const dateStr = formatDate(dateValue);
  const [year, month, day] = dateStr.split('-').map(Number);
  const [hours, minutes] = String(appointmentTime || '').split('-')[0].trim().split(':').map(Number);
  return new Date(year, month - 1, day, hours || 0, minutes || 0, 0);
}

async function getAppointmentPayAmount(appt) {
  const requireDepositRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'require_deposit'`);
  const requireDeposit = requireDepositRow ? requireDepositRow.key_value === 'true' : false;
  const depositAmountRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'deposit_amount'`);
  const depositAmount = depositAmountRow ? parseInt(depositAmountRow.key_value, 10) : 5000;
  const apptDepositAmount = appt.deposit_amount !== undefined && appt.deposit_amount !== null
    ? Number(appt.deposit_amount || 0)
    : (requireDeposit ? depositAmount : 0);
  return apptDepositAmount + Number(appt.consult_fee || 0);
}

async function claimWechatOrderPayment(conn, transactionId) {
  // Existing orders predate the claim table. Leave their payment history intact.
  const [[existing]] = await conn.execute('SELECT id FROM orders WHERE wechat_transaction_id=? LIMIT 1', [transactionId]);
  if (existing) throw businessError('微信支付流水已用于其他订单，请核对支付流水', 409);
  try {
    // The unique key serializes claims across different order and appointment locks.
    await conn.execute('INSERT INTO order_wechat_payment_claims(transaction_id) VALUES(?)', [transactionId]);
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') throw businessError('微信支付流水已用于其他订单，请核对支付流水', 409);
    throw error;
  }
}

export async function finalizePaidAppointment(conn, appt, userId, paymentPayload = null) {
  const [[current]] = await conn.execute('SELECT * FROM appointments WHERE id = ? FOR UPDATE', [appt.id]);
  if (!current || Number(current.user_id) !== Number(userId)) throw businessError('预约不存在', 404);
  appt = current;
  const totalPayAmount = await getAppointmentPayAmount(appt);
  if (!paymentPayload || paymentPayload.trade_state !== 'SUCCESS' || paymentPayload.out_trade_no !== appt.appointment_no
    || paymentPayload.amount?.currency !== 'CNY' || Number(paymentPayload.amount?.total) !== totalPayAmount
    || !paymentPayload.transaction_id) throw businessError('支付流水与预约不一致', 409);
  const [existingOrders] = await conn.execute('SELECT * FROM orders WHERE appointment_id = ? ORDER BY id', [appt.id]);
  if (existingOrders.some(order => order.wechat_transaction_id === paymentPayload.transaction_id && order.pay_at)) return false;
  await claimWechatOrderPayment(conn, paymentPayload.transaction_id);
  const alreadyPaid = existingOrders.some(order => order.pay_at && !['cancelled', 'refunded'].includes(order.status) && orderCoversAppointmentFees(order, appt));
  const [[independentCharge]] = await conn.execute("SELECT id FROM appointment_charges WHERE appointment_id=? AND status='paid' LIMIT 1", [appt.id]);
  if (appt.status !== 'pending_payment' || alreadyPaid || independentCharge) {
    // A verified late/duplicate payment must remain visible for a real refund, not revive the booking.
    await conn.execute(`INSERT INTO orders
      (order_no,user_id,type,total_amount,discount_amount,pay_amount,pay_method,pay_at,status,appointment_id,wechat_transaction_id,shipping_address,collection_source)
      VALUES(?,?,'appointment_deposit',?,0,?,'wechat',CURRENT_TIMESTAMP,'refund_pending',?,?,?,'patient_wechat')`,
    [`OD${Date.now()}${crypto.randomBytes(5).toString('hex')}`, appt.user_id, totalPayAmount, totalPayAmount, appt.id,
      paymentPayload.transaction_id, JSON.stringify({ refund_from_status: 'paid', refund_payment_conflict: true, refund_reason: '预约状态已变更或重复支付，需核对退款', refund_applied_at: new Date().toISOString() })]);
    await writeNotification(conn, {userId:appt.user_id, title:"预约付款待核对", content:`预约 ${appt.appointment_no} 收到付款，已转入退款审核，预约状态未改变。`, type:"appointment", businessType:"appointment", businessId:appt.id});
    return false;
  }
  const resolvedUserId = appt.user_id;
  const [updated] = await conn.execute(
    `UPDATE appointments SET status = 'pending', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'pending_payment'`,
    [appt.id]
  );
  if (updated.affectedRows !== 1) throw businessError('预约状态已变更', 409);
  const orderNo = `OD${Date.now()}${crypto.randomBytes(5).toString('hex')}`;
  await conn.execute(
    `INSERT INTO orders (order_no, user_id, type, total_amount, discount_amount, coupon_id, pay_amount, pay_method, pay_at, status, appointment_id, wechat_transaction_id, wechat_prepay_id, collection_source)
     VALUES (?, ?, 'appointment_deposit', ?, 0, NULL, ?, 'wechat', CURRENT_TIMESTAMP, 'paid', ?, ?, ?, 'patient_wechat')`,
    [orderNo, resolvedUserId, totalPayAmount, totalPayAmount, appt.id, paymentPayload?.transaction_id || null, paymentPayload?.prepay_id || null]
  );
  // Appointment fees belong to the appointment, not a seeded product ID.
  await writeNotification(conn, {userId:resolvedUserId, title:"预约支付成功", content:`您已成功支付预约费用 ¥${(totalPayAmount / 100).toFixed(2)} 元。预约号: ${appt.appointment_no}。`, type:"appointment", businessType:"appointment", businessId:appt.id});
  await syncUserMembership(resolvedUserId, conn);
  triggerWecomAppointmentPaidNotification(appt.id, { paymentLabel: '线上支付成功' });
  return true;
}

export async function finalizePaidProductOrder(conn, order, paymentPayload = null) {
  // Cashier creation/cancellation and payment callbacks serialize on the same appointment.
  const [[reference]] = await conn.execute('SELECT appointment_id FROM orders WHERE id=?', [order.id]);
  const [[appointment]] = reference?.appointment_id
    ? await conn.execute('SELECT * FROM appointments WHERE id=? FOR UPDATE', [reference.appointment_id]) : [[]];
  const [[current]] = await conn.execute('SELECT * FROM orders WHERE id = ? FOR UPDATE', [order.id]);
  if (!current) throw businessError('订单不存在', 404);
  if (!paymentPayload || paymentPayload.trade_state !== 'SUCCESS' || paymentPayload.out_trade_no !== current.order_no ||
      paymentPayload.amount?.currency !== 'CNY' || Number(paymentPayload.amount?.total) !== Number(current.pay_amount) ||
      !paymentPayload.transaction_id) throw businessError('支付流水与订单不一致', 409);
  if (current.status !== 'pending' && !(current.status === 'cancelled' && !current.pay_at)) {
    if (current.pay_at && current.wechat_transaction_id === paymentPayload.transaction_id) return false;
    throw businessError('订单状态与支付结果不一致，请核对支付流水', 409);
  }
  await claimWechatOrderPayment(conn, paymentPayload.transaction_id);
  if (!current.pay_at) {
    const source = current.pay_method === 'wechat_native' ? 'wechat_native'
      : current.pay_method === 'wechat_micropay' ? 'wechat_micropay' : 'patient_wechat';
    await conn.execute('UPDATE orders SET collection_source=? WHERE id=?', [source,current.id]);
  }
  if (current.status === 'cancelled' && !current.pay_at) {
    const address = typeof current.shipping_address === 'string' ? JSON.parse(current.shipping_address || '{}') : (current.shipping_address || {});
    Object.assign(address, { refund_from_status: 'cancelled', refund_payment_conflict: true, refund_reason: '取消订单后收到支付成功通知',
      refund_description: '库存已释放，禁止发货，请审核原路退款', refund_applied_at: new Date().toISOString() });
    await conn.execute("UPDATE orders SET status='refund_pending', pay_method='wechat', pay_at=CURRENT_TIMESTAMP, wechat_transaction_id=?, shipping_address=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
      [paymentPayload.transaction_id, JSON.stringify(address), current.id]);
    await writeNotification(conn, {userId:current.user_id, title:"取消订单收到付款", content:`订单 ${current.order_no} 已收到付款，已转入退款审核，不会重复发货。`, type:"order", businessType:"order", businessId:current.id});
    return false;
  }
  order = current;
  let address = {};
  try {
    address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address) : (order.shipping_address || {});
  } catch (error) {}
  const deliveryMethod = address.deliveryMethod === 'pickup' || address.deliveryMethod === 'offline'
    ? 'pickup'
    : (order.type === 'online' ? 'online' : 'pickup');
  const nextStatus = deliveryMethod === 'online' ? 'shipping' : address.deliveryMethod === 'pickup_pending' ? 'processing' : 'paid';
  const [items] = await conn.execute(
    `SELECT oi.quantity, oi.product_id, p.category
     FROM order_items oi
     LEFT JOIN products p ON p.id = oi.product_id
     WHERE oi.order_id = ?`,
    [order.id]
  );

  if (appointment && orderCoversAppointmentFees(order, appointment)) {
    const [otherOrders] = await conn.execute('SELECT * FROM orders WHERE appointment_id=? AND id<>?', [appointment.id, order.id]);
    const alreadyPaid = otherOrders.some(row => row.pay_at && !['cancelled', 'refunded'].includes(row.status) && orderCoversAppointmentFees(row, appointment));
    if (appointment.status !== 'pending_payment' || alreadyPaid) {
      // Release this pending bill's reservation once; refund settlement must not restock it again.
      for (const item of items) {
        if (item.category !== 'service') await conn.execute('UPDATE products SET stock=stock+? WHERE id=?', [item.quantity, item.product_id]);
      }
      Object.assign(address, { refund_from_status: 'cancelled', refund_payment_conflict: true,
        refund_reason: '预约费用已支付或预约状态已变更，整笔收银单待原路退款', refund_applied_at: new Date().toISOString() });
      await conn.execute("UPDATE orders SET status='refund_pending', pay_at=CURRENT_TIMESTAMP, wechat_transaction_id=?, shipping_address=?, updated_at=CURRENT_TIMESTAMP WHERE id=?",
        [paymentPayload.transaction_id, JSON.stringify(address), order.id]);
      await writeNotification(conn, {userId:order.user_id, title:"付款待核对", content:`订单 ${order.order_no} 已收到付款，因预约付款冲突转入退款审核，不会重复发货。`, type:"order", businessType:"order", businessId:order.id});
      return false;
    }
  }

  const [paymentUpdate] = await conn.execute(
    `UPDATE orders
     SET status = ?,
         pay_at = CURRENT_TIMESTAMP,
         wechat_transaction_id = COALESCE(?, wechat_transaction_id),
         wechat_prepay_id = COALESCE(?, wechat_prepay_id),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = 'pending'`,
    [nextStatus, paymentPayload?.transaction_id || null, paymentPayload?.prepay_id || null, order.id]
  );
  if (paymentUpdate.affectedRows !== 1) throw businessError('订单支付状态已变更', 409);
  await settlePaidAppointmentOrder(conn, { ...order, status: nextStatus, pay_at: new Date() }, appointment);

  for (const item of items) {
    if (item.category !== 'service') {
      await conn.execute(
        `UPDATE products SET sales_count = sales_count + ? WHERE id = ?`,
        [item.quantity, item.product_id]
      );
    }
  }

  await writeNotification(conn, {userId:order.user_id, title:"商品购买成功", content:`您已成功支付商品订单，支付金额 ¥${(order.pay_amount / 100).toFixed(2)}。订单号: ${order.order_no}。${nextStatus === 'shipping' ? '我们会尽快为您安排发货。' : '请按门店通知到店取货。'}`, type:"order", businessType:"order", businessId:order.id});

  await createPendingDistributionCommission(conn, order, order.user_id);
  await syncUserMembership(order.user_id, conn);
  await createPaidFulfillment(conn, order);
  return true;
}

const DISTRIBUTOR_LEVEL_LABELS = {
  silver: '银牌',
  gold: '金牌',
  diamond: '钻石'
};

function getDistributorLevelLabel(level) {
  return DISTRIBUTOR_LEVEL_LABELS[level] || DISTRIBUTOR_LEVEL_LABELS.silver;
}

const getDistributionFeatureConfig = async () => (await import('../distribution-ledger.js')).getDistributionFeatureConfig();

function buildInviteCode(userId) {
  return `HJ${String(userId).padStart(4, '0')}${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

async function ensureDistributor(userId, conn = null) {
  const executor = conn || { execute: query };
  const existing = await get(`SELECT * FROM distributors WHERE user_id = ?`, [userId]);
  if (existing) return existing;

  const user = await get(`SELECT nickname, avatar_url FROM users WHERE id = ?`, [userId]);
  if (!user) return null;

  let inviteCode = buildInviteCode(userId);
  for (let i = 0; i < 5; i += 1) {
    const duplicate = await get(`SELECT id FROM distributors WHERE invite_code = ?`, [inviteCode]);
    if (!duplicate) break;
    inviteCode = buildInviteCode(userId);
  }

  await executor.execute(
    `INSERT INTO distributors (user_id, nickname, avatar_url, level, invite_code, invite_qr_url, total_commission, available_commission, withdrawn_amount, status)
     VALUES (?, ?, ?, 'silver', ?, ?, 0, 0, 0, 'pending')`,
    [userId, user.nickname || `用户${userId}`, user.avatar_url || null, inviteCode, '/static/demo/qrcode.png']
  );

  return get(`SELECT * FROM distributors WHERE user_id = ?`, [userId]);
}

async function getDistributionWithdrawRecordList(userId) {
  const list = await query(
    `SELECT w.*, t.state AS wechat_payout_state FROM withdraw_records w
     LEFT JOIN wechat_withdraw_transfers t ON t.withdraw_id=w.id
     WHERE w.user_id = ? ORDER BY w.created_at DESC, w.id DESC`,
    [userId]
  );
  return list.map(item => ({
    id: item.id.toString(),
    amount: item.amount,
    fee: item.fee,
    actualAmount: item.actual_amount,
    accountInfo: publicWithdrawAccount(item.account_info),
    status: item.status,
    wechatPayoutState: item.wechat_payout_state || undefined,
    createdAt: item.created_at,
    completedAt: item.completed_at
  }));
}

async function refreshDistributorLevel(distributorId, conn = null) {
  if (!distributorId) return 'silver';
  const read = conn ? async (sql, params) => (await conn.execute(sql, params))[0][0] : get;
  const directOrders = await read(
    `SELECT COUNT(DISTINCT order_id) as count
     FROM distribution_orders
     WHERE distributor_id = ? AND commission_level = 1 AND status != 'refunded'`,
    [distributorId]
  );
  const count = Number(directOrders?.count || 0);
  let nextLevel = 'silver';
  if (count >= 50) {
    nextLevel = 'diamond';
  } else if (count >= 10) {
    nextLevel = 'gold';
  }

  const executor = conn || { execute: query };
  await executor.execute(`UPDATE distributors SET level = ? WHERE id = ?`, [nextLevel, distributorId]);
  return nextLevel;
}

async function settleEligibleDistributionCommissions(userId) {
  const { settleCommissions } = await import('../distribution-ledger.js');
  return settleCommissions(userId);
}

const getCachedDistributionQr = createInviteQrCache({
  getToken: getWechatMiniAccessToken,
  saveUrl: (url, id) => run('UPDATE distributors SET invite_qr_url = ? WHERE id = ?', [url, id])
});

async function ensureDistributionInviteQrUrl(distributor, req) {
  const result = await getCachedDistributionQr(distributor);
  return { ...result, url: result.url ? toAbsoluteAssetUrl(req, result.url) : '' };
}

async function getDistributionSummary(userId, req = null, { createIfMissing = false } = {}) {
  await settleEligibleDistributionCommissions(userId);
  const featureConfig = await getDistributionFeatureConfig();
  const membership = await getCurrentUserMembership(userId);
  const memberLevel = String(membership?.level || 'normal');
  const distributor = createIfMissing
    ? await ensureDistributor(userId)
    : await get(`SELECT * FROM distributors WHERE user_id = ?`, [userId]);
  const wechatWithdraw = featureConfig.enableDistribution ? await getWechatWithdrawalConfig() : null;

  if (!distributor) {
    if (createIfMissing) {
      throw new Error('生成分销身份失败');
    }
    return {
      isDistributor: false,
      memberLevel,
      teamCount: 0,
      teamLevel2Count: 0,
      totalInvites: 0,
      totalOrders: 0,
      totalSales: 0,
      availableCommission: 0,
      totalCommission: 0,
      withdrawnAmount: 0,
      frozenCommission: 0,
      level: 'silver',
      levelLabel: getDistributorLevelLabel('silver'),
      inviteCode: '',
      inviteQrCode: '',
      inviteQrReason: '',
      settleDays: featureConfig.settleDays,
      minWithdrawAmount: featureConfig.minWithdrawAmount,
      withdrawFeeRates: featureConfig.withdrawFeeRates,
      wechatWithdrawEnabled: Boolean(wechatWithdraw),
      ...(wechatWithdraw ? { wechatWithdrawMin: wechatWithdraw.minAmount, wechatWithdrawMax: wechatWithdraw.maxAmount } : {})
    };
  }

  const inviteQrResult = await ensureDistributionInviteQrUrl(distributor, req);
  const inviteQrCode = inviteQrResult.url || '';
  const inviteQrReason = inviteQrResult.reason || '';

  const [lv1, lv2, orderStats, pendingStats] = await Promise.all([
    get(`SELECT COUNT(*) as count FROM distribution_relationships WHERE parent_user_id = ? AND level = 1`, [userId]),
    get(`SELECT COUNT(*) as count FROM distribution_relationships WHERE parent_user_id = ? AND level = 2`, [userId]),
    get(
      `SELECT COUNT(DISTINCT order_id) as total_orders, COALESCE(SUM(order_amount), 0) as total_sales
       FROM distribution_orders
       WHERE distributor_id = ? AND status != 'refunded'`,
      [distributor.id]
    ),
    get(
      `SELECT COALESCE(SUM(commission_amount), 0) as frozen_commission
       FROM distribution_orders
       WHERE distributor_id = ? AND status = 'pending'`,
      [distributor.id]
    )
  ]);

  const directTeamCount = Number(lv1?.count || 0);
  const secondTeamCount = Number(lv2?.count || 0);
  if (directTeamCount > 0 && distributor.status === 'pending') {
    const activation = await runAndNotify(`UPDATE distributors SET status = 'active' WHERE id = ? AND status = 'pending'`, [distributor.id], 'promoter',distributor.id,'status');
    if (activation.changes) distributor.status = 'active';
  }

  return {
    isDistributor: distributor.status === 'active' && directTeamCount > 0,
    memberLevel,
    teamCount: directTeamCount,
    teamLevel2Count: secondTeamCount,
    totalInvites: directTeamCount + secondTeamCount,
    totalOrders: Number(orderStats?.total_orders || 0),
    totalSales: Number(orderStats?.total_sales || 0),
    availableCommission: Number(distributor.available_commission || 0),
    totalCommission: Number(distributor.total_commission || 0),
    withdrawnAmount: Number(distributor.withdrawn_amount || 0),
    frozenCommission: Number(pendingStats?.frozen_commission || 0),
    level: distributor.level,
    levelLabel: getDistributorLevelLabel(distributor.level),
    inviteCode: distributor.invite_code,
    inviteQrCode,
    inviteQrReason,
    settleDays: featureConfig.settleDays,
    minWithdrawAmount: featureConfig.minWithdrawAmount,
    withdrawFeeRates: featureConfig.withdrawFeeRates,
    wechatWithdrawEnabled: Boolean(wechatWithdraw),
    ...(wechatWithdraw ? { wechatWithdrawMin: wechatWithdraw.minAmount, wechatWithdrawMax: wechatWithdraw.maxAmount } : {})
  };
}

async function buildMiniProgramLoginPayload(user, activeOpenid = '') {
  const membership = await getCurrentUserMembership(user.id);
  const selfPatient = await getSelfPatientForUser(user.id);
  const distributor = await get(
    `SELECT d.id
     FROM distributors d
     WHERE d.user_id = ?
       AND d.status = 'active'
       AND EXISTS (
         SELECT 1 FROM distribution_relationships r
         WHERE r.parent_user_id = d.user_id AND r.level = 1
       )`,
    [user.id]
  );

  const sessionOpenid = activeOpenid || user.openid || '';
  const token = jwt.sign(
    { id: user.id, openid: sessionOpenid },
    JWT_SECRET,
    { expiresIn: '30d' }
  );

  return {
    access_token: token,
    refresh_token: `refresh_${crypto.randomBytes(8).toString('hex')}`,
    user: {
      id: user.id.toString(),
      nickname: user.nickname,
      avatar: publicAvatar(user.avatar_url || selfPatient?.avatar_url || ''),
      phone: decryptPII(user.phone) || '',
      memberLevel: membership?.level || 'normal',
      memberLevelTitle: membership?.title || '',
      isDistributor: Boolean(distributor)
    },
    expires_in: 2592000
  };
}

export async function createPendingDistributionCommission(conn, order, userId) {
  return createReferralCommissions(conn, order, userId);
}

export async function cancelPendingProductOrder(conn, orderId, userId, expiredOnly = false, provider = null) {
  const [[reference]] = await conn.execute('SELECT appointment_id FROM orders WHERE id=? AND user_id=?', [orderId, userId]);
  if (reference?.appointment_id) await conn.execute('SELECT id FROM appointments WHERE id=? FOR UPDATE', [reference.appointment_id]);
  const [[order]] = await conn.execute('SELECT * FROM orders WHERE id = ? AND user_id = ? FOR UPDATE', [orderId, userId]);
  if (!order) throw businessError('订单不存在', 404);
  if (order.status !== 'pending') {
    if (expiredOnly) return false;
    throw businessError('只能取消待支付订单，请刷新状态', 409);
  }
  if (order.wechat_prepay_id || ['wechat_native', 'wechat_micropay'].includes(order.pay_method)) {
    provider ||= {
      query: order.pay_method === 'wechat_micropay' ? queryMicroPayOrderByOutTradeNo : queryOrderByOutTradeNo,
      close: order.pay_method === 'wechat_micropay'
        ? async () => { throw businessError('付款码订单请先在商户平台确认撤销，再同步状态', 409); }
        : closeOrderByOutTradeNo
    };
    const payment = await provider.query(order.order_no);
    if (payment.trade_state === 'SUCCESS') {
      await finalizePaidProductOrder(conn, order, payment);
      return false;
    }
    if (payment.trade_state === 'NOTPAY') {
      await provider.close(order.order_no);
      const closed = await provider.query(order.order_no);
      if (closed.trade_state !== 'CLOSED') throw businessError('支付渠道尚未确认关单，请稍后重试', 409);
    } else if (!['CLOSED', 'REVOKED'].includes(payment.trade_state)) {
      throw businessError('支付状态尚未确认，暂不能取消订单', 409);
    }
  }
  const [result] = await conn.execute(`UPDATE orders SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
    WHERE id = ? AND status = 'pending' ${expiredOnly ? 'AND created_at < DATE_SUB(NOW(), INTERVAL 30 MINUTE)' : ''}`, [orderId]);
  if (result.affectedRows !== 1) return false;
  const [items] = await conn.execute("SELECT oi.* FROM order_items oi JOIN products p ON p.id=oi.product_id WHERE oi.order_id=? AND p.category<>'service' ORDER BY oi.product_id", [orderId]);
  for (const item of items) {
    await conn.execute('UPDATE products SET stock = stock + ? WHERE id = ?', [item.quantity, item.product_id]);
  }
  if (order.coupon_id) await conn.execute("UPDATE user_coupons SET status = 'active', used_at = NULL WHERE id = ? AND user_id = ? AND status = 'used'", [order.coupon_id, userId]);
  await writeNotification(conn, {userId:userId, title:"订单已取消", content:`订单 ${order.order_no} 已取消，库存和优惠券已恢复。`, type:"order", businessType:"order", businessId:order.id});
  return true;
}

const pendingExpiryChecks = new Set();

async function closeExpiredPendingOrders(userId, orderId = null) {
  const expiredOrders = await query(
    `SELECT * FROM orders
     WHERE user_id = ? AND type IN ('product', 'online', 'offline') AND status = 'pending'
       AND created_at < DATE_SUB(NOW(), INTERVAL 30 MINUTE)${orderId === null ? '' : ' AND id = ?'}`,
    orderId === null ? [userId] : [userId, orderId]
  );
  for (const order of expiredOrders) {
    const key = String(order.id);
    if (pendingExpiryChecks.has(key)) continue;
    pendingExpiryChecks.add(key);
    const reconcile = async () => {
      try {
        await transaction(conn => cancelPendingProductOrder(conn, order.id, userId, true));
      } catch (error) {
        console.warn('[Order Expiry] Reconciliation failed:', order.id, error.message || error);
      } finally {
        pendingExpiryChecks.delete(key);
      }
    };
    if (order.wechat_prepay_id || ['wechat_native', 'wechat_micropay'].includes(order.pay_method)) {
      // WeChat timeout can exceed the read request's deadline.
      setImmediate(reconcile);
    } else {
      await reconcile();
    }
  }
}


// ----------------------------------------
// 11. WECHAT MINI PROGRAM API (v1)
// ----------------------------------------

app.post('/api/v1/logs/mini-program', async (req, res) => {
  try {
    await writeMiniProgramLog(req, req.body || {});
    res.json({ code: 0, message: 'success' });
  } catch (error) {
    console.error('mini-program log write failed:', error);
    res.status(500).json({ code: 500, message: '日志上报失败' });
  }
});


// Dedicated development account; never adopt, merge or overwrite a WeChat identity.
app.post('/api/v1/auth/local-login', async (req, res) => {
  if (!canUseLocalDevLogin(req)) return res.status(404).json({ code: 404, message: '接口不存在' });
  const openid = 'local_devtools_dedicated_user_v1';
  await run(`INSERT INTO users (openid, nickname, points) VALUES (?, ?, 0)
    ON DUPLICATE KEY UPDATE openid = VALUES(openid)`, [openid, '本地测试用户']);
  let user = await get('SELECT * FROM users WHERE openid = ?', [openid]);
  if (!await getSelfPatientForUser(user.id)) await createDefaultSelfPatientForUser(user);
  await syncUserMembership(user.id);
  user = await get('SELECT * FROM users WHERE id = ?', [user.id]);
  const payload = await buildMiniProgramLoginPayload(user);
  payload.access_token = jwt.sign({ id: user.id, openid, authSource: 'local-dev' }, JWT_SECRET, { expiresIn: '8h' });
  payload.expires_in = 28800;
  res.json({ code: 0, message: 'success', data: payload });
});

async function detachWechatIdentityFromUser(sourceUser, openid, unionid = null) {
  if (!sourceUser?.id || !openid) return;
  try {
    await run(
      `DELETE FROM user_oauth_bindings WHERE user_id = ? AND platform = ? AND openid = ?`,
      [sourceUser.id, WX_MINI_PLATFORM, openid]
    );
  } catch (error) {
    if (!/doesn't exist|no such table|ER_NO_SUCH_TABLE/i.test(error?.message || '')) throw error;
  }

  let nextOpenid = sourceUser.openid;
  if (sourceUser.openid === openid) {
    let fallbackBinding = null;
    try {
      fallbackBinding = await get(
        `SELECT openid FROM user_oauth_bindings WHERE user_id = ? AND platform = ? ORDER BY last_login_at DESC, id DESC LIMIT 1`,
        [sourceUser.id, WX_MINI_PLATFORM]
      );
    } catch (error) {
      if (!/doesn't exist|no such table|ER_NO_SUCH_TABLE/i.test(error?.message || '')) throw error;
    }
    nextOpenid = fallbackBinding?.openid || `unbound_${sourceUser.id}_${crypto.randomBytes(4).toString('hex')}`;
  }

  const shouldClearUnion = unionid && sourceUser.unionid === unionid;
  if (nextOpenid !== sourceUser.openid || shouldClearUnion) {
    await run(
      `UPDATE users SET openid = ?, unionid = ? WHERE id = ?`,
      [nextOpenid, shouldClearUnion ? null : (sourceUser.unionid || null), sourceUser.id]
    );
  }
}

// 1. WeChat Login
app.post('/api/v1/auth/wx-login', async (req, res) => {
  const { code, phoneCode } = req.body;
  if (!code) {
    try {
      await writeMiniProgramLog(req, {
        level: 'warn',
        event: 'login_missing_code',
        message: 'wx-login request missing code',
        statusCode: 400,
        extra: {
          hasPhoneCode: Boolean(phoneCode),
        },
      });
    } catch (logError) {
      console.error('write mini login_missing_code log failed:', logError);
    }
    return res.status(400).json({ code: 400, message: 'code不能为空' });
  }

  try {
    let phone = null;
    let encryptedPhone = null;
    if (phoneCode) {
      phone = await getWechatMiniPhoneNumber(phoneCode);
      encryptedPhone = encryptPII(phone);
    }

    const session = await exchangeWechatMiniCode(code);
    const openid = session.openid;
    const unionid = String(session.unionid || '').trim() || null;
    let user = await findUserByWechatIdentity(openid, unionid);

    // Older clients renew via this same endpoint without phoneCode. Renewal may
    // only restore a verified existing account, never register or repair profiles.
    if (!phoneCode) {
      if (!user?.phone || !user.phone_verified_at) {
        return res.status(401).json({ code: 401, message: '请重新授权手机号登录' });
      }
      await upsertWechatBinding(run, { userId: user.id, openid, unionid });
      const payload = await buildMiniProgramLoginPayload(user, openid);
      return res.json({ code: 0, message: 'success', data: payload });
    }

    if (!user) {
      const existingUserByPhone = encryptedPhone
        ? await get(
            `SELECT *
             FROM users
             WHERE phone = ? OR phone = ?
             ORDER BY CASE WHEN phone_verified_at IS NULL THEN 1 ELSE 0 END ASC, id ASC
             LIMIT 1`,
            [encryptedPhone, phone]
          )
        : null;
      if (existingUserByPhone) {
        if (!isRealWechatOpenid(existingUserByPhone.openid) && isRealWechatOpenid(openid)) {
          await run(`UPDATE users SET openid = ? WHERE id = ?`, [openid, existingUserByPhone.id]);
        }
        await ensureUserWechatBindingRow(existingUserByPhone, run);
        await upsertWechatBinding(run, { userId: existingUserByPhone.id, openid, unionid });
        user = await get(`SELECT * FROM users WHERE id = ?`, [existingUserByPhone.id]);
      } else {
        const nickname = phone ? `微信用户${String(phone).slice(-4)}` : '微信用户';
        const result = await run(
          `INSERT INTO users (openid, unionid, nickname, phone, points) VALUES (?, ?, ?, ?, 0)`,
          [openid, unionid, nickname, encryptedPhone]
        );
        await upsertWechatBinding(run, { userId: result.id, openid, unionid });
        user = await get(`SELECT * FROM users WHERE id = ?`, [result.id]);
      }
    } else {
      const existingVerifiedPhone = user.phone && user.phone_verified_at ? decryptPII(user.phone) : '';
      const switchingToDifferentVerifiedPhone = Boolean(
        phone && existingVerifiedPhone && existingVerifiedPhone !== String(phone)
      );

      if (switchingToDifferentVerifiedPhone) {
        await ensureUserWechatBindingRow(user, run);
        await detachWechatIdentityFromUser(user, openid, unionid);
        const targetByPhone = await get(
          `SELECT *
           FROM users
           WHERE (phone = ? OR phone = ?) AND id != ?
           ORDER BY CASE WHEN phone_verified_at IS NULL THEN 1 ELSE 0 END ASC, id ASC
           LIMIT 1`,
          [encryptedPhone, phone, user.id]
        );
        if (targetByPhone) {
          if (!isRealWechatOpenid(targetByPhone.openid) && isRealWechatOpenid(openid)) {
            await run(`UPDATE users SET openid = ? WHERE id = ?`, [openid, targetByPhone.id]);
          }
          await ensureUserWechatBindingRow(targetByPhone, run);
          await upsertWechatBinding(run, { userId: targetByPhone.id, openid, unionid });
          user = await get(`SELECT * FROM users WHERE id = ?`, [targetByPhone.id]);
        } else {
          const nickname = `微信用户${String(phone).slice(-4)}`;
          const result = await run(
            `INSERT INTO users (openid, unionid, nickname, phone, points) VALUES (?, ?, ?, ?, 0)`,
            [openid, unionid, nickname, encryptedPhone]
          );
          await upsertWechatBinding(run, { userId: result.id, openid, unionid });
          user = await get(`SELECT * FROM users WHERE id = ?`, [result.id]);
        }
      } else {
        await ensureUserWechatBindingRow(user, run);
        await upsertWechatBinding(run, { userId: user.id, openid, unionid });
        if (encryptedPhone) {
          const existingUserByPhone = await get(
            `SELECT *
             FROM users
             WHERE (phone = ? OR phone = ?) AND id != ?
             ORDER BY CASE WHEN phone_verified_at IS NULL THEN 1 ELSE 0 END ASC, id ASC
             LIMIT 1`,
            [encryptedPhone, phone, user.id]
          );
          if (existingUserByPhone) {
            user = await mergeUserAccountIntoExistingUser(user.id, existingUserByPhone.id, {
              openid,
              unionid,
              phoneEnc: encryptedPhone
            });
          } else if (!user.phone) {
            await run(`UPDATE users SET phone = ? WHERE id = ?`, [encryptedPhone, user.id]);
            user.phone = encryptedPhone;
          }
        }
      }
    }

    if (unionid && !user.unionid) {
      const unionConflict = await get(`SELECT id FROM users WHERE unionid = ? AND id != ? LIMIT 1`, [unionid, user.id]);
      if (!unionConflict) {
        await run(`UPDATE users SET unionid = ? WHERE id = ?`, [unionid, user.id]);
        user.unionid = unionid;
      }
    }
    await upsertWechatBinding(run, { userId: user.id, openid, unionid });

    if (encryptedPhone) {
      await run(
        `UPDATE users SET phone = ?, phone_verified_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [encryptedPhone, user.id]
      );
      user.phone = encryptedPhone;
    }

    user = await get(`SELECT * FROM users WHERE id = ?`, [user.id]);
    await syncUserMembership(user.id);
    let selfPatient = encryptedPhone ? await getIdentityMatchedPatient({ userId: user.id, phoneEnc: encryptedPhone }) : null;
    if (selfPatient) {
      await bindUserToSelfPatient(user.id, selfPatient.id, {
        phoneEnc: encryptedPhone
      });
    } else {
      selfPatient = await getSelfPatientForUser(user.id);
      if (!selfPatient) {
        selfPatient = await createDefaultSelfPatientForUser({
          ...user,
          phone: encryptedPhone || user.phone
        });
      } else if (encryptedPhone && !selfPatient.phone) {
        await bindUserToSelfPatient(user.id, selfPatient.id, {
          phoneEnc: encryptedPhone || user.phone
        });
      }
    }

    // Explicit phone authorization may replace an existing account phone.
    // Keep the selected self profile in sync even when it already has a phone;
    // reuse the encrypted value rather than encrypting it a second time.
    if (encryptedPhone && selfPatient && selfPatient.phone !== encryptedPhone) {
      await run(
        `UPDATE patients SET phone = ? WHERE id = ? AND user_id = ? AND relation = 'self'`,
        [encryptedPhone, selfPatient.id, user.id]
      );
    }

    user = await get(`SELECT * FROM users WHERE id = ?`, [user.id]);

    const payload = await buildMiniProgramLoginPayload(user, openid);

    res.json({
      code: 0,
      message: 'success',
      data: payload
    });
  } catch (error) {
    console.error('wx-login error:', error);
    const statusCode = Number(error.statusCode || 500);
    try {
      fs.appendFileSync('./login_errors.log', `[${new Date().toISOString()}] Error: ${error.message}\nStack: ${error.stack}\nBody: ${JSON.stringify(req.body)}\n\n`);
    } catch (e) {}
    try {
      await writeMiniProgramLog(req, {
        level: 'error',
        event: 'login_server_failed',
        message: error.message || 'wx-login server failed',
        statusCode,
        extra: {
          errorCode: error.code,
          wechatError: error.data,
          hasPhoneCode: Boolean(phoneCode),
          hasCode: Boolean(code),
        },
      });
    } catch (logError) {
      console.error('write mini login_server_failed log failed:', logError);
    }
    res.status(statusCode).json({
      code: statusCode,
      message: '\u767b\u5f55\u5931\u8d25',
      errorCode: error.code || '',
      detail: error.message || '',
      wechatError: error.data || null
    });
  }
});

app.post('/api/v1/auth/password-login', async (req, res) => {
  const phone = String(req.body.phone || '').trim();
  const password = String(req.body.password || '');

  if (!/^1\d{10}$/.test(phone)) {
    return res.status(400).json({ code: 400, message: '请输入正确的11位手机号码' });
  }

  if (!password) {
    return res.status(400).json({ code: 400, message: '请输入登录密码' });
  }

  try {
    const encryptedPhone = encryptPII(phone);
    const user = await get(
      `SELECT *
       FROM users
       WHERE phone = ? OR phone = ?
       ORDER BY CASE WHEN password_hash IS NULL OR password_hash = '' THEN 1 ELSE 0 END ASC,
                updated_at DESC,
                id DESC
       LIMIT 1`,
      [encryptedPhone, phone]
    );

    if (!user) {
      return res.status(404).json({ code: 404, message: '该手机号暂未注册，请先使用手机号快捷登录' });
    }

    if (!user.password_hash) {
      return res.status(400).json({ code: 400, message: '该账号暂未设置登录密码，请先在账号安全中设置密码' });
    }

    if (!verifyPassword(password, user.password_hash)) {
      return res.status(400).json({ code: 400, message: '手机号或密码不正确' });
    }

    const payload = await buildMiniProgramLoginPayload(user);

    res.json({
      code: 0,
      message: 'success',
      data: payload
    });
  } catch (error) {
    console.error('password-login error:', error);
    res.status(500).json({ code: 500, message: '密码登录失败' });
  }
});

// 2. User Profile (GET)
app.get('/api/v1/user/profile', authenticateWxToken, async (req, res) => {
  try {
    const user = await get(`SELECT * FROM users WHERE id = ?`, [req.user.id]);
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户未找到' });
    }
    await syncUserMembership(user.id);
    const membership = await getCurrentUserMembership(user.id);
    const patient = await getSelfPatientForUser(req.user.id);
    const distributor = await get(
      `SELECT d.id, d.level, d.status,
              (SELECT COUNT(*) FROM distribution_relationships r WHERE r.parent_user_id = d.user_id AND r.level = 1) as direct_count
       FROM distributors d
       WHERE d.user_id = ?`,
      [req.user.id]
    );
    res.json({
      code: 0,
      message: 'success',
      data: {
        id: patient ? patient.id.toString() : user.id.toString(),
        nickname: user.nickname,
        avatar: publicAvatar(user.avatar_url || patient?.avatar_url || ''),
        gender: patient ? patient.gender : null,
        age: patient && patient.age !== null && patient.age !== undefined ? patient.age : calculateAgeFromBirthday(user.birthday),
        phone: decryptPII(user.phone) || (patient ? decryptPII(patient.phone) : ''),
        idCard: patient ? (decryptPII(patient.id_card) || '') : '',
        cardNo: patient ? getPatientRecordNo(patient) : '',
        birthday: user.birthday ? formatDate(user.birthday) : null,
        memberLevel: membership?.level || 'normal',
        memberLevelTitle: membership?.title || '',
        isDistributor: !!distributor && distributor.status === 'active' && Number(distributor.direct_count || 0) > 0,
        distributorLevel: distributor?.level || ''
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取个人资料失败' });
  }
});

// 3. User Profile (PUT)
app.put('/api/v1/user/profile', authenticateWxToken, async (req, res) => {
  const { nickname, gender, age, birthday, idCard, avatar, avatarUrl } = req.body;
  if (nickname !== undefined && nickname !== null && typeof nickname !== 'string') {
    return res.status(400).json({ code: 400, message: '昵称格式无效' });
  }
  const rawNickname = typeof nickname === 'string' ? nickname.trim() : '';
  const nicknameClean = rawNickname ? escapeHtml(rawNickname) : null;
  const idCardClean = idCard ? escapeHtml(idCard).toUpperCase() : null;
  const idCardEnc = idCardClean ? encryptPII(idCardClean) : null;
  const birthdayClean = birthday === '' || !birthday ? null : birthday;
  const genderClean = gender === undefined ? null : Number(gender);
  if (genderClean !== null && ![0, 1, 2].includes(genderClean)) return res.status(400).json({ code: 400, message: '请选择有效性别' });
  if (birthdayClean && !normalizeFamilyBirthday(birthdayClean)) return res.status(400).json({ code: 400, message: '出生日期无效' });
  const ageClean = age !== undefined ? age : calculateAgeFromBirthday(birthdayClean);
  const avatarValue = avatar || avatarUrl ? String(avatar || avatarUrl).trim() : null;
  // Private upload responses are signed for display. Persist the path so it can be signed again on read.
  const avatarPublicPath = publicAvatarUploadPath(avatarValue);
  const privateAvatarPath = avatarPublicPath ? '' : privateUploadPath(avatarValue);
  const avatarClean = avatarValue ? (avatarPublicPath || privateAvatarPath || escapeHtml(avatarValue)) : null;
  if (avatarClean && !/^.{0,255}$/su.test(avatarClean)) {
    return res.status(400).json({ code: 400, message: '头像地址过长' });
  }
  if (idCard && !/^\d{17}[\dXx]$/.test(String(idCard))) {
    return res.status(400).json({ code: 400, message: '身份证格式不正确' });
  }
  try {
    if (privateAvatarPath && !await canReadPrivateUpload(privateAvatarPath, req.user)) {
      return res.status(403).json({ code: 403, message: '无权使用此头像' });
    }
    if (avatarClean && !avatarPublicPath && !privateAvatarPath && !avatarClean.startsWith('/static/')) {
      const currentAvatarUser = await get(`SELECT avatar_url FROM users WHERE id = ?`, [req.user.id]);
      if (!currentAvatarUser || avatarClean !== currentAvatarUser.avatar_url) {
        return res.status(403).json({ code: 403, message: '无权使用此头像' });
      }
    }
    let changedNickname = null;
    if (nicknameClean) {
      const user = await get('SELECT openid, nickname, community_nickname FROM users WHERE id=?', [req.user.id]);
      if (!user) return res.status(401).json({ code: 401, message: '未授权或登录过期' });
      if (nicknameClean !== user.nickname) {
        const decision = await checkWechatText({ openid: req.user.openid || user.openid, scene: 1, content: rawNickname });
        if (rejectUncheckedContent(res, decision === 'pass' && checkSensitiveWords(rawNickname) ? 'blocked' : decision)) return;
        changedNickname = nicknameClean;
      }
    }
    await transaction(async (conn) => {
      await conn.execute(
        `UPDATE users
         SET nickname = COALESCE(?, nickname),
             community_nickname = COALESCE(?, community_nickname),
             birthday = COALESCE(?, birthday),
             avatar_url = COALESCE(?, avatar_url)
         WHERE id = ?`,
        [changedNickname, changedNickname, birthdayClean, avatarClean, req.user.id]
      );

      const [[currentUser]] = await conn.execute(`SELECT * FROM users WHERE id = ? LIMIT 1`, [req.user.id]);
      let selfPatient = await getSelfPatientForUserWithConn(conn, req.user.id);
      if (!selfPatient) {
        if (currentUser) {
          selfPatient = await createDefaultSelfPatientForUser(currentUser);
        }
      }

      if (!selfPatient) {
        return;
      }

      const verifiedPhoneEnc = currentUser?.phone_verified_at ? currentUser.phone : null;
      if (idCardEnc && verifiedPhoneEnc) {
        const matchedPatient = await autoBindExactIdentityPatientWithConn(conn, req.user.id, {
          phoneEnc: verifiedPhoneEnc,
          idCardEnc
        });
        if (matchedPatient) selfPatient = await getSelfPatientForUserWithConn(conn, req.user.id);
      }

      const scopedPatientRows = await (async () => {
        if (selfPatient.id_card) {
          const [rows] = await conn.execute(
            `SELECT * FROM patients
             WHERE id_card = ? AND user_id = ?
             ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id ASC`,
            [selfPatient.id_card, req.user.id, selfPatient.id]
          );
          return rows;
        }
        if (selfPatient.phone) {
          const [rows] = await conn.execute(
            `SELECT * FROM patients
             WHERE phone = ?
               AND user_id = ?
               AND (id_card IS NULL OR id_card = '')
             ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END, id ASC`,
            [selfPatient.phone, req.user.id, selfPatient.id]
          );
          return rows;
        }
        return [selfPatient];
      })();

      const scopedPatients = Array.isArray(scopedPatientRows) && scopedPatientRows.length
        ? scopedPatientRows
        : [selfPatient];
      const scopedPatientIds = Array.from(new Set(scopedPatients.map((item) => Number(item.id)).filter(Boolean)));

      if (idCardEnc) {
        const placeholders = scopedPatientIds.map(() => '?').join(',');
        const [occupiedRows] = await conn.execute(
          `SELECT p.id
           FROM patients p
           LEFT JOIN users u ON u.self_patient_id = p.id
           WHERE p.id_card = ?
             AND p.id NOT IN (${placeholders})
             AND (
               u.id IS NOT NULL
               OR (p.user_id IS NOT NULL AND p.relation = 'self')
             )
           ORDER BY p.id ASC
           LIMIT 1`,
          [idCardEnc, ...scopedPatientIds]
        );
        if (occupiedRows && occupiedRows.length) {
          const error = new Error('该身份证号已绑定到其他登录用户，本页面不能直接修改，请通过关联管理处理');
          error.statusCode = 400;
          throw error;
        }
      }

      const placeholders = scopedPatientIds.map(() => '?').join(',');
      await conn.execute(
        `UPDATE patients
             SET gender = COALESCE(?, gender),
                 age = COALESCE(?, age),
                 birthday = COALESCE(?, birthday),
                 phone = COALESCE(?, phone),
                 id_card = COALESCE(?, id_card),
                 avatar_url = COALESCE(?, avatar_url)
         WHERE id IN (${placeholders})`,
        [genderClean, ageClean, birthdayClean, verifiedPhoneEnc, idCardEnc, avatarClean, ...scopedPatientIds]
      );
    });

    const user = await get(`SELECT * FROM users WHERE id = ?`, [req.user.id]);
    const patient = await getSelfPatientForUser(req.user.id);
    res.json({
      code: 0,
      message: 'success',
      data: {
        id: patient ? patient.id.toString() : user.id.toString(),
        nickname: user.nickname,
        avatar: publicAvatar(user.avatar_url || patient?.avatar_url || ''),
        gender: patient ? patient.gender : null,
        age: patient && patient.age !== null && patient.age !== undefined ? patient.age : calculateAgeFromBirthday(user.birthday),
        phone: decryptPII(user.phone),
        idCard: patient ? (decryptPII(patient.id_card) || '') : '',
        cardNo: patient ? getPatientRecordNo(patient) : '',
        birthday: user.birthday ? formatDate(user.birthday) : null,
        memberLevel: (await getCurrentUserMembership(user.id))?.level || 'normal'
      }
    });
  } catch (error) {
    console.error('Update profile error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '更新资料失败' });
  }
});

// 3.1 Account Security (GET)
app.get('/api/v1/user/account-security', authenticateWxToken, async (req, res) => {
  try {
    const user = await get(`SELECT * FROM users WHERE id = ?`, [req.user.id]);
    const membership = await syncUserMembership(req.user.id);
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户未找到' });
    }
    const patient = await getSelfPatientForUser(req.user.id);

    // Masking helper for phone
    const phoneFull = decryptPII(user.phone) || (patient ? decryptPII(patient.phone) : '');
    let phoneMasked = '未绑定';
    if (phoneFull && phoneFull.length >= 7) {
      phoneMasked = `${phoneFull.slice(0, 3)}****${phoneFull.slice(-4)}`;
    }

    // Masking helper for real name
    const realName = patient ? patient.name : '';
    const idCard = patient ? decryptPII(patient.id_card) : '';
    let realNameMasked = '未认证';
    const realNameVerified = false;
    if (idCard && realName && realName !== '微信用户' && !realName.startsWith('微信用户_')) {
      if (realName.length === 2) {
        realNameMasked = `${realName[0]}*`;
      } else if (realName.length > 2) {
        realNameMasked = `${realName[0]}*${realName.slice(-1)}`;
      } else {
        realNameMasked = realName;
      }
    }

    res.json({
      code: 0,
      message: 'success',
      data: {
        phone: phoneMasked,
        hasPassword: Boolean(user.password_hash),
        lastLogin: user.updated_at || user.created_at || new Date().toISOString(),
        loginDevice: '微信小程序 (WeChat Miniprogram)',
        realNameVerified: realNameVerified,
        realName: realNameMasked
      }
    });
  } catch (error) {
    console.error('Get account security error:', error);
    res.status(500).json({ code: 500, message: '获取账号安全信息失败' });
  }
});

app.put('/api/v1/user/password', authenticateWxToken, async (req, res) => {
  try {
    const oldPassword = String(req.body.oldPassword || '').trim();
    const newPassword = String(req.body.newPassword || '').trim();
    const confirmPassword = String(req.body.confirmPassword || '').trim();

    if (!newPassword || !confirmPassword) {
      return res.status(400).json({ code: 400, message: '请填写完整的新密码信息' });
    }
    if (newPassword !== confirmPassword) {
      return res.status(400).json({ code: 400, message: '两次输入的新密码不一致' });
    }
    if (newPassword.length < 6 || newPassword.length > 20) {
      return res.status(400).json({ code: 400, message: '密码长度需为6到20位' });
    }
    if (!/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z\d~!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]{6,20}$/.test(newPassword)) {
      return res.status(400).json({ code: 400, message: '密码需包含字母和数字' });
    }

    const user = await get(`SELECT id, password_hash FROM users WHERE id = ?`, [req.user.id]);
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户未找到' });
    }

    if (user.password_hash) {
      if (!oldPassword) {
        return res.status(400).json({ code: 400, message: '请输入当前密码' });
      }
      if (!verifyPassword(oldPassword, user.password_hash)) {
        return res.status(400).json({ code: 400, message: '当前密码不正确' });
      }
    }

    const nextHash = hashPassword(newPassword);
    await run(`UPDATE users SET password_hash = ? WHERE id = ?`, [nextHash, req.user.id]);

    res.json({
      code: 0,
      message: '密码设置成功',
      data: {
        hasPassword: true
      }
    });
  } catch (error) {
    console.error('Set user password error:', error);
    res.status(500).json({ code: 500, message: '设置密码失败' });
  }
});

// Verification codes store
global.smsCodes = global.smsCodes || {};

// Send phone change verification code
app.post('/api/v1/user/send-code', authenticateWxToken, async (req, res) => {
  const { phone } = req.body;
  if (!phone || !/^1\d{10}$/.test(phone)) {
    return res.status(400).json({ code: 400, message: '请输入有效的11位手机号码' });
  }
  res.status(503).json({ code: 503, message: '短信服务尚未接入，请使用微信手机号授权' });
});

// Change bound phone number
app.post('/api/v1/user/change-phone', authenticateWxToken, async (req, res) => {
  try {
    const { phone, code, phoneCode } = req.body;
    let nextPhone = '';
    if (phoneCode) {
      nextPhone = await getWechatMiniPhoneNumber(phoneCode);
    } else {
      nextPhone = String(phone || '').trim();
      if (!/^1\d{10}$/.test(nextPhone)) {
        return res.status(400).json({ code: 400, message: '手机号格式错误' });
      }
      const stored = global.smsCodes[nextPhone];
      if (!stored || stored.code !== code || Date.now() > stored.expires) {
        return res.status(400).json({ code: 400, message: '验证码错误或已过期' });
      }
    }

    const encryptedPhone = encryptPII(nextPhone);
    const existing = await get(`SELECT id FROM users WHERE (phone = ? OR phone = ?) AND id != ?`, [encryptedPhone, nextPhone, req.user.id]);
    if (existing) {
      return res.status(400).json({ code: 400, message: '该手机号已被其他账号绑定' });
    }
    await run(`UPDATE users SET phone = ?, phone_verified_at = CURRENT_TIMESTAMP WHERE id = ?`, [encryptedPhone, req.user.id]);
    const matchedPatient = await getIdentityMatchedPatient({ userId: req.user.id, phoneEnc: encryptedPhone });
    if (matchedPatient) {
      await bindUserToSelfPatient(req.user.id, matchedPatient.id, { phoneEnc: encryptedPhone });
    } else {
      const selfPatient = await getSelfPatientForUser(req.user.id);
      if (selfPatient) {
        await bindUserToSelfPatient(req.user.id, selfPatient.id, { phoneEnc: encryptedPhone });
      }
    }
    if (!phoneCode) {
      delete global.smsCodes[nextPhone];
    }
    res.json({ code: 0, message: '更换绑定手机成功' });
  } catch (error) {
    console.error('Change phone error:', error);
    res.status(500).json({ code: 500, message: '更换手机号失败，请稍后重试' });
  }
});

// Real-name verification
app.post('/api/v1/user/verify-realname', authenticateWxToken, async (req, res) => {
  res.status(503).json({ code: 503, message: '实名认证服务尚未接入，请联系门店核验；填写姓名和证件号不等于通过认证' });
});

// 3.2 WeChat Client Get Notifications (GET)
installNotificationRoutes(app, authenticateWxToken);

// --- Sleep & Snore Assessments ---

// Static folder serving for uploaded snore audio files and medical attachments with hotlink and auth protection
app.use('/uploads', authorizeUpload, express.static('./uploads', { dotfiles: 'deny', index: false }));

// GET /api/v1/assessments
app.get('/api/v1/assessments', authenticateWxToken, async (req, res) => {
  try {
    const { patientId } = req.query;
    let essList, snoreList;

    if (patientId) {
      const scope = await resolvePatientScope(req, 'query');
      if (!scope.patientIds.length) {
        return res.json({ code: 0, message: 'success', data: [] });
      }
      const placeholders = buildSqlPlaceholders(scope.patientIds);
      essList = await query(
        `SELECT * FROM ess_assessments WHERE patient_id IN (${placeholders}) ORDER BY created_at DESC`,
        scope.patientIds
      );
      snoreList = await query(
        `SELECT * FROM snore_assessments WHERE patient_id IN (${placeholders}) ORDER BY created_at DESC`,
        scope.patientIds
      );
    } else {
      const accessiblePatientIds = await getAccessiblePatientIdsForUser(req.user.id);
      if (!accessiblePatientIds.length) {
        return res.json({ code: 0, message: 'success', data: [] });
      }
      const placeholders = buildSqlPlaceholders(accessiblePatientIds);
      essList = await query(
        `SELECT * FROM ess_assessments WHERE patient_id IN (${placeholders}) ORDER BY created_at DESC`,
        accessiblePatientIds
      );
      snoreList = await query(
        `SELECT * FROM snore_assessments WHERE patient_id IN (${placeholders}) ORDER BY created_at DESC`,
        accessiblePatientIds
      );
    }

    const formattedEss = essList.map(item => {
      const score = item.total_score;
      let advice = '暂无建议';
      if (score <= 5) advice = '您的白天嗜睡水平正常，请继续保持良好的睡眠习惯。';
      else if (score <= 10) advice = '您有轻度白天嗜睡，建议合理安排作息，避免熬夜。';
      else if (score <= 15) advice = '您有中度白天嗜睡，建议改善睡眠环境，必要时进行睡眠呼吸监测。';
      else advice = '您有重度白天嗜睡，可能存在严重的睡眠呼吸暂停。建议立即预约医生进行线下排查。';

      return {
        id: 'asmt-' + item.id,
        userId: item.user_id.toString(),
        patientId: item.patient_id ? item.patient_id.toString() : 'pat-self',
        type: 'ess',
        essAnswers: typeof item.answers === 'string' ? JSON.parse(item.answers) : (item.answers || []),
        essScore: score,
        essLevel: item.risk_level,
        recommendation: advice,
        createdAt: formatDateTimeInShanghai(item.created_at)
      };
    });

    const formattedSnore = snoreList.map(item => {
      let advice = '暂无建议';
      if (item.risk_level === 'normal' || item.risk_level === 'low') advice = '您的鼾声分析在正常范围内，睡眠呼吸暂停风险较低。';
      else if (item.risk_level === 'mild') advice = '您的鼾声分析显示有轻度风险，可能存在间歇性打鼾，建议侧卧睡眠并注意观察。';
      else if (item.risk_level === 'moderate') advice = '本次录音分析提示中度风险，疑似呼吸暂停事件次数以报告指标为准。结果仅供筛查参考。';
      else advice = '本次录音分析提示较高风险，疑似呼吸暂停事件次数以报告指标为准。结果仅供筛查参考。';
      if (item.analysis_version === 2) advice = '本报告仅反映声音特征，不是疾病风险评估。录音电平未经环境声压校准，长静音间隔不能用于判断呼吸暂停。';

      return {
        id: 'snore-' + item.id,
        userId: item.user_id.toString(),
        patientId: item.patient_id ? item.patient_id.toString() : 'pat-self',
        type: 'ai_snore',
        snoreRecordUrl: item.file_url,
        snoreAnalysis: {
          duration: item.duration,
          analysisVersion: item.analysis_version || 1,
          avgDecibel: item.avg_decibel,
          peakDecibel: item.peak_decibel,
          snoreRate: item.snore_rate,
          apneaEvents: item.apnea_events,
          riskLevel: item.risk_level
,
          riskScore: item.risk_score == null ? null : item.risk_score
        },
        recommendation: advice,
        createdAt: formatDateTimeInShanghai(item.created_at)
      };
    });

    const combined = [...formattedEss, ...formattedSnore].sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );

    res.json({
      code: 0,
      message: 'success',
      data: combined
    });
  } catch (error) {
    console.error('getAssessments error:', error);
    res.status(500).json({ code: 500, message: '获取评估记录失败' });
  }
});

// GET /api/v1/assessments/ess-questions
app.get('/api/v1/assessments/ess-questions', authenticateWxToken, (req, res) => {
  const questions = [
    { id: 1, situation: "坐着看书或读报时", emoji: "📖", hint: "请回想您近期的日常状态" },
    { id: 2, situation: "看电视时", emoji: "📺", hint: "放松状态下是否容易睡着" },
    { id: 3, situation: "在公共场所坐着不动（如在剧院或开会）", emoji: "🏛️", hint: "在安静的公共场合" },
    { id: 4, situation: "作为乘客乘坐汽车1小时以上", emoji: "🚗", hint: "作为乘客而非驾驶员" },
    { id: 5, situation: "下午躺下休息时", emoji: "🛋️", hint: "环境允许时是否能保持清醒" },
    { id: 6, situation: "坐着与人交谈时", emoji: "💬", hint: "与他人面对面聊天" },
    { id: 7, situation: "午餐后安静坐着（未饮酒）", emoji: "🍽️", hint: "饭后不喝酒的情况下" },
    { id: 8, situation: "在车中，因交通堵塞停车几分钟", emoji: "🚦", hint: "作为驾驶员短暂停车时" }
  ];
  res.json({
    code: 0,
    message: 'success',
    data: questions
  });
});

// POST /api/v1/assessments/ess
app.post('/api/v1/assessments/ess', authenticateWxToken, async (req, res) => {
  const { answers, patientId } = req.body;
  if (!Array.isArray(answers) || answers.length !== 8 ||
      !answers.every(value => Number.isInteger(value) && value >= 0 && value <= 3)) {
    return res.status(400).json({ code: 400, message: '请提交完整的8题答案，每题必须为0至3的整数' });
  }

  let verifiedPatient;
  try {
    verifiedPatient = await resolveUserPatient(req, 'body');
    if (!verifiedPatient) return res.status(400).json({ code: 400, message: '请先建立就诊人档案' });
  } catch (error) {
    const status = error.statusCode || 500;
    return res.status(status).json({ code: status, message: status === 404 ? error.message : '无法核验就诊人' });
  }

  try {
    const totalScore = answers.reduce((acc, val) => acc + val, 0);
    let riskLevel = 'normal';
    if (totalScore <= 5) riskLevel = 'normal';
    else if (totalScore <= 10) riskLevel = 'mild';
    else if (totalScore <= 15) riskLevel = 'moderate';
    else riskLevel = 'severe';

    const dbPatientId = verifiedPatient.id;

    const normalizedAnswers = JSON.stringify(answers);
    const recentDuplicate = await get(
      `SELECT id, user_id, patient_id, total_score, risk_level, answers, created_at
       FROM ess_assessments
       WHERE user_id = ?
         AND ((patient_id IS NULL AND ? IS NULL) OR patient_id = ?)
         AND answers = ?
         AND created_at >= DATE_SUB(NOW(), INTERVAL 15 SECOND)
       ORDER BY id DESC
       LIMIT 1`,
      [req.user.id, dbPatientId, dbPatientId, normalizedAnswers]
    );

    if (recentDuplicate) {
      let advice = '';
      if (recentDuplicate.total_score <= 5) advice = '您的白天嗜睡水平正常，请继续保持良好的睡眠习惯。';
      else if (recentDuplicate.total_score <= 10) advice = '您有轻度白天嗜睡，建议合理安排作息，避免熬夜。';
      else if (recentDuplicate.total_score <= 15) advice = '您有中度白天嗜睡，建议改善睡眠环境，必要时进行睡眠呼吸监测。';
      else advice = '您有重度白天嗜睡，可能存在严重的睡眠呼吸暂停。建议立即预约医生进行线下排查。';

      return res.json({
        code: 0,
        message: 'success',
        data: {
          id: 'asmt-' + recentDuplicate.id,
          userId: recentDuplicate.user_id.toString(),
          patientId: patientId || 'pat-self',
          type: 'ess',
          essAnswers: typeof recentDuplicate.answers === 'string' ? JSON.parse(recentDuplicate.answers) : (recentDuplicate.answers || []),
          essScore: recentDuplicate.total_score,
          essLevel: recentDuplicate.risk_level,
          recommendation: advice,
          createdAt: formatDateTimeInShanghai(recentDuplicate.created_at)
        }
      });
    }

    const result = await run(
      `INSERT INTO ess_assessments (user_id, patient_id, total_score, risk_level, answers) VALUES (?, ?, ?, ?, ?)`,
      [req.user.id, dbPatientId, totalScore, riskLevel, normalizedAnswers]
    );

    let advice = '';
    if (totalScore <= 5) advice = '您的白天嗜睡水平正常，请继续保持良好的睡眠习惯。';
    else if (totalScore <= 10) advice = '您有轻度白天嗜睡，建议合理安排作息，避免熬夜。';
    else if (totalScore <= 15) advice = '您有中度白天嗜睡，建议改善睡眠环境，必要时进行睡眠呼吸监测。';
    else advice = '您有重度白天嗜睡，可能存在严重的睡眠呼吸暂停。建议立即预约医生进行线下排查。';

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: 'asmt-' + result.id,
        userId: req.user.id.toString(),
        patientId: patientId || 'pat-self',
        type: 'ess',
        essAnswers: answers,
        essScore: totalScore,
        essLevel: riskLevel,
        recommendation: advice,
        createdAt: formatDateTimeInShanghai(new Date())
      }
    });
  } catch (error) {
    console.error('submitESS error:', error);
    res.status(500).json({ code: 500, message: '提交ESS评估失败' });
  }
});

// POST /api/v1/assessments/snore
app.post('/api/v1/assessments/snore', authenticateWxToken, async (req, res) => {
  const { duration, fileData, fileName, client_side_analysis, analysis_result, patientId } = req.body;
  const durationSeconds = Number(duration);
  if (!Number.isInteger(durationSeconds) || durationSeconds < 5 || durationSeconds > 600) {
    return res.status(400).json({ code: 400, message: '录音时长必须在5至600秒之间' });
  }

  let dbPatientId = null;
  try {
    const patient = await resolveUserPatient(req, 'body');
    if (!patient) return res.status(400).json({ code: 400, message: '请先建立就诊人档案' });
    dbPatientId = patient.id;
  } catch (e) {
    const status = e.statusCode || 500;
    return res.status(status).json({ code: status, message: status === 404 ? e.message : '无法核验就诊人' });
  }

  if (client_side_analysis) {
    try {
      const { avgDecibel, peakDecibel, snoreRate, apneaEvents, riskLevel, riskScore } = analysis_result || {};
      const analysisVersion = analysis_result?.analysisVersion ?? 1;
      if (![1, 2].includes(analysisVersion) || (analysisVersion === 2 && (!Number.isInteger(riskScore) || riskScore !== snoreRate))) {
        return res.status(400).json({ code: 400, message: '录音分析版本或特征分数无效' });
      }
      const scoreRanges = { normal: [0, 29], low: [0, 29], mild: [30, 49], moderate: [50, 69], severe: [70, 100], high: [70, 100] };
      const scoreRange = scoreRanges[riskLevel];
      if (riskScore != null && (!Number.isInteger(riskScore) || !scoreRange || riskScore < scoreRange[0] || riskScore > scoreRange[1])) {
        return res.status(400).json({ code: 400, message: '风险分数无效或与评级不一致' });
      }
      if (
        ![avgDecibel, peakDecibel, snoreRate, apneaEvents].every(Number.isFinite) ||
        avgDecibel < (analysisVersion === 2 ? -75 : 0) || peakDecibel < avgDecibel || peakDecibel > (analysisVersion === 2 ? 0 : 160) ||
        snoreRate < 0 || snoreRate > 100 ||
        !Number.isInteger(apneaEvents) || apneaEvents < 0 || apneaEvents > Math.floor(durationSeconds / 10) ||
        !['normal', 'low', 'mild', 'moderate', 'severe', 'high'].includes(riskLevel)
      ) {
        return res.status(400).json({ code: 400, message: '离线分析结果无效' });
      }
      const localId = req.body.localId;
      if (localId !== undefined && (typeof localId !== 'string' || !localId.trim() || localId.length > 128)) {
        return res.status(400).json({ code: 400, message: '录音记录标识无效' });
      }
      // Legacy queues already carry a stable timestamp. New recordings send
      // the same localId on their initial upload and every subsequent retry.
      const identity = localId ? 'id:' + localId :
        (Number.isSafeInteger(req.body.timestamp) && req.body.timestamp > 0 ? 'time:' + req.body.timestamp + ':patient:' + dbPatientId : null);
      const clientKey = identity ? crypto.createHash('sha256').update(identity).digest('hex') : null;
      const payloadHash = crypto.createHash('sha256').update(JSON.stringify([
        dbPatientId, durationSeconds, avgDecibel, peakDecibel, snoreRate, apneaEvents, riskLevel,
        ...(analysisVersion === 2 ? [analysisVersion] : [])
      ])).digest('hex');
      const findExisting = () => get(
        'SELECT id, client_payload_hash, risk_score FROM snore_assessments WHERE user_id = ? AND client_record_key = ?',
        [req.user.id, clientKey]
      );
      let existing = clientKey ? await findExisting() : null;
      let result;
      if (!existing) {
        try {
          result = await runAndNotify(`INSERT INTO snore_assessments (user_id, patient_id, file_url, duration, avg_decibel, peak_decibel, snore_rate, apnea_events, risk_level, client_record_key, client_payload_hash, risk_score, analysis_version)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, [
          req.user.id,
          dbPatientId,
          '',
          durationSeconds,
          Number(avgDecibel),
          Number(peakDecibel),
          Number(snoreRate),
          Number(apneaEvents),
          String(riskLevel),
          clientKey,
          payloadHash,
          riskScore == null ? null : riskScore,
          analysisVersion
        ], 'snore',null,'ready');
        } catch (error) {
          if (!clientKey || error.code !== 'ER_DUP_ENTRY') throw error;
          existing = await findExisting();
          if (!existing) throw error;
        }
      }
      if (existing) {
        if (existing.client_payload_hash !== payloadHash ||
            (riskScore != null && existing.risk_score != null && riskScore !== existing.risk_score)) {
          return res.status(409).json({ code: 409, message: '录音记录标识已用于不同内容' });
        }
        result = { id: existing.id };
      }

      let advice = '';
      if (riskLevel === 'normal' || riskLevel === 'low') advice = '本次录音筛查风险较低。结果仅供健康筛查参考，不能替代医生诊断。';
      else if (riskLevel === 'mild') advice = '本次录音筛查提示轻度风险，建议侧卧睡眠并持续观察；如伴随白天嗜睡，建议预约医生评估。';
      else if (riskLevel === 'moderate') advice = '本次录音筛查提示中度风险，建议预约线下门诊，由医生结合病史 and 必要检查进一步判断。';
      else advice = '本次录音筛查提示较高风险，建议尽快预约医生进行睡眠呼吸暂停相关检查。结果不能替代正式医学诊断。';
      if (analysisVersion === 2) advice = '本报告仅反映声音特征，不是疾病风险评估。录音电平未经环境声压校准，长静音间隔不能用于判断呼吸暂停。';

      return res.json({
        code: 0,
        message: 'success',
        data: {
          id: 'snore-' + result.id,
          userId: req.user.id.toString(),
          patientId: dbPatientId ? dbPatientId.toString() : 'pat-self',
          type: 'ai_snore',
          snoreRecordUrl: '',
          snoreAnalysis: {
            duration: durationSeconds,
            analysisVersion,
            avgDecibel: Number(avgDecibel),
            peakDecibel: Number(peakDecibel),
            snoreRate: Number(snoreRate),
            apneaEvents: Number(apneaEvents),
            riskLevel: String(riskLevel),
            riskScore: existing ? (existing.risk_score == null ? null : existing.risk_score) : (riskScore == null ? null : riskScore),
            advice
          },
          riskLevel: String(riskLevel),
          createdAt: new Date().toISOString()
        }
      });
    } catch (err) {
      console.error('Client-side snore save error:', err);
      return res.status(500).json({ code: 500, message: '保存离线分析结果失败' });
    }
  }

  if (!fileData) {
    return res.status(400).json({ code: 400, message: '请上传有效的鼾声录音文件' });
  }

  try {
    const buffer = Buffer.from(fileData, 'base64');
    if (buffer.length < 1024) {
      return res.status(400).json({ code: 400, message: '录音文件过小，请重新录制' });
    }
    if (buffer.length > 15 * 1024 * 1024) {
      return res.status(400).json({ code: 400, message: '录音文件过大，请缩短录制时长后重试' });
    }

    if (!fs.existsSync('./uploads/snore')) {
      fs.mkdirSync('./uploads/snore', { recursive: true });
    }
    const baseName = path.basename(fileName || 'snore.m4a');
    const cleanFileName = baseName.replace(/[^a-zA-Z0-9_.-]/g, '');
    const safeFileName = `${Date.now()}_${cleanFileName || 'snore.m4a'}`;
    fs.writeFileSync(`./uploads/snore/${safeFileName}`, buffer);
    const fileUrl = `/uploads/snore/${safeFileName}`;

    const sampleSize = Math.min(buffer.length, 240000);
    const step = Math.max(1, Math.floor(buffer.length / sampleSize));
    let energyTotal = 0;
    let peakEnergy = 0;
    let activeCount = 0;
    for (let i = 0; i < buffer.length; i += step) {
      const energy = Math.abs(buffer[i] - 128);
      energyTotal += energy;
      if (energy > peakEnergy) peakEnergy = energy;
      if (energy > 28) activeCount++;
    }
    const sampledCount = Math.ceil(buffer.length / step);
    const avgEnergy = energyTotal / sampledCount;
    const snoreRate = Math.min(95, Math.max(0, Math.round((activeCount / sampledCount) * 100)));
    const avgDecibel = Math.min(85, Math.max(30, Math.round(35 + avgEnergy * 0.45)));
    const peakDecibel = Math.min(100, Math.max(avgDecibel, Math.round(45 + peakEnergy * 0.42)));
    const lowEnergyRatio = Math.max(0, 1 - snoreRate / 100);
    const apneaEvents = Math.max(0, Math.round((durationSeconds / 3600) * (lowEnergyRatio * 18 + Math.max(0, peakDecibel - 70) / 3)));
    const qualityScore = Math.min(100, Math.max(35, Math.round(100 - Math.abs(avgDecibel - 58) * 1.2 - (durationSeconds < 30 ? 20 : 0))));

    let riskLevel = 'low';
    if (apneaEvents < 5) riskLevel = 'normal';
    else if (apneaEvents < 15) riskLevel = 'mild';
    else if (apneaEvents < 30) riskLevel = 'moderate';
    else riskLevel = 'severe';

    const result = await runAndNotify(`INSERT INTO snore_assessments (user_id, patient_id, file_url, duration, avg_decibel, peak_decibel, snore_rate, apnea_events, risk_level)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [req.user.id, dbPatientId, fileUrl, durationSeconds, avgDecibel, peakDecibel, snoreRate, apneaEvents, riskLevel], 'snore',null,'ready');

    let advice = '';
    if (riskLevel === 'normal' || riskLevel === 'low') advice = '本次录音筛查风险较低。结果仅供健康筛查参考，不能替代医生诊断。';
    else if (riskLevel === 'mild') advice = '本次录音筛查提示轻度风险，建议侧卧睡眠并持续观察；如伴随白天嗜睡，建议预约医生评估。';
    else if (riskLevel === 'moderate') advice = '本次录音筛查提示中度风险，建议预约线下门诊，由医生结合病史和必要检查进一步判断。';
    else advice = '本次录音筛查提示较高风险，建议尽快预约医生进行睡眠呼吸暂停相关检查。结果不能替代正式医学诊断。';

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: 'snore-' + result.id,
        userId: req.user.id.toString(),
        patientId: dbPatientId ? dbPatientId.toString() : 'pat-self',
        type: 'ai_snore',
        snoreRecordUrl: fileUrl,
        snoreAnalysis: {
          duration: durationSeconds,
          avgDecibel,
          peakDecibel,
          snoreRate,
          apneaEvents,
          qualityScore,
          riskLevel
        },
        recommendation: advice,
        createdAt: formatDateTimeInShanghai(new Date())
      }
    });
  } catch (error) {
    console.error('submitSnore error:', error);
    res.status(500).json({ code: 500, message: '提交鼾声录音失败' });
  }
});

// GET /api/v1/assessments/snore-analysis/:id
app.get('/api/v1/assessments/snore-analysis/:id', authenticateWxToken, async (req, res) => {
  const paramId = req.params.id;
  try {
    const accessiblePatientIds = await getAccessiblePatientIdsForUser(req.user.id);
    if (!accessiblePatientIds.length) {
      return res.status(404).json({ code: 404, message: '评估记录不存在' });
    }
    const placeholders = buildSqlPlaceholders(accessiblePatientIds);
    if (paramId.startsWith('snore-')) {
      const realId = parseInt(paramId.replace('snore-', ''), 10);
      const item = await get(
        `SELECT * FROM snore_assessments WHERE id = ? AND patient_id IN (${placeholders})`,
        [realId, ...accessiblePatientIds]
      );
      if (!item) {
        return res.status(404).json({ code: 404, message: '评估记录不存在' });
      }

      let advice = '';
      if (item.risk_level === 'normal' || item.risk_level === 'low') advice = '您的鼾声分析在正常范围内，睡眠呼吸暂停风险较低。';
      else if (item.risk_level === 'mild') advice = '您的鼾声分析显示有轻度风险，可能存在间歇性打鼾，建议侧卧睡眠并注意观察。';
      else if (item.risk_level === 'moderate') advice = '本次录音分析提示中度风险，疑似呼吸暂停事件次数以报告指标为准。结果仅供筛查参考。';
      else advice = '本次录音分析提示较高风险，疑似呼吸暂停事件次数以报告指标为准。结果仅供筛查参考。';
      if (item.analysis_version === 2) advice = '本报告仅反映声音特征，不是疾病风险评估。录音电平未经环境声压校准，长静音间隔不能用于判断呼吸暂停。';

      return res.json({
        code: 0,
        message: 'success',
        data: {
          id: 'snore-' + item.id,
          userId: item.user_id.toString(),
          patientId: String(item.patient_id),
          type: 'ai_snore',
          snoreRecordUrl: item.file_url,
          snoreAnalysis: {
            duration: item.duration,
            analysisVersion: item.analysis_version || 1,
            avgDecibel: item.avg_decibel,
            peakDecibel: item.peak_decibel,
            snoreRate: item.snore_rate,
            apneaEvents: item.apnea_events,
            riskLevel: item.risk_level
,
            riskScore: item.risk_score == null ? null : item.risk_score
          },
          recommendation: advice,
          createdAt: formatDateTimeInShanghai(item.created_at)
        }
      });
    } else if (paramId.startsWith('asmt-')) {
      const realId = parseInt(paramId.replace('asmt-', ''), 10);
      const item = await get(
        `SELECT * FROM ess_assessments WHERE id = ? AND patient_id IN (${placeholders})`,
        [realId, ...accessiblePatientIds]
      );
      if (!item) {
        return res.status(404).json({ code: 404, message: '评估记录不存在' });
      }

      let advice = '';
      const score = item.total_score;
      if (score <= 5) advice = '您的白天嗜睡水平正常，请继续保持良好的睡眠习惯。';
      else if (score <= 10) advice = '您有轻度白天嗜睡，建议合理安排作息，避免熬夜。';
      else if (score <= 15) advice = '您有中度白天嗜睡，建议改善睡眠环境，必要时进行睡眠呼吸监测。';
      else advice = '您有重度白天嗜睡，可能存在严重的睡眠呼吸暂停。建议立即预约医生进行线下排查。';

      return res.json({
        code: 0,
        message: 'success',
        data: {
          id: 'asmt-' + item.id,
          userId: item.user_id.toString(),
          patientId: String(item.patient_id),
          type: 'ess',
          essAnswers: typeof item.answers === 'string' ? JSON.parse(item.answers) : (item.answers || []),
          essScore: score,
          essLevel: item.risk_level,
          recommendation: advice,
          createdAt: formatDateTimeInShanghai(item.created_at)
        }
      });
    }

    res.status(400).json({ code: 400, message: '无效的评估ID' });
  } catch (error) {
    console.error('getSnoreAnalysis error:', error);
    res.status(500).json({ code: 500, message: '获取评估详情失败' });
  }
});

// --- Community Forum Endpoints ---

function getOptionalWxUser(req) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];
  if (!token) {
    return null;
  }
  try {
    const user = jwt.verify(token, JWT_SECRET);
    return user && user.openid ? user : null;
  } catch (error) {
    return null;
  }
}

// Categories are shared with the admin content category manager.
app.get('/api/v1/community/categories', async (req, res) => {
  try {
    const categories = await query('SELECT id, name, sort_order FROM article_categories ORDER BY sort_order ASC, id ASC');
    res.json({ code: 0, data: categories.map(item => ({ id: item.id, name: item.name, sortOrder: Number(item.sort_order || 0) })) });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取社区分类失败' });
  }
});

// GET /api/v1/community/posts
app.get('/api/v1/community/my-activity', authenticateWxToken, async (req, res) => {
  const type = String(req.query.type || 'posts');
  const page = Number(req.query.page || 1);
  if (!['posts', 'comments', 'favorites'].includes(type) || !Number.isSafeInteger(page) || page < 1 || page > 10000) {
    return res.status(400).json({ code: 400, message: '请求参数无效' });
  }
  const limit = 20;
  const queries = {
    posts: `SELECT p.id AS record_id, p.id AS post_id, p.title, p.summary, p.content, p.status AS post_status,
              p.delete_reason AS post_delete_reason, p.deleted_by AS post_deleted_by,
              COALESCE(p.publish_at,p.created_at) AS activity_at
      FROM community_posts p WHERE p.user_id=? AND p.status IN ('approved', 'deleted')
      ORDER BY p.created_at DESC, p.id DESC LIMIT ? OFFSET ?`,
    comments: `SELECT c.id AS record_id, p.id AS post_id, p.title, p.status AS post_status,
              c.id AS comment_id, c.content AS comment_content, c.status AS comment_status,
              c.delete_reason AS comment_delete_reason, c.deleted_by AS comment_deleted_by,
              c.created_at AS activity_at
      FROM post_comments c JOIN community_posts p ON p.id=c.post_id
      WHERE c.user_id=? AND c.status IN ('approved', 'deleted') AND p.status IN ('approved', 'deleted')
      ORDER BY c.created_at DESC, c.id DESC LIMIT ? OFFSET ?`,
    favorites: `SELECT f.id AS record_id, p.id AS post_id, p.title, p.summary, p.content, 'approved' AS post_status, f.created_at AS activity_at
      FROM community_post_favorites f JOIN community_posts p ON p.id=f.post_id
      WHERE f.user_id=? AND p.status='approved'
      ORDER BY f.created_at DESC, f.id DESC LIMIT ? OFFSET ?`,
  };
  try {
    const rows = await query(queries[type], [req.user.id, limit + 1, (page - 1) * limit]);
    res.json({ code: 0, data: { list: rows.slice(0, limit).map(row => {
      const postDeleted = row.post_status === 'deleted';
      const commentDeleted = row.comment_status === 'deleted';
      const title = type === 'comments' && postDeleted
        ? '原帖已删除'
        : (row.title || '');
      const summary = type === 'comments'
        ? ''
        : postDeleted
          ? (row.post_deleted_by === 'admin'
            ? ('该帖子已被平台移除' + (row.post_delete_reason ? '：' + row.post_delete_reason : ''))
            : '该帖子已由你删除')
          : String(row.summary || row.content || '').replace(/<[^>]*>/g, '').slice(0, 140);
      const commentContent = commentDeleted
        ? (row.comment_deleted_by === 'admin'
          ? ('该评论已被平台移除' + (row.comment_delete_reason ? '：' + row.comment_delete_reason : ''))
          : '该评论已由你删除')
        : (row.comment_content || '');
      return {
        recordId: String(row.record_id),
        postId: String(row.post_id),
        title,
        summary,
        commentId: row.comment_id ? String(row.comment_id) : '',
        commentContent,
        postDeleted,
        commentDeleted,
        createdAt: row.activity_at,
      };
    }), hasMore: rows.length > limit } });
  } catch (error) {
    console.error('Get community activity error:', error);
    res.status(500).json({ code: 500, message: '加载社区记录失败' });
  }
});

app.get('/api/v1/community/posts', async (req, res) => {
  try {
    const currentUser = getOptionalWxUser(req);
    const { page, pageSize, tab, lite } = req.query;
    const isLite = lite === '1' || lite === 'true';
    const hasPagination = page !== undefined || pageSize !== undefined;
    const activeTab = String(tab || '').trim().toLowerCase();

    let whereSql = `WHERE p.status = 'approved'`;
    if (activeTab === 'expert') {
      whereSql += ` AND EXISTS(SELECT 1 FROM doctors d WHERE d.id = p.related_doctor_id)`;
    }

    const orderSql = activeTab === 'latest' || activeTab === 'expert'
      ? `ORDER BY p.is_top DESC, COALESCE(p.publish_at, p.created_at) DESC`
      : `ORDER BY p.is_top DESC, (p.likes_count + COALESCE(comment_stats.approved_comments_count, 0) * 4 + p.favorites_count * 5 + p.shares_count * 6) DESC, COALESCE(p.publish_at, p.created_at) DESC`;

    const selectColumns = isLite
      ? `p.id, p.user_id, p.user_role, p.related_doctor_id, p.title, p.summary,
         LEFT(COALESCE(p.content, ''), 600) AS content, p.cover_url, p.tags,
         p.likes_count, p.views_count, p.favorites_count, p.shares_count,
         p.is_top, p.publish_at, p.created_at`
      : `p.*`;

    let total = 0;
    let resolvedPage = 1;
    let resolvedPageSize = 0;
    let limitSql = '';
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '12'), 10) || 12));
      const countRow = await get(`SELECT COUNT(*) AS total FROM community_posts p ${whereSql}`);
      total = Number(countRow?.total || 0);
      const offset = (resolvedPage - 1) * resolvedPageSize;
      limitSql = `LIMIT ${resolvedPageSize} OFFSET ${offset}`;
    }

    const list = await query(
      `SELECT ${selectColumns}, u.community_nickname as author_name,
              COALESCE(comment_stats.approved_comments_count, 0) AS approved_comments_count,
              COALESCE(p.publish_at, p.created_at) AS published_at,
              EXISTS(
                SELECT 1 FROM doctors d
                WHERE d.id = p.related_doctor_id
              ) AS has_valid_related_doctor
       FROM community_posts p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN (
         SELECT post_id, COUNT(*) AS approved_comments_count
         FROM post_comments
         WHERE status = 'approved'
         GROUP BY post_id
       ) comment_stats ON comment_stats.post_id = p.id
       ${whereSql}
       ${orderSql}
       ${limitSql}`
    );

    let likedPostIds = new Set();
    if (currentUser?.id && list.length) {
      const placeholders = buildSqlPlaceholders(list);
      const likedRows = await query(
        `SELECT post_id FROM community_post_likes WHERE user_id = ? AND post_id IN (${placeholders})`,
        [currentUser.id, ...list.map(item => item.id)]
      );
      likedPostIds = new Set(likedRows.map(row => Number(row.post_id)));
    }

    const formatted = list.map(p => ({
      id: p.id,
      ...communityPublisher(p),
      hasRelatedDoctor: Boolean(p.has_valid_related_doctor),
      relatedDoctorId: p.related_doctor_id ? String(p.related_doctor_id) : '',
      title: p.title,
      summary: p.summary || '',
      content: p.content,
      coverUrl: p.cover_url || '',
      tags: (() => {
        const val = p.tags;
        if (!val) return [];
        if (typeof val !== 'string') return Array.isArray(val) ? val : [];
        const trimmed = val.trim();
        if (trimmed.startsWith('[')) {
          try { return JSON.parse(trimmed); } catch (e) {}
        }
        return trimmed.split(',').map(t => t.trim()).filter(Boolean);
      })(),
      likes: p.likes_count,
      comments: Number(p.approved_comments_count || 0),
      views: Number(p.views_count || 0),
      favorites: Number(p.favorites_count || 0),
      shares: Number(p.shares_count || 0),
      isTop: p.is_top === 1,
      createdAt: p.published_at,
      isLiked: likedPostIds.has(Number(p.id))
    }));

    if (hasPagination) {
      return res.json({
        code: 0,
        message: 'success',
        data: {
          list: formatted,
          total,
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + formatted.length < total
        }
      });
    }

    res.json({
      code: 0,
      message: 'success',
      data: formatted
    });
  } catch (error) {
    console.error('getCommunityPosts error:', error);
    res.status(500).json({ code: 500, message: '获取帖子列表失败' });
  }
});

// GET /api/v1/community/posts/:id
app.get('/api/v1/community/posts/:id', async (req, res) => {
  const postId = req.params.id;
  try {
    const currentUser = getOptionalWxUser(req);
    const post = await get(
      `SELECT p.*, u.community_nickname as author_name,
              COALESCE(comment_stats.approved_comments_count, 0) AS approved_comments_count,
              COALESCE(p.publish_at, p.created_at) AS published_at
       FROM community_posts p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN (
         SELECT post_id, COUNT(*) AS approved_comments_count
         FROM post_comments
         WHERE status = 'approved'
         GROUP BY post_id
       ) comment_stats ON comment_stats.post_id = p.id
       WHERE p.id = ? AND p.status = 'approved'`,
      [postId]
    );

    if (!post) {
      const deletedPost = await get(`SELECT id FROM community_posts WHERE id = ? AND status = 'deleted'`, [postId]);
      return res.status(404).json({ code: 404, message: deletedPost ? '该帖子已删除' : '帖子不存在或未通过审核' });
    }

    let viewsCount = Number(post.views_count || 0);
    if (currentUser?.id) {
      const viewInsert = await run(
        `INSERT IGNORE INTO community_post_views (post_id, user_id, view_date) VALUES (?, ?, CURDATE())`,
        [postId, currentUser.id]
      );
      if (viewInsert.changes > 0) {
        await run(`UPDATE community_posts SET views_count = views_count + 1 WHERE id = ?`, [postId]);
        viewsCount += 1;
      }
    } else {
      await run(`UPDATE community_posts SET views_count = views_count + 1 WHERE id = ?`, [postId]);
      viewsCount += 1;
    }

    const comments = await query(
      `SELECT c.*, u.community_nickname as author_name,
              parent.user_id AS parent_user_id,
              CASE WHEN parent.id IS NOT NULL THEN COALESCE(parent_author.community_nickname, '社区用户') END AS parent_author_name
       FROM post_comments c
       LEFT JOIN users u ON c.user_id = u.id
       LEFT JOIN post_comments parent ON parent.id = c.parent_id AND parent.status = 'approved'
       LEFT JOIN users parent_author ON parent_author.id = parent.user_id
       WHERE c.post_id = ? AND c.status IN ('approved', 'deleted')
       ORDER BY c.created_at ASC`,
      [postId]
    );

    const commentById = new Map(comments.map(item => [Number(item.id), item]));
    const keepDeletedIds = new Set();
    for (const item of comments) {
      if (item.status !== 'approved') continue;
      let parentId = item.parent_id ? Number(item.parent_id) : 0;
      const seen = new Set([Number(item.id)]);
      while (parentId && !seen.has(parentId)) {
        seen.add(parentId);
        const parentRow = commentById.get(parentId);
        if (!parentRow) break;
        if (parentRow.status === 'deleted') {
          keepDeletedIds.add(parentId);
        }
        parentId = parentRow.parent_id ? Number(parentRow.parent_id) : 0;
      }
    }
    const visibleComments = comments.filter(c => c.status === 'approved' || keepDeletedIds.has(Number(c.id)));

    let likedCommentIds = new Set();
    let isPostLiked = false;
    let isPostFavorited = false;
    if (currentUser?.id) {
      const postLike = await get(
        `SELECT id FROM community_post_likes WHERE post_id = ? AND user_id = ? LIMIT 1`,
        [postId, currentUser.id]
      );
      isPostLiked = !!postLike;
      const postFavorite = await get(
        `SELECT id FROM community_post_favorites WHERE post_id = ? AND user_id = ? LIMIT 1`,
        [postId, currentUser.id]
      );
      isPostFavorited = !!postFavorite;
      const activeComments = visibleComments.filter(c => c.status === 'approved');
      if (activeComments.length) {
        const placeholders = buildSqlPlaceholders(activeComments);
        const likedRows = await query(
          `SELECT comment_id FROM post_comment_likes WHERE user_id = ? AND comment_id IN (${placeholders})`,
          [currentUser.id, ...activeComments.map(item => item.id)]
        );
        likedCommentIds = new Set(likedRows.map(row => Number(row.comment_id)));
      }
    }

    const formattedComments = visibleComments.map(c => {
      const isDeleted = c.status === 'deleted';
      const parentRow = c.parent_id ? commentById.get(Number(c.parent_id)) : null;
      const parentAuthor = parentRow && parentRow.status === 'deleted'
        ? '已删除评论'
        : (c.parent_author_name || '');
      if (isDeleted) {
        return {
          id: c.id,
          author: '',
          avatar: '',
          content: c.deleted_by === 'admin' ? '该评论已因不符合规范被移除' : '该评论已删除',
          likes: 0,
          createdAt: c.created_at,
          parentId: c.parent_id || null,
          parentAuthor,
          isLiked: false,
          isAuthor: false,
          isDeleted: true
        };
      }
      return {
        id: c.id,
        author: c.author_name || '社区用户',
        avatar: '',
        content: c.content,
        likes: c.likes_count,
        createdAt: c.created_at,
        parentId: c.parent_id || null,
        parentAuthor,
        isLiked: likedCommentIds.has(Number(c.id)),
        isAuthor: Boolean(currentUser?.id && Number(c.user_id) === Number(currentUser.id)),
        isDeleted: false
      };
    });

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: post.id,
        ...communityPublisher(post),
        isAuthor: Boolean(currentUser?.id && Number(post.user_id) === Number(currentUser.id) && post.user_role !== 'admin'),
        title: post.title,
        content: post.content,
        coverUrl: post.cover_url || '',
        tags: (() => {
          const val = post.tags;
          if (!val) return [];
          if (typeof val !== 'string') return Array.isArray(val) ? val : [];
          const trimmed = val.trim();
          if (trimmed.startsWith('[')) {
            try { return JSON.parse(trimmed); } catch (e) {}
          }
          return trimmed.split(',').map(t => t.trim()).filter(Boolean);
        })(),
        likes: post.likes_count,
        commentsCount: Number(post.approved_comments_count || 0),
        viewsCount,
        favoritesCount: Number(post.favorites_count || 0),
        sharesCount: Number(post.shares_count || 0),
        isTop: post.is_top === 1,
        createdAt: post.published_at,
        isLiked: isPostLiked,
        isFavorited: isPostFavorited,
        comments: formattedComments
      }
    });
  } catch (error) {
    console.error('getCommunityPostDetail error:', error);
    res.status(500).json({ code: 500, message: '获取帖子详情失败' });
  }
});

function validateCommunityReportReason(req, res) {
  const rawReason = req.body?.reason;
  if (typeof rawReason !== 'string' || !rawReason.trim() || rawReason.length > 100) {
    res.status(400).json({ code: 400, message: '请选择举报原因' });
    return null;
  }
  const reason = escapeHtml(rawReason.trim());
  if (reason.length > 100) {
    res.status(400).json({ code: 400, message: '举报原因过长' });
    return null;
  }
  return reason;
}

// POST /api/v1/community/posts/:id/report
app.post('/api/v1/community/posts/:id/report', authenticateWxToken, async (req, res) => {
  const postId = req.params.id;
  const rawReason = req.body?.reason;
  const commentId = req.body?.commentId ?? null;
  if (commentId !== null && !/^[1-9]\d{0,19}$/.test(String(commentId))) {
    return res.status(400).json({ code: 400, message: '评论编号无效' });
  }
  if (typeof rawReason !== 'string' || !rawReason.trim() || rawReason.length > 100) {
    return res.status(400).json({ code: 400, message: '请选择举报原因' });
  }
  const reason = escapeHtml(rawReason.trim());
  if (reason.length > 100) return res.status(400).json({ code: 400, message: '举报原因过长' });

  try {
    const outcome = await transaction(async conn => {
      const [[post]] = await conn.execute("SELECT id FROM community_posts WHERE id = ? AND status = 'approved' FOR UPDATE", [postId]);
      if (!post) return 'missing';
      if (commentId !== null) {
        const [[comment]] = await conn.execute("SELECT id FROM post_comments WHERE id=? AND post_id=? AND status='approved'", [commentId, postId]);
        if (!comment) return 'comment_missing';
      }
      const [[existing]] = await conn.execute(
        "SELECT id FROM community_reports WHERE post_id = ? AND user_id = ? AND comment_id <=> ? AND status = 'pending' FOR UPDATE",
        [postId, req.user.id, commentId]
      );
      if (existing) return 'existing';
      const [reportResult] = await conn.execute("INSERT INTO community_reports (post_id, user_id, comment_id, reason, status) VALUES (?, ?, ?, ?, 'pending')", [postId, req.user.id, commentId, reason]);
      await notifyBusiness(conn, 'report', reportResult.insertId, 'submitted');
      return 'created';
    });
    if (outcome === 'missing') return res.status(404).json({ code: 404, message: '帖子不存在' });
    if (outcome === 'comment_missing') return res.status(404).json({ code: 404, message: '评论不存在' });
    res.json({ code: 0, message: outcome === 'existing' ? '您已提交过举报，平台会尽快处理' : '举报已提交' });
  } catch (error) {
    console.error('reportCommunityPost error:', error);
    res.status(500).json({ code: 500, message: '提交举报失败' });
  }
});

// POST /api/v1/community/comments/:id/report
app.post('/api/v1/community/comments/:id/report', authenticateWxToken, async (req, res) => {
  const commentId = req.params.id;
  const reason = validateCommunityReportReason(req, res);
  if (!reason) return;

  try {
    const outcome = await transaction(async conn => {
      const [[comment]] = await conn.execute("SELECT id, post_id FROM post_comments WHERE id = ? AND status = 'approved' FOR UPDATE", [commentId]);
      if (!comment) return 'missing';
      const [[existing]] = await conn.execute(
        "SELECT id FROM community_reports WHERE comment_id = ? AND user_id = ? AND status = 'pending' FOR UPDATE",
        [commentId, req.user.id]
      );
      if (existing) return 'existing';
      const [reportResult] = await conn.execute(
        "INSERT INTO community_reports (post_id, comment_id, user_id, reason, status) VALUES (?, ?, ?, ?, 'pending')",
        [comment.post_id, comment.id, req.user.id, reason]
      );
      await notifyBusiness(conn, 'report', reportResult.insertId, 'submitted');
      return 'created';
    });
    if (outcome === 'missing') return res.status(404).json({ code: 404, message: '评论不存在' });
    res.json({ code: 0, message: outcome === 'existing' ? '您已提交过举报，平台会尽快处理' : '举报已提交' });
  } catch (error) {
    console.error('reportCommunityComment error:', error);
    res.status(500).json({ code: 500, message: '提交举报失败' });
  }
});

// DELETE /api/v1/community/posts/:id
app.delete('/api/v1/community/posts/:id', authenticateWxToken, async (req, res) => {
  try {
    const outcome = await transaction(async conn => {
      const [[post]] = await conn.execute('SELECT id, user_id, user_role, status FROM community_posts WHERE id = ? FOR UPDATE', [req.params.id]);
      if (!post || post.status === 'deleted') return 'missing';
      if (post.user_role === 'admin' || Number(post.user_id) !== Number(req.user.id)) return 'forbidden';
      await conn.execute(
        "UPDATE community_posts SET status = 'deleted', is_top = 0, delete_reason = '作者已删除', deleted_by = 'author', deleted_at = NOW() WHERE id = ?",
        [post.id]
      );
      return 'deleted';
    });
    if (outcome === 'missing') return res.status(404).json({ code: 404, message: '帖子不存在' });
    if (outcome === 'forbidden') return res.status(403).json({ code: 403, message: '无权删除此帖子' });
    res.json({ code: 0, message: '已删除' });
  } catch (error) {
    console.error('deleteCommunityPost error:', error);
    res.status(500).json({ code: 500, message: '删除帖子失败' });
  }
});

// DELETE /api/v1/community/comments/:id
app.delete('/api/v1/community/comments/:id', authenticateWxToken, async (req, res) => {
  try {
    const outcome = await transaction(async conn => {
      const [[comment]] = await conn.execute('SELECT id, post_id, user_id, status FROM post_comments WHERE id = ? FOR UPDATE', [req.params.id]);
      if (!comment || comment.status === 'deleted') return 'missing';
      if (Number(comment.user_id) !== Number(req.user.id)) return 'forbidden';
      await conn.execute(
        "UPDATE post_comments SET status = 'deleted', delete_reason = '作者已删除', deleted_by = 'author', deleted_at = NOW() WHERE id = ?",
        [comment.id]
      );
      if (comment.status === 'approved') {
        await conn.execute('UPDATE community_posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = ?', [comment.post_id]);
      }
      return 'deleted';
    });
    if (outcome === 'missing') return res.status(404).json({ code: 404, message: '评论不存在' });
    if (outcome === 'forbidden') return res.status(403).json({ code: 403, message: '无权删除此评论' });
    res.json({ code: 0, message: '已删除' });
  } catch (error) {
    console.error('deleteCommunityComment error:', error);
    res.status(500).json({ code: 500, message: '删除评论失败' });
  }
});

// POST /api/v1/community/posts
function buildCommunityPostSummary(content) {
  const normalizedContent = String(content || '').replace(/\r\n/g, '\n').trim();
  if (!normalizedContent) return '';

  const paragraphList = normalizedContent
    .split(/\n+/)
    .map(item => item.replace(/\s+/g, ' ').trim())
    .filter(Boolean);
  const firstParagraph = paragraphList[0] || '';
  if (firstParagraph.length <= 144) return firstParagraph;
  return firstParagraph.slice(0, 144) + '...';
}

app.post('/api/v1/community/posts', authenticateWxToken, async (req, res) => {
  const { title, content, tags } = req.body;
  if (typeof title !== 'string' || typeof content !== 'string' || !title.trim() || !content.trim() || title.length > 40 || content.length > 1000) {
    return res.status(400).json({ code: 400, message: '标题和内容不能为空，标题最多40字，内容最多1000字' });
  }

  if (tags !== undefined && (!Array.isArray(tags) || tags.length > 4 || tags.some(tag => typeof tag !== 'string' || !tag.trim() || tag.length > 30))) {
    return res.status(400).json({ code: 400, message: '分类或标签无效' });
  }

  const titleClean = escapeHtml(title.trim());
  const contentClean = escapeHtml(content.trim());
  const tagsClean = Array.isArray(tags) ? tags.map(t => typeof t === 'string' ? escapeHtml(t) : t) : [];
  const summaryClean = buildCommunityPostSummary(contentClean);

  try {
    const user = await get(`SELECT * FROM users WHERE id = ?`, [req.user.id]);
    if (!user) return res.status(401).json({ code: 401, message: '未授权或登录过期' });
    let role = 'patient';
    if (user.role === 'doctor' || user.role === 'admin') {
      role = 'doctor';
    }

    if (role === 'patient' && tags?.some(tag => tag.trim() === '专家')) {
      return res.status(400).json({ code: 400, message: '普通用户不能使用专家分类' });
    }

    if (await rejectUncheckedCommunityPost(res, req.user.openid || user.openid, title, content, tags)) return;

    const status = 'approved';

    const result = await run(
      `INSERT INTO community_posts (user_id, user_role, title, summary, content, tags, likes_count, comments_count, is_top, status)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, ?)`,
      [req.user.id, role, titleClean, summaryClean, contentClean, JSON.stringify(tagsClean), status]
    );

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: result.id,
        author: user.community_nickname || '社区用户',
        avatar: '',
        role,
        roleLabel: role === 'doctor' ? '专家医生' : '鼾友',
        title: titleClean,
        summary: summaryClean,
        content: contentClean,
        tags: tagsClean,
        likes: 0,
        comments: 0,
        views: 0,
        favorites: 0,
        shares: 0,
        isTop: false,
        createdAt: new Date().toISOString()
      }
    });
  } catch (error) {
    console.error('createPost error:', error);
    res.status(500).json({ code: 500, message: '发布帖子失败' });
  }
});

// Non-public own posts may be corrected and resubmitted; publication still requires moderation.
const EDITABLE_COMMUNITY_STATUSES = new Set(['draft','pending','rejected']);
const decodeCommunityText = value => String(value || '').replace(/&lt;/g,'<').replace(/&gt;/g,'>').replace(/&quot;/g,'"').replace(/&#0?39;|&apos;/g,"'").replace(/&amp;/g,'&');
app.get('/api/v1/community/posts/:id/edit', authenticateWxToken, async (req,res) => {
  const post = await get('SELECT id,user_id,user_role,title,content,tags,status,reject_reason FROM community_posts WHERE id=? AND user_id=?',[req.params.id,req.user.id]);
  if (!post || post.user_role === 'admin') return res.status(404).json({code:404,message:'帖子不存在或不可编辑'});
  if (!EDITABLE_COMMUNITY_STATUSES.has(post.status)) return res.status(409).json({code:409,message:'已公开的帖子不能在此修改'});
  let tags=[];try { tags=typeof post.tags==='string'?JSON.parse(post.tags):post.tags; } catch {}
  res.json({code:0,data:{id:String(post.id),title:decodeCommunityText(post.title),content:decodeCommunityText(post.content),tags:Array.isArray(tags)?tags.map(decodeCommunityText):[],status:post.status,rejectReason:post.reject_reason || ''}});
});
app.put('/api/v1/community/posts/:id/edit', authenticateWxToken, async (req,res) => {
  const {title,content,tags}=req.body || {};
  if (Object.keys(req.body || {}).some(key=>!['title','content','tags'].includes(key))) return res.status(400).json({code:400,message:'包含不允许修改的字段'});
  if (typeof title!=='string' || typeof content!=='string' || !title.trim() || !content.trim() || title.length>40 || content.length>1000) return res.status(400).json({code:400,message:'标题和内容不能为空，标题最多40字，内容最多1000字'});
  if (tags!==undefined && (!Array.isArray(tags)||tags.length>4||tags.some(tag=>typeof tag!=='string'||!tag.trim()||tag.length>30))) return res.status(400).json({code:400,message:'分类或标签无效'});
  try {
    const post = await get('SELECT user_role, status FROM community_posts WHERE id=? AND user_id=?', [req.params.id, req.user.id]);
    if (!post || post.user_role === 'admin') throw businessError('帖子不存在或不可编辑', 404);
    if (!EDITABLE_COMMUNITY_STATUSES.has(post.status)) throw businessError('已公开的帖子不能在此修改', 409);
    if (post.user_role === 'patient' && tags?.some(tag => tag.trim() === '专家')) throw businessError('普通用户不能使用专家分类', 400);
    const user = await get('SELECT openid FROM users WHERE id=?', [req.user.id]);
    if (await rejectUncheckedCommunityPost(res, req.user.openid || user?.openid, title, content, tags)) return;

    await transaction(async conn=>{
      const [[post]]=await conn.execute('SELECT * FROM community_posts WHERE id=? AND user_id=? FOR UPDATE',[req.params.id,req.user.id]);
      if (!post || post.user_role==='admin') throw businessError('帖子不存在或不可编辑',404);
      if (!EDITABLE_COMMUNITY_STATUSES.has(post.status)) throw businessError('已公开的帖子不能在此修改',409);
      if (post.user_role==='patient' && tags?.some(tag=>tag.trim()==='专家')) throw businessError('普通用户不能使用专家分类',400);
      const body=escapeHtml(content.trim());
      await conn.execute("UPDATE community_posts SET title=?,content=?,summary=?,tags=?,status='pending',reject_reason=NULL WHERE id=?",[escapeHtml(title.trim()),body,buildCommunityPostSummary(body),JSON.stringify((tags||[]).map(tag=>escapeHtml(tag.trim()))),post.id]);
    });
    res.json({code:0,message:'已重新提交审核',data:{id:String(req.params.id),status:'pending'}});
  } catch(error) { const status=error.statusCode || 500;res.status(status).json({code:status,message:status<500?error.message:'提交审核失败，请重试'}); }
});

// POST /api/v1/community/posts/:id/like
app.post('/api/v1/community/posts/:id/like', authenticateWxToken, async (req, res) => {
  const postId = req.params.id;
  const { isLiked } = req.body;
  if (typeof isLiked !== 'boolean') return res.status(400).json({ code: 400, message: '点赞状态无效' });
  try {
    const post = await get(`SELECT id, user_id, title FROM community_posts WHERE id = ? AND status = 'approved'`, [postId]);
    if (!post) {
      return res.status(404).json({ code: 404, message: '帖子不存在' });
    }
    await transaction(async conn => {
      const txRun=async(sql,params)=>{ const [result]=await conn.execute(sql,params); return {id:result.insertId,changes:result.affectedRows}; };
    if (isLiked) {
      const result = await txRun(
        `INSERT IGNORE INTO community_post_likes (post_id, user_id) VALUES (?, ?)`,
        [postId, req.user.id]
      );
      if (result.changes > 0) {
        await txRun(
          `UPDATE community_posts SET likes_count = likes_count + 1 WHERE id = ?`,
          [postId]
        );
        if (post.user_id && Number(post.user_id) !== Number(req.user.id)) {
          await recordCommunityLike(conn, {userId:post.user_id,actorId:req.user.id,postId,title:post.title});
        }
      }
    } else {
      const result = await txRun(
        `DELETE FROM community_post_likes WHERE post_id = ? AND user_id = ?`,
        [postId, req.user.id]
      );
      if (result.changes > 0) {
        await txRun(
          `UPDATE community_posts SET likes_count = GREATEST(0, likes_count - 1) WHERE id = ?`,
          [postId]
        );
      }
    }
    });
    res.json({ code: 0, message: 'success' });
  } catch (error) {
    console.error('likePost error:', error);
    res.status(500).json({ code: 500, message: '点赞失败' });
  }
});

// POST /api/v1/community/posts/:id/favorite
app.post('/api/v1/community/posts/:id/favorite', authenticateWxToken, async (req, res) => {
  const postId = req.params.id;
  const { isFavorited } = req.body;
  if (typeof isFavorited !== 'boolean') return res.status(400).json({ code: 400, message: '收藏状态无效' });
  try {
    const post = await get(`SELECT id FROM community_posts WHERE id = ? AND status = 'approved'`, [postId]);
    if (!post) {
      return res.status(404).json({ code: 404, message: '帖子不存在' });
    }
    if (isFavorited) {
      const result = await run(
        `INSERT IGNORE INTO community_post_favorites (post_id, user_id) VALUES (?, ?)`,
        [postId, req.user.id]
      );
      if (result.changes > 0) {
        await run(`UPDATE community_posts SET favorites_count = favorites_count + 1 WHERE id = ?`, [postId]);
      }
    } else {
      const result = await run(
        `DELETE FROM community_post_favorites WHERE post_id = ? AND user_id = ?`,
        [postId, req.user.id]
      );
      if (result.changes > 0) {
        await run(`UPDATE community_posts SET favorites_count = GREATEST(0, favorites_count - 1) WHERE id = ?`, [postId]);
      }
    }
    res.json({ code: 0, message: 'success' });
  } catch (error) {
    console.error('favoritePost error:', error);
    res.status(500).json({ code: 500, message: '收藏失败' });
  }
});

// POST /api/v1/community/posts/:id/share
app.post('/api/v1/community/posts/:id/share', authenticateWxToken, async (req, res) => {
  const postId = req.params.id;
  try {
    const post = await get(`SELECT id FROM community_posts WHERE id = ? AND status = 'approved'`, [postId]);
    if (!post) {
      return res.status(404).json({ code: 404, message: '帖子不存在' });
    }
    await run(`UPDATE community_posts SET shares_count = shares_count + 1 WHERE id = ?`, [postId]);
    res.json({ code: 0, message: 'success' });
  } catch (error) {
    console.error('sharePost error:', error);
    res.status(500).json({ code: 500, message: '记录分享失败' });
  }
});

// POST /api/v1/community/comments/:id/like
app.post('/api/v1/community/comments/:id/like', authenticateWxToken, async (req, res) => {
  const commentId = req.params.id;
  const { isLiked } = req.body;
  if (typeof isLiked !== 'boolean') return res.status(400).json({ code: 400, message: '点赞状态无效' });
  try {
    const comment = await get(
      `SELECT c.id, c.user_id, c.post_id, p.title
       FROM post_comments c
       LEFT JOIN community_posts p ON p.id = c.post_id
       WHERE c.id = ? AND c.status = 'approved' AND p.status = 'approved'`,
      [commentId]
    );
    if (!comment) {
      return res.status(404).json({ code: 404, message: '评论不存在' });
    }
    await transaction(async conn => {
      const txRun=async(sql,params)=>{ const [result]=await conn.execute(sql,params); return {id:result.insertId,changes:result.affectedRows}; };
    if (isLiked) {
      const result = await txRun(
        `INSERT IGNORE INTO post_comment_likes (comment_id, user_id) VALUES (?, ?)`,
        [commentId, req.user.id]
      );
      if (result.changes > 0) {
        await txRun(
          `UPDATE post_comments SET likes_count = likes_count + 1 WHERE id = ?`,
          [commentId]
        );
        if (comment.user_id && Number(comment.user_id) !== Number(req.user.id)) {
          await recordCommunityLike(conn, {userId:comment.user_id,actorId:req.user.id,postId:comment.post_id,commentId,title:comment.title || '社区帖子'});
        }
      }
    } else {
      const result = await txRun(
        `DELETE FROM post_comment_likes WHERE comment_id = ? AND user_id = ?`,
        [commentId, req.user.id]
      );
      if (result.changes > 0) {
        await txRun(
          `UPDATE post_comments SET likes_count = GREATEST(0, likes_count - 1) WHERE id = ?`,
          [commentId]
        );
      }
    }
    });
    res.json({ code: 0, message: 'success' });
  } catch (error) {
    console.error('likeComment error:', error);
    res.status(500).json({ code: 500, message: '评论点赞失败' });
  }
});

async function rejectUncheckedCommunityPost(res, openid, title, content, tags = []) {
  const text = [content, ...tags].map(value => value.trim()).join('\n');
  const decision = await checkWechatText({ openid, scene: 3, title: title.trim(), content: text });
  return rejectUncheckedContent(res, decision === 'pass' && (checkSensitiveWords(title) || checkSensitiveWords(text)) ? 'blocked' : decision);
}

// POST /api/v1/community/posts/:id/comment
app.post('/api/v1/community/posts/:id/comment', authenticateWxToken, async (req, res) => {
  const postId = req.params.id;
  const { content, parentId } = req.body;
  if (typeof content !== 'string' || !content.trim() || content.length > 500) {
    return res.status(400).json({ code: 400, message: '评论内容不能为空，最多500字' });
  }

  const contentClean = escapeHtml(content.trim());

  try {
    const post = await get(
      `SELECT id, user_id, title FROM community_posts WHERE id = ? AND status = 'approved'`,
      [postId]
    );
    if (!post) {
      return res.status(404).json({ code: 404, message: '帖子不存在' });
    }
    let parentComment = null;
    if (parentId) {
      parentComment = await get(
        `SELECT c.id, c.user_id, c.post_id, COALESCE(u.community_nickname, '社区用户') AS author_name
         FROM post_comments c
         LEFT JOIN users u ON u.id = c.user_id
         WHERE c.id = ? AND c.status = 'approved'`,
        [parentId]
      );
      if (!parentComment || Number(parentComment.post_id) !== Number(postId)) {
        return res.status(400).json({ code: 400, message: '回复的评论不存在' });
      }
    }
    const user = await get(`SELECT * FROM users WHERE id = ?`, [req.user.id]);
    const decision = await checkWechatText({ openid: req.user.openid || user?.openid, scene: 2, content: content.trim() });
    if (rejectUncheckedContent(res, decision === 'pass' && checkSensitiveWords(content) ? 'blocked' : decision)) return;

    const result = await transaction(async conn => {
    const [inserted] = await conn.execute(
      `INSERT INTO post_comments (post_id, user_id, parent_id, content, likes_count, status)
       VALUES (?, ?, ?, ?, 0, 'approved')`,
      [postId, req.user.id, parentComment ? parentComment.id : null, contentClean]
    );

    await conn.execute(
      `UPDATE community_posts SET comments_count = comments_count + 1 WHERE id = ?`,
      [postId]
    );

    const actorName = user.community_nickname || '社区用户';
    if (parentComment && parentComment.user_id && Number(parentComment.user_id) !== Number(req.user.id)) {
      await writeNotification(conn, {userId:parentComment.user_id, title:'社区新回复', content:`${actorName} 回复了你在《${post.title}》中的评论`, type:"community", businessType:"post", businessId:postId, onceKey:String(inserted.insertId), metadata:{commentId:String(inserted.insertId)}});
    }
    if (post.user_id && Number(post.user_id) !== Number(req.user.id) && (!parentComment || Number(parentComment.user_id) !== Number(post.user_id))) {
      await writeNotification(conn, {userId:post.user_id, title:'社区新评论', content:`${actorName} 评论了你的帖子《${post.title}》`, type:"community", businessType:"post", businessId:postId, onceKey:String(inserted.insertId), metadata:{commentId:String(inserted.insertId)}});
    }

      return {id:inserted.insertId};
    });

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: result.id,
        author: user.community_nickname || '社区用户',
        avatar: '',
        content: contentClean,
        likes: 0,
        createdAt: new Date().toISOString(),
        parentId: parentComment ? parentComment.id : null,
        parentAuthor: parentComment ? (parentComment.author_name || '') : '',
        isLiked: false,
        isAuthor: true
      }
    });
  } catch (error) {
    console.error('commentPost error:', error);
    res.status(500).json({ code: 500, message: '评论失败' });
  }
});


app.get('/api/v1/user/member-info', authenticateWxToken, async (req, res) => {
  try {
    const user = await syncUserMemberLevel(req.user.id);
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    let points = Number(user.points);
    const enableWelcomeGiftPoints = false;

    // Check if the user is real-name verified (has self patient id_card)
    const selfPatient = await getSelfPatientForUser(req.user.id);
    const hasRealname = selfPatient && selfPatient.id_card ? true : false;

    if (enableWelcomeGiftPoints && points === 0 && hasRealname) {
      const claimed = await get(`SELECT id FROM points_logs WHERE user_id = ? AND type = 'welcome_gift' LIMIT 1`, [req.user.id]);
      if (!claimed) {
        points = 2000;
        await transaction(async (conn) => {
          await conn.execute(`UPDATE users SET points = 2000 WHERE id = ?`, [req.user.id]);
          await conn.execute(
            `INSERT INTO points_logs (user_id, points, type, description)
             VALUES (?, 2000, 'welcome_gift', '实名认证专享体验积分包')`,
            [req.user.id]
          );
        });
      }
    }

    res.json({
      code: 0,
      message: 'success',
      data: {
        memberLevel: user.member_level,
        currentLevel: user.member_level,
        points: points,
        totalSpent: Number(user.total_spent)
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取会员信息失败' });
  }
});

app.get('/api/v1/user/member-levels', authenticateWxToken, async (req, res) => {
  try {
    const user = await syncUserMemberLevel(req.user.id);
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    res.json({
      code: 0,
      message: 'success',
      data: await getMemberLevelRules()
    });
  } catch (error) {
    console.error('Get member levels error:', error);
    res.status(500).json({ code: 500, message: '获取会员等级失败' });
  }
});

// 5. Family Members (GET)
function normalizeFamilyBirthday(birthday) {
  if (typeof birthday !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthday)) return null;
  const date = new Date(birthday + 'T00:00:00Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== birthday
    || birthday > formatDate(getShanghaiNow())) return null;
  return birthday;
}

function formatFamilyMember(patient, relationOverride = '') {
  const decIdCard = decryptPII(patient.id_card) || '';
  const decPhone = decryptPII(patient.phone) || '';
  let maskedIdCard = '';
  if (decIdCard && decIdCard.length === 18) {
    maskedIdCard = `${decIdCard.slice(0, 3)}***********${decIdCard.slice(-4)}`;
  }
  const birthday = formatDate(patient.birthday);
  const effectiveRelation = relationOverride || patient.link_relation || patient.relation || 'other';
  const rawName = String(patient.name || '').trim();
  const accountNickname = String(patient.account_nickname || '').trim();
  return {
    id: patient.id.toString(),
    name: patient.name,
    displayName: rawName || (effectiveRelation === 'self' ? accountNickname : ''),
    relation: effectiveRelation,
    gender: patient.gender,
    age: birthday ? calculateAgeFromBirthday(birthday) : patient.age,
    birthday,
    phone: decPhone,
    hasSnore: patient.has_snore === 1,
    idCard: maskedIdCard,
    cardNo: getPatientRecordNo(patient),
    avatar: publicAvatar(patient.avatar_url),
    avatarUrl: publicAvatar(patient.avatar_url),
    storeId: patient.store_id ? String(patient.store_id) : '',
    storeName: patient.store_name || '',
    region: patient.region || '',
    address: patient.address || ''
  };
}

app.get('/api/v1/user/family-members', authenticateWxToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT p.*, upl.relation AS link_relation, s.name AS store_name, u.nickname AS account_nickname
       FROM user_patient_links upl
       JOIN patients p ON p.id = upl.patient_id
       LEFT JOIN stores s ON s.id = p.store_id
       LEFT JOIN users u ON u.id = upl.user_id
       WHERE upl.user_id = ? AND p.user_id = upl.user_id
       ORDER BY FIELD(upl.relation, 'self', 'spouse', 'child', 'parent', 'sibling', 'other'), p.id ASC`,
      [req.user.id]
    );
    const formatted = list.map(p => formatFamilyMember(p));
    res.json({
      code: 0,
      message: 'success',
      data: formatted
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取家庭成员失败' });
  }
});

// 6. Family Members (POST)
app.post('/api/v1/user/family-members', authenticateWxToken, async (req, res) => {
  const { name, relation, gender, age, phone, idCard, cardNo, avatar, avatarUrl, birthday, storeId, region, address } = req.body;
  if (!name) {
    return res.status(400).json({ code: 400, message: '姓名不能为空' });
  }
  const birthdayVal = normalizeFamilyBirthday(birthday);
  if (birthday && !birthdayVal) {
    return res.status(400).json({ code: 400, message: '出生日期无效' });
  }
  const ageVal = birthdayVal ? calculateAgeFromBirthday(birthdayVal) : (age === undefined || age === null || age === '' ? null : parseInt(age, 10));
  if (ageVal !== null && (!Number.isInteger(ageVal) || ageVal < 1 || ageVal > 120)) {
    return res.status(400).json({ code: 400, message: '年龄必须在1至120之间' });
  }
  if (phone && !/^1[3-9]\d{9}$/.test(String(phone))) {
    return res.status(400).json({ code: 400, message: '手机号格式不正确' });
  }
  if (idCard && !/^\d{17}[\dXx]$/.test(String(idCard))) {
    return res.status(400).json({ code: 400, message: '身份证格式不正确' });
  }

  const nameClean = escapeHtml(name);
  const relationClean = relation ? escapeHtml(relation) : 'other';
  const phoneClean = phone ? escapeHtml(phone) : null;
  const idCardClean = idCard ? escapeHtml(idCard).toUpperCase() : null;
  const cardNoClean = cardNo ? escapeHtml(cardNo) : null;
  const rawAvatar = avatarUrl || avatar;
  const publicAvatarPath = rawAvatar ? publicAvatarUploadPath(rawAvatar) : '';
  const privateFamilyAvatarPath = rawAvatar && !publicAvatarPath ? privateUploadPath(rawAvatar) : '';
  let avatarClean = publicAvatarPath || privateFamilyAvatarPath || null;
  let storeIdVal = storeId === undefined || storeId === null || storeId === '' ? null : Number(storeId);
  let regionClean = region ? escapeHtml(region) : null;
  let addressClean = address ? escapeHtml(address) : null;

  if (rawAvatar && (!avatarClean || (!publicAvatarPath && !/^\/uploads\/medical-attachments\/[a-zA-Z0-9_.-]+\.(jpg|jpeg|png|gif)$/i.test(avatarClean)))) {
    return res.status(400).json({ code: 400, message: '请重新上传有效头像' });
  }
  if ((region != null && typeof region !== 'string') || (address != null && typeof address !== 'string')
    || (regionClean && regionClean.length > 120) || (addressClean && addressClean.length > 255)) {
    return res.status(400).json({ code: 400, message: '地区或详细地址无效或过长' });
  }

  if (storeIdVal !== null && (!['string', 'number'].includes(typeof storeId) || !Number.isSafeInteger(storeIdVal) || storeIdVal <= 0)) {
    return res.status(400).json({ code: 400, message: '所属诊所无效' });
  }

  const phoneEnc = phoneClean ? encryptPII(phoneClean) : null;
  const idCardEnc = idCardClean ? encryptPII(idCardClean) : null;

  try {
    if (privateFamilyAvatarPath && !await canReadPrivateUpload(privateFamilyAvatarPath, req.user)) {
      return res.status(403).json({ code: 403, message: '无权使用该头像' });
    }
    if (storeIdVal) {
      const store = await get(`SELECT id FROM stores WHERE id = ? AND status = 'open' LIMIT 1`, [storeIdVal]);
      if (!store) return res.status(400).json({ code: 400, message: '所属诊所不存在' });
    }
    const genderVal = gender === '男' || gender === 1 || gender === '1' ? 1 : gender === '女' || gender === 2 || gender === '2' ? 2 : 0;
    let patient = null;
    if (idCardEnc) {
      patient = await get(
        `SELECT * FROM patients WHERE id_card = ? AND user_id = ? ORDER BY id ASC LIMIT 1`,
        [idCardEnc, req.user.id]
      );
    } else if (phoneEnc) {
      const phoneMatchedPatient = await get(
        `SELECT * FROM patients WHERE phone = ? AND user_id = ? ORDER BY id ASC LIMIT 1`,
        [phoneEnc, req.user.id]
      );
      if (phoneMatchedPatient && !phoneMatchedPatient.id_card) {
        patient = phoneMatchedPatient;
      }
    }

    if (!patient) {
      const patientNo = cardNoClean || await generateUniquePatientNo(async (candidate) => {
        const row = await get(`SELECT id FROM patients WHERE patient_no = ? LIMIT 1`, [candidate]);
        return Boolean(row);
      });
      if (cardNoClean) {
        const duplicatedPatientNo = await get(`SELECT id FROM patients WHERE patient_no = ? LIMIT 1`, [cardNoClean]);
        if (duplicatedPatientNo) {
          return res.status(400).json({ code: 400, message: '该病历号已存在，请核对后重试' });
        }
      }
      const result = await run(
        `INSERT INTO patients (patient_no, user_id, name, relation, gender, age, phone, id_card, card_no, avatar_url, birthday, store_id, region, address, source, has_snore)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mini_app', 0)`,
        [patientNo, req.user.id, nameClean, relationClean, genderVal, ageVal, phoneEnc, idCardEnc, patientNo, avatarClean, birthdayVal, storeIdVal, regionClean, addressClean]
      );
      patient = await get(`SELECT * FROM patients WHERE id = ?`, [result.id]);
    } else {
      const linked = await get('SELECT id FROM user_patient_links WHERE user_id = ? AND patient_id = ?', [req.user.id, patient.id]);
      if (linked) return res.status(400).json({ code: 400, message: '该就诊人已在当前关联列表中' });
      const nextPhone = patient.phone || phoneEnc || null;
      const nextIdCard = patient.id_card || idCardEnc || null;
      const nextCardNo = patient.card_no || patient.patient_no || null;
      const nextAvatar = patient.avatar_url || avatarClean || null;
      const nextBirthday = patient.birthday || birthdayVal || null;
      const nextStoreId = patient.store_id || storeIdVal || null;
      const nextRegion = patient.region || regionClean || null;
      const nextAddress = patient.address || addressClean || null;
      if (nextPhone !== patient.phone || nextIdCard !== patient.id_card || nextCardNo !== patient.card_no || nextAvatar !== patient.avatar_url || nextBirthday !== patient.birthday || nextStoreId !== patient.store_id || nextRegion !== patient.region || nextAddress !== patient.address) {
        await run(
          `UPDATE patients SET phone = ?, id_card = ?, card_no = ?, avatar_url = ?, birthday = ?, store_id = ?, region = ?, address = ? WHERE id = ?`,
          [nextPhone, nextIdCard, nextCardNo, nextAvatar, nextBirthday, nextStoreId, nextRegion, nextAddress, patient.id]
        );
        patient = await get(`SELECT * FROM patients WHERE id = ?`, [patient.id]);
      }
    }

    const existingLink = await get(
      `SELECT id FROM user_patient_links WHERE user_id = ? AND patient_id = ?`,
      [req.user.id, patient.id]
    );
    if (existingLink) {
      return res.status(400).json({ code: 400, message: '该就诊人已在当前关联列表中' });
    }

    await ensureUserPatientLink(req.user.id, patient.id, relationClean);
    const decPatientIdCard = decryptPII(patient.id_card) || idCardClean || '';
    const decPatientPhone = decryptPII(patient.phone) || phoneClean || '';
    const responsePatient = await get(
      `SELECT p.*, s.name AS store_name FROM patients p LEFT JOIN stores s ON s.id = p.store_id WHERE p.id = ?`,
      [patient.id]
    );
    res.json({
      code: 0,
      message: 'success',
      data: Object.assign(formatFamilyMember(responsePatient || patient, relationClean), {
        phone: decPatientPhone,
        idCard: decPatientIdCard ? `${decPatientIdCard.slice(0, 3)}***********${decPatientIdCard.slice(-4)}` : ''
      })
    });
  } catch (error) {
    console.error('Add family member error:', error);
    res.status(500).json({ code: 500, message: '添加家庭成员失败' });
  }
});

// 6.5 Get Family Member Detail (GET)
app.get('/api/v1/user/family-members/:id', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    const link = await get(
      `SELECT p.*, upl.relation AS link_relation, s.name AS store_name
       FROM user_patient_links upl
       JOIN patients p ON p.id = upl.patient_id
       LEFT JOIN stores s ON s.id = p.store_id
        WHERE upl.user_id = ? AND upl.patient_id = ? AND p.user_id = upl.user_id`,
      [req.user.id, id]
    );
    if (!link) {
      return res.status(404).json({ code: 404, message: '家庭成员不存在' });
    }
    res.json({
      code: 0,
      message: 'success',
      data: Object.assign(formatFamilyMember(link), {
        phone: link.phone ? decryptPII(link.phone) : '',
        idCard: link.id_card ? decryptPII(link.id_card) : ''
      })
    });
  } catch (error) {
    console.error('Get family member error:', error);
    res.status(500).json({ code: 500, message: '获取家庭成员详情失败' });
  }
});

// 6.6 Update Family Member (PUT)
app.put('/api/v1/user/family-members/:id', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const { name, relation, gender, age, phone, idCard, cardNo, avatar, avatarUrl, birthday, storeId, region, address } = req.body;
  if (!name) {
    return res.status(400).json({ code: 400, message: '姓名不能为空' });
  }
  let birthdayVal = normalizeFamilyBirthday(birthday);
  if (birthday && !birthdayVal) {
    return res.status(400).json({ code: 400, message: '出生日期无效' });
  }
  let ageVal = birthdayVal ? calculateAgeFromBirthday(birthdayVal) : (age === undefined || age === null || age === '' ? null : parseInt(age, 10));
  if (ageVal !== null && (!Number.isInteger(ageVal) || ageVal < 1 || ageVal > 120)) {
    return res.status(400).json({ code: 400, message: '年龄必须在1至120之间' });
  }
  if (phone && !/^1[3-9]\d{9}$/.test(String(phone))) {
    return res.status(400).json({ code: 400, message: '手机号格式不正确' });
  }
  if (idCard && !/^\d{17}[\dXx]$/.test(String(idCard))) {
    return res.status(400).json({ code: 400, message: '身份证格式不正确' });
  }

  const nameClean = escapeHtml(name);
  const relationClean = relation ? escapeHtml(relation) : 'other';
  const phoneClean = phone ? escapeHtml(phone) : null;
  const idCardClean = idCard ? escapeHtml(idCard).toUpperCase() : null;
  const cardNoClean = cardNo ? escapeHtml(cardNo) : null;
  const rawAvatar = avatarUrl || avatar;
  const publicAvatarPath = rawAvatar ? publicAvatarUploadPath(rawAvatar) : '';
  const privateFamilyAvatarPath = rawAvatar && !publicAvatarPath ? privateUploadPath(rawAvatar) : '';
  let avatarClean = publicAvatarPath || privateFamilyAvatarPath || null;
  let storeIdVal = storeId === undefined || storeId === null || storeId === '' ? null : Number(storeId);
  let regionClean = region ? escapeHtml(region) : null;
  let addressClean = address ? escapeHtml(address) : null;

  if (rawAvatar && (!avatarClean || (!publicAvatarPath && !/^\/uploads\/medical-attachments\/[a-zA-Z0-9_.-]+\.(jpg|jpeg|png|gif)$/i.test(avatarClean)))) {
    return res.status(400).json({ code: 400, message: '请重新上传有效头像' });
  }
  if ((region != null && typeof region !== 'string') || (address != null && typeof address !== 'string')
    || (regionClean && regionClean.length > 120) || (addressClean && addressClean.length > 255)) {
    return res.status(400).json({ code: 400, message: '地区或详细地址无效或过长' });
  }

  if (storeIdVal !== null && (!['string', 'number'].includes(typeof storeId) || !Number.isSafeInteger(storeIdVal) || storeIdVal <= 0)) {
    return res.status(400).json({ code: 400, message: '所属诊所无效' });
  }

  const phoneEnc = phoneClean ? encryptPII(phoneClean) : null;
  const idCardEnc = idCardClean ? encryptPII(idCardClean) : null;

  try {
    if (privateFamilyAvatarPath && !await canReadPrivateUpload(privateFamilyAvatarPath, req.user)) {
      return res.status(403).json({ code: 403, message: '无权使用该头像' });
    }
    if (storeIdVal) {
      const store = await get(`SELECT id FROM stores WHERE id = ? AND status = 'open' LIMIT 1`, [storeIdVal]);
      if (!store) return res.status(400).json({ code: 400, message: '所属诊所不存在' });
    }
    const genderVal = gender === '男' || gender === 1 || gender === '1' ? 1 : gender === '女' || gender === 2 || gender === '2' ? 2 : 0;
    let responsePatientId = String(id);

    const link = await get(
      `SELECT p.*, upl.relation AS link_relation
       FROM user_patient_links upl
       JOIN patients p ON p.id = upl.patient_id
       WHERE upl.user_id = ? AND upl.patient_id = ? AND p.user_id = upl.user_id`,
      [req.user.id, id]
    );
    if (!link) {
      return res.status(404).json({ code: 404, message: '关联的家庭成员不存在' });
    }
    const isSelfEditing = Number(link.user_id) === Number(req.user.id) && link.relation === 'self';
    const effectiveRelation = isSelfEditing ? 'self' : relationClean;
    // Older clients omit these fields; do not erase their stored profile data.
    if (avatarUrl === undefined && avatar === undefined) avatarClean = link.avatar_url || null;
    if (birthday === undefined) birthdayVal = formatDate(link.birthday) || null;
    if (storeId === undefined) storeIdVal = link.store_id || null;
    if (region === undefined) regionClean = link.region || null;
    if (address === undefined) addressClean = link.address || null;
    if (birthdayVal) ageVal = calculateAgeFromBirthday(birthdayVal);
    else if (age === undefined) ageVal = link.age;
    if (cardNoClean && cardNoClean !== getPatientRecordNo(link)) {
      const duplicatedPatientNo = await get(`SELECT id FROM patients WHERE patient_no = ? AND id != ? LIMIT 1`, [cardNoClean, id]);
      if (duplicatedPatientNo) {
        return res.status(400).json({ code: 400, message: '该病历号已存在，请核对后重试' });
      }
    }

    const identityChanged = (link.phone || null) !== (phoneEnc || null) || (link.id_card || null) !== (idCardEnc || null);

    await transaction(async (conn) => {
      let targetPatientId = Number(id);

      if (identityChanged && !isSelfEditing) {
        const matchedPatient = await getIdentityMatchedPatientWithConn(conn, {
          userId: req.user.id,
          phoneEnc,
          idCardEnc,
          excludePatientId: id
        });

        if (matchedPatient) {
          const [[duplicatedLink]] = await conn.execute(
            `SELECT id FROM user_patient_links WHERE user_id = ? AND patient_id = ? LIMIT 1`,
            [req.user.id, matchedPatient.id]
          );
          if (duplicatedLink) {
            const err = new Error('修改后的身份已在当前关联列表中');
            err.statusCode = 400;
            throw err;
          }

          await reassignPatientDataWithConn(conn, id, matchedPatient.id);
          await conn.execute(`DELETE FROM user_patient_links WHERE user_id = ? AND patient_id = ?`, [req.user.id, id]);
          await conn.execute(
            `INSERT INTO user_patient_links (user_id, patient_id, relation)
             VALUES (?, ?, ?)
             ON DUPLICATE KEY UPDATE relation = VALUES(relation), updated_at = CURRENT_TIMESTAMP`,
            [req.user.id, matchedPatient.id, relationClean]
          );

          const nextMatchedPatientNo = matchedPatient.patient_no || cardNoClean || null;
          await conn.execute(
            `UPDATE patients
             SET patient_no = COALESCE(patient_no, ?),
                 card_no = COALESCE(card_no, ?),
                 phone = COALESCE(phone, ?),
                 id_card = COALESCE(id_card, ?),
                 avatar_url = COALESCE(avatar_url, ?),
                 birthday = COALESCE(birthday, ?),
                 store_id = COALESCE(store_id, ?),
                 region = COALESCE(region, ?),
                 address = COALESCE(address, ?)
             WHERE id = ?`,
            [nextMatchedPatientNo, nextMatchedPatientNo, phoneEnc, idCardEnc, avatarClean, birthdayVal, storeIdVal, regionClean, addressClean, matchedPatient.id]
          );
          targetPatientId = Number(matchedPatient.id);

          const [[remainingLinks]] = await conn.execute(`SELECT COUNT(*) AS count FROM user_patient_links WHERE patient_id = ?`, [id]);
          if (Number(remainingLinks?.count || 0) === 0) {
            await conn.execute(`DELETE FROM patients WHERE id = ?`, [id]);
          }
        } else {
          const [[linkCountRow]] = await conn.execute(
            `SELECT COUNT(*) AS count FROM user_patient_links WHERE patient_id = ?`,
            [id]
          );
          const shouldSplitIdentity = Number(linkCountRow?.count || 0) > 1 || (link.user_id && Number(link.user_id) !== Number(req.user.id)) || link.relation === 'self';

          if (shouldSplitIdentity) {
            const clonedPatient = await createPatientCloneForLinkWithConn(conn, link, {
              name: nameClean,
              gender: genderVal,
              age: ageVal,
              phoneEnc,
              idCardEnc,
              cardNo: cardNoClean,
              avatarUrl: avatarClean,
              birthday: birthdayVal,
              storeId: storeIdVal,
              region: regionClean,
              address: addressClean
            });
            await conn.execute(
              `UPDATE user_patient_links
               SET patient_id = ?, relation = ?
               WHERE user_id = ? AND patient_id = ?`,
              [clonedPatient.id, relationClean, req.user.id, id]
            );
            targetPatientId = Number(clonedPatient.id);
          } else {
            await conn.execute(
          `UPDATE patients
           SET patient_no = COALESCE(?, patient_no),
               name = ?, gender = ?, age = ?, phone = ?, id_card = ?, card_no = COALESCE(?, card_no, patient_no),
               avatar_url = ?, birthday = ?, store_id = ?, region = ?, address = ?
           WHERE id = ?`,
              [cardNoClean || null, nameClean, genderVal, ageVal, phoneEnc, idCardEnc, cardNoClean || null, avatarClean, birthdayVal, storeIdVal, regionClean, addressClean, id]
            );
          }
        }
      }

      if (!identityChanged || isSelfEditing) {
        await conn.execute(
          `UPDATE patients
           SET patient_no = COALESCE(?, patient_no),
               name = ?, gender = ?, age = ?, phone = ?, id_card = ?, card_no = COALESCE(?, card_no, patient_no),
               avatar_url = ?, birthday = ?, store_id = ?, region = ?, address = ?
           WHERE id = ?`,
          [cardNoClean || null, nameClean, genderVal, ageVal, phoneEnc, idCardEnc, cardNoClean || null, avatarClean, birthdayVal, storeIdVal, regionClean, addressClean, id]
        );
        if (isSelfEditing) {
          await conn.execute(
            `UPDATE users
             SET gender = ?, birthday = ?, avatar_url = COALESCE(?, avatar_url)
             WHERE id = ?`,
            [genderVal, birthdayVal, avatarClean, req.user.id]
          );
        }
      }

      await conn.execute(
        `UPDATE user_patient_links
         SET relation = ?
         WHERE user_id = ? AND patient_id = ?`,
         [effectiveRelation, req.user.id, targetPatientId]
      );
      responsePatientId = String(targetPatientId);
    });

    const responsePatient = await get(`SELECT p.*, s.name AS store_name FROM patients p LEFT JOIN stores s ON s.id = p.store_id WHERE p.id = ?`, [responsePatientId]);

    res.json({
      code: 0,
      message: 'success',
      data: Object.assign(formatFamilyMember(responsePatient, relationClean), {
        phone: phoneClean,
        idCard: idCardClean ? `${idCardClean.slice(0, 3)}***********${idCardClean.slice(-4)}` : ''
      })
    });
  } catch (error) {
    console.error('Update family member error:', error);
    res.status(500).json({ code: 500, message: '更新家庭成员失败' });
  }
});

// 7. Family Member (DELETE)
app.delete('/api/v1/user/family-members/:id', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    const linkedPatient = await get(
      `SELECT p.*, upl.relation AS link_relation
       FROM user_patient_links upl
       JOIN patients p ON p.id = upl.patient_id
       WHERE upl.user_id = ? AND upl.patient_id = ? AND p.user_id = upl.user_id`,
      [req.user.id, id]
    );
    if (!linkedPatient) {
      return res.status(404).json({ code: 404, message: '成员不存在' });
    }
    if (linkedPatient.user_id === req.user.id && linkedPatient.relation === 'self') {
      return res.status(400).json({ code: 400, message: '不能移除当前登录账号本人的关联档案' });
    }
    await run(`DELETE FROM user_patient_links WHERE user_id = ? AND patient_id = ?`, [req.user.id, id]);
    res.json({ code: 0, message: 'success', data: null });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除失败' });
  }
});

// 8. Stores (GET)
app.get('/api/v1/stores', async (req, res) => {
  try {
    const list = await query(`SELECT * FROM stores WHERE status IN ('open', 'prepare') ORDER BY id ASC`);
    const storeIds = list.map(s => s.id);

    let allFeatures = [];
    let allDocCounts = [];
    let allHours = [];

    if (storeIds.length > 0) {
      const placeholders = storeIds.map(() => '?').join(',');
      allFeatures = await query(`SELECT store_id, feature FROM store_features WHERE store_id IN (${placeholders})`, storeIds);
      allDocCounts = await query(`SELECT store_id, COUNT(*) as count FROM doctor_store_mapping WHERE store_id IN (${placeholders}) GROUP BY store_id`, storeIds);
      allHours = await query(`SELECT store_id, open_time, close_time FROM store_hours WHERE store_id IN (${placeholders})`, storeIds);
    }

    const featuresMap = {};
    allFeatures.forEach(f => {
      if (!featuresMap[f.store_id]) featuresMap[f.store_id] = [];
      featuresMap[f.store_id].push(f.feature);
    });

    const docCountsMap = {};
    allDocCounts.forEach(d => {
      docCountsMap[d.store_id] = d.count;
    });

    const hoursMap = {};
    allHours.forEach(h => {
      if (!hoursMap[h.store_id]) hoursMap[h.store_id] = [];
      hoursMap[h.store_id].push(h);
    });

    const parseImageUrls = (value) => {
      if (!value) return [];
      if (Array.isArray(value)) return value;
      try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
      } catch (error) {
        return [];
      }
    };
    const formatted = [];
    for (const store of list) {
      const features = featuresMap[store.id] || [];
      const doctorCount = docCountsMap[store.id] || 0;
      const hours = hoursMap[store.id] || [];

      let businessHours = '';
      if (hours.length > 0) {
        businessHours = hours.map(h => {
          const open = h.open_time.slice(0, 5);
          const close = h.close_time.slice(0, 5);
          return `${open}-${close}`;
        }).join(' ');
      } else {
        const formatTime = (t) => {
          if (!t) return '';
          const parts = t.split(':');
          return `${parts[0]}:${parts[1]}`;
        };
        businessHours = `${formatTime(store.open_time)}-${formatTime(store.close_time)}`;
      }

      const isOpen = checkStoreIsOpen(store.status, hours, store.open_time, store.close_time);

      formatted.push({
        id: store.id,
        name: store.name,
        address: store.address,
        phone: store.phone,
        coverUrl: store.cover_url || '',
        cover_url: store.cover_url || '',
        imageUrls: parseImageUrls(store.image_urls),
        image_urls: parseImageUrls(store.image_urls),
        city: store.city,
        district: store.district,
        latitude: store.latitude,
        longitude: store.longitude,
        openTime: store.open_time,
        closeTime: store.close_time,
        status: store.status,
        isOpen,
        hasParking: store.has_parking === 1,
        features: features,
        tags: features,
        doctorCount,
        businessHours
      });
    }
    res.json({ code: 0, message: 'success', data: formatted });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取门店列表失败' });
  }
});

// 9. Doctors (GET)
app.get('/api/v1/doctors', async (req, res) => {
  const { storeId, latitude, longitude, recommended, page, pageSize } = req.query;
  const onlyRecommended = recommended === '1' || recommended === 'true';
  try {
    let list;
    if (storeId) {
      list = await query(
        `SELECT d.* FROM doctors d
         JOIN doctor_store_mapping m ON d.id = m.doctor_id
         WHERE m.store_id = ? AND d.status = 1${onlyRecommended ? ' AND d.is_recommended = 1' : ''}`,
        [storeId]
      );
    } else {
      let userId = null;
      const authHeader = req.headers['authorization'];
      const token = authHeader && authHeader.split(' ')[1];
      if (token) {
        try {
          const decoded = jwt.verify(token, JWT_SECRET);
          if (decoded && decoded.id) {
            userId = decoded.id;
          }
        } catch (err) {
          // ignore
        }
      }

      // Get all active/on-duty doctors
      const allActiveDoctors = await query(`SELECT * FROM doctors WHERE status = 1${onlyRecommended ? ' AND is_recommended = 1' : ''}`);

      if (allActiveDoctors.length === 0) {
        list = [];
      } else {
        const activeDoctorIds = allActiveDoctors.map(d => d.id);
        const placeholders = activeDoctorIds.map(() => '?').join(',');

        // Load global evaluation stats to calculate Bayesian Average
        const allEvalStatsGlobal = await query(
          `SELECT doctor_id, COUNT(*) as count, AVG(rating) as avg_rating
           FROM appointment_evaluations
           WHERE doctor_id IN (${placeholders})
           GROUP BY doctor_id`,
          activeDoctorIds
        );

        const evalStatsMapGlobal = {};
        allEvalStatsGlobal.forEach(e => {
          evalStatsMapGlobal[e.doctor_id] = { count: e.count, avg_rating: e.avg_rating };
        });

        // Compute global metrics for Bayesian Average
        let totalRatingSum = 0;
        let doctorsWithReviewsCount = 0;
        let totalReviewsCount = 0;
        allActiveDoctors.forEach(d => {
          const stats = evalStatsMapGlobal[d.id];
          if (stats && stats.count > 0) {
            totalRatingSum += Number(stats.avg_rating);
            totalReviewsCount += stats.count;
            doctorsWithReviewsCount++;
          }
        });

        const globalAvgRating = doctorsWithReviewsCount > 0 ? (totalRatingSum / doctorsWithReviewsCount) : 5.0;
        const globalAvgReviews = doctorsWithReviewsCount > 0 ? (totalReviewsCount / doctorsWithReviewsCount) : 1.0;

        // Load doctor store mappings to compute distance scoring
        const allMappingsGlobal = await query(
          `SELECT doctor_id, store_id FROM doctor_store_mapping WHERE doctor_id IN (${placeholders})`,
          activeDoctorIds
        );

        const doctorStoreMapGlobal = {};
        allMappingsGlobal.forEach(m => {
          if (!doctorStoreMapGlobal[m.doctor_id]) {
            doctorStoreMapGlobal[m.doctor_id] = [];
          }
          doctorStoreMapGlobal[m.doctor_id].push(m.store_id);
        });

        // Determine closest store
        const userLat = parseFloat(latitude);
        const userLng = parseFloat(longitude);
        let closestStoreId = null;

        if (!isNaN(userLat) && !isNaN(userLng)) {
          const stores = await query(`SELECT id, latitude, longitude FROM stores WHERE status = 'open'`);
          let minDistance = Infinity;

          const getDistance = (lat1, lon1, lat2, lon2) => {
            const R = 6371; // Radius of Earth in km
            const dLat = (lat2 - lat1) * Math.PI / 180;
            const dLon = (lon2 - lon1) * Math.PI / 180;
            const a =
              Math.sin(dLat/2) * Math.sin(dLat/2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon/2) * Math.sin(dLon/2);
            const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
            return R * c;
          };

          stores.forEach(store => {
            const storeLat = parseFloat(store.latitude);
            const storeLng = parseFloat(store.longitude);
            if (!isNaN(storeLat) && !isNaN(storeLng)) {
              const distance = getDistance(userLat, userLng, storeLat, storeLng);
              if (distance < minDistance) {
                minDistance = distance;
                closestStoreId = store.id;
              }
            }
          });
        }

        // Determine average exposure count across all active doctors
        let totalExposures = 0;
        allActiveDoctors.forEach(d => {
          totalExposures += (d.exposure_count || 0);
        });
        const avgExposure = allActiveDoctors.length > 0 ? (totalExposures / allActiveDoctors.length) : 0;

        // Pre-calculate scoring properties on all active doctors
        allActiveDoctors.forEach(d => {
          const stats = evalStatsMapGlobal[d.id] || { count: 0, avg_rating: null };
          const R = stats.avg_rating !== null && stats.avg_rating !== undefined ? Number(stats.avg_rating) : 5.0;
          const v = stats.count || 0;

          // 1. Bayesian Rating
          d.adjustedRating = (globalAvgReviews * globalAvgRating + R * v) / (globalAvgReviews + v);

          // 2. Distance Score
          const storeIds = doctorStoreMapGlobal[d.id] || [];
          if (closestStoreId && storeIds.includes(closestStoreId)) {
            d.distanceScore = 10;
          } else {
            d.distanceScore = 5;
          }

          // 3. Exposure Modifier
          const expCount = d.exposure_count || 0;
          d.exposureMultiplier = expCount < avgExposure ? 1.5 : 0.8;
        });

        // Seedable PRNG for stability (session or daily seed)
        const todayStr = formatShanghaiDate();
        const seedStr = (userId ? `user_${userId}_` : "anon_") + todayStr;

        // Seedable PRNG function (Mulberry32)
        const createSeededRandom = (seedString) => {
          let h = 1779033703 ^ seedString.length;
          for (let i = 0; i < seedString.length; i++) {
            h = Math.imul(h ^ seedString.charCodeAt(i), 3432918353);
            h = h << 13 | h >>> 19;
          }
          let seed = (h ^ h >>> 16) >>> 0;
          return () => {
            let t = seed += 0x6D2B79F5;
            t = Math.imul(t ^ t >>> 15, t | 1);
            t ^= t + Math.imul(t ^ t >>> 7, t | 61);
            return ((t ^ t >>> 14) >>> 0) / 4294967296;
          };
        };
        const random = createSeededRandom(seedStr);

        // Helper function for weighted random selection from a pool
        const weightedRandomSelect = (pool, weightFn, selectedSet) => {
          const candidates = pool.filter(d => !selectedSet.has(d.id));
          if (candidates.length === 0) return null;

          let totalWeight = 0;
          const weights = candidates.map(c => {
            const w = Math.max(0, weightFn(c));
            totalWeight += w;
            return w;
          });

          if (totalWeight <= 0) {
            const idx = Math.floor(random() * candidates.length);
            return candidates[idx];
          }

          let r = random() * totalWeight;
          for (let i = 0; i < candidates.length; i++) {
            r -= weights[i];
            if (r <= 0) {
              return candidates[i];
            }
          }
          return candidates[candidates.length - 1];
        };

        const selectedSet = new Set();
        const recommendedList = [];

        // SLOT 1: 口碑高分推荐
        const slot1Doc = weightedRandomSelect(
          allActiveDoctors,
          d => d.adjustedRating * d.exposureMultiplier,
          selectedSet
        );
        if (slot1Doc) {
          selectedSet.add(slot1Doc.id);
          recommendedList.push(slot1Doc);
        }

        // SLOT 2: 附近便捷就诊
        const slot2Doc = weightedRandomSelect(
          allActiveDoctors,
          d => d.distanceScore * d.exposureMultiplier,
          selectedSet
        );
        if (slot2Doc) {
          selectedSet.add(slot2Doc.id);
          recommendedList.push(slot2Doc);
        }

        // SLOT 3: 新晋之星/公平轮播
        const sortedExposures = allActiveDoctors.map(d => d.exposure_count || 0).sort((a, b) => a - b);
        const medianExposure = sortedExposures.length > 0 ? sortedExposures[Math.floor(sortedExposures.length / 2)] : 0;
        const risingStarPool = allActiveDoctors.filter(d => d.is_new === 1 || (d.exposure_count || 0) <= medianExposure);

        const slot3Doc = weightedRandomSelect(
          risingStarPool.length > 0 ? risingStarPool : allActiveDoctors,
          d => d.exposureMultiplier,
          selectedSet
        );
        if (slot3Doc) {
          selectedSet.add(slot3Doc.id);
          recommendedList.push(slot3Doc);
        }

        // Fallback: fill up to 3 doctors if pools are small
        while (recommendedList.length < Math.min(3, allActiveDoctors.length)) {
          const fallbackDoc = weightedRandomSelect(
            allActiveDoctors,
            d => 1,
            selectedSet
          );
          if (fallbackDoc) {
            selectedSet.add(fallbackDoc.id);
            recommendedList.push(fallbackDoc);
          } else {
            break;
          }
        }

        // Record exposure counts asynchronously for recommended ones
        if (recommendedList.length > 0) {
          const selectedIds = recommendedList.map(d => d.id);
          const placeholdersUpdate = selectedIds.map(() => '?').join(',');
          query(
            `UPDATE doctors SET exposure_count = exposure_count + 1 WHERE id IN (${placeholdersUpdate})`,
            selectedIds
          ).catch(err => console.error('Failed to update exposure counts:', err));
        }

        const remainingDoctors = allActiveDoctors.filter(d => !selectedSet.has(d.id));
        list = [...recommendedList, ...remainingDoctors];
      }
    }

    const doctorIds = list.map(d => d.id);
    let allMappings = [];
    let allApptCounts = [];
    let allEvalStats = [];

    if (doctorIds.length > 0) {
      const placeholders = doctorIds.map(() => '?').join(',');
      allMappings = await query(`SELECT doctor_id, store_id FROM doctor_store_mapping WHERE doctor_id IN (${placeholders})`, doctorIds);
      allApptCounts = await query(`SELECT doctor_id, COUNT(*) as count FROM appointments WHERE doctor_id IN (${placeholders}) GROUP BY doctor_id`, doctorIds);
      allEvalStats = await query(`SELECT doctor_id, COUNT(*) as count, AVG(rating) as avg_rating FROM appointment_evaluations WHERE doctor_id IN (${placeholders}) GROUP BY doctor_id`, doctorIds);
    }

    const mappingsMap = {};
    allMappings.forEach(m => {
      if (!mappingsMap[m.doctor_id]) mappingsMap[m.doctor_id] = [];
      mappingsMap[m.doctor_id].push(m.store_id);
    });

    const apptCountsMap = {};
    allApptCounts.forEach(c => {
      apptCountsMap[c.doctor_id] = c.count;
    });

    const evalStatsMap = {};
    allEvalStats.forEach(e => {
      evalStatsMap[e.doctor_id] = { count: e.count, avg_rating: e.avg_rating };
    });

    const formatted = [];
    for (const d of list) {
      const storeIds = mappingsMap[d.id] || [];
      const consultCount = apptCountsMap[d.id] || 0;
      const evalStats = evalStatsMap[d.id] || { count: 0, avg_rating: null };
      const reviewCount = evalStats.count;

      let rating = 0;
      if (evalStats.avg_rating !== null && evalStats.avg_rating !== undefined) {
        rating = Math.round(Number(evalStats.avg_rating) * 10) / 10;
      }

      let expertise = [];
      if (d.expertise) {
        try {
          const parsed = typeof d.expertise === 'string' ? JSON.parse(d.expertise) : d.expertise;
          if (Array.isArray(parsed) && parsed.length > 0) {
            expertise = parsed;
          }
        } catch (e) {
          console.error('Failed to parse expertise JSON:', e);
        }
      }

      if (expertise.length === 0) {
        const spec = String(d.specialty || '').trim();
        if (spec.includes('睡眠')) {
          expertise = ['睡眠呼吸暂停综合症', '鼾症非手术治疗', '阻鼾器适配', '下颌前移治疗'];
        } else if (spec.includes('耳鼻喉')) {
          expertise = ['鼻内镜诊断', '上气道评估', '过敏性鼻炎与鼾症', '多导睡眠监测'];
        } else if (spec.includes('口腔') || spec.includes('正畸')) {
          expertise = ['口腔矫治器治疗OSAS', '下颌前移量精准控制', '儿童鼾症', '颞下颌关节保护'];
        } else if (spec.includes('心理')) {
          expertise = ['认知行为治疗', '睡眠心理辅导', '心理健康评估', '依从性管理'];
        } else {
          expertise = ['睡眠健康管理', '鼾症物理治疗'];
        }
      }

      formatted.push({
        id: d.id,
        name: d.name,
        avatar: publicAvatar(d.avatar_url),
        avatarUrl: publicAvatar(d.avatar_url),
        title: d.title,
        specialty: d.specialty,
        hospital: d.hospital || '',
        intro: d.intro || '',
        experience: d.experience_years,
        experienceYears: d.experience_years,
        expertise,
        rating,
        reviewCount,
        consultCount,
        consultFee: d.consult_fee,
        storeIds
      });
    }
    if (page !== undefined || pageSize !== undefined) {
      const resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      const resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '20'), 10) || 20));
      const total = formatted.length;
      const offset = (resolvedPage - 1) * resolvedPageSize;
      const sliced = formatted.slice(offset, offset + resolvedPageSize);
      return res.json({
        code: 0,
        message: 'success',
        data: {
          list: sliced,
          total,
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: offset + sliced.length < total
        }
      });
    }
    res.json({ code: 0, message: 'success', data: formatted });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取医生列表失败' });
  }
});

// 10. Schedule Dates (GET)
app.get('/api/v1/schedules/dates', async (req, res) => {
  const { doctorId, storeId } = req.query;
  if (!doctorId || !storeId) {
    return res.status(400).json({ code: 400, message: 'doctorId和storeId不能为空' });
  }

  try {
    const { today, todayStr, maxDateStr } = await getBookingDateWindow();
    const bookingInterval = await getBookingIntervalMinutes();

    const list = await query(
      `SELECT * FROM doctor_schedules
       WHERE doctor_id = ? AND store_id = ? AND date >= ? AND date <= ? AND status = 'available'
       ORDER BY date ASC`,
      [doctorId, storeId, todayStr, maxDateStr]
    );

    const scheduleIds = list.map(row => row.id);
    const apptMap = {};
    if (scheduleIds.length > 0) {
      const appts = await query(
        `SELECT schedule_id, appointment_time, COUNT(*) as count
         FROM appointments
         WHERE schedule_id IN (${scheduleIds.join(',')}) AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL})
         GROUP BY schedule_id, appointment_time`
      );
      appts.forEach(appt => {
        if (!apptMap[appt.schedule_id]) apptMap[appt.schedule_id] = {};
        apptMap[appt.schedule_id][appt.appointment_time] = appt.count;
      });
    }

    const availableDates = new Set();
    for (const t of list) {
      const dateStr = formatDate(t.date);
      const isToday = dateStr === todayStr;
      const currentHour = today.getHours();
      const currentMinute = today.getMinutes();

      const apptsForSchedule = apptMap[t.id] || {};
      let availableCount = 0;
      for (const slot of buildScheduleSlots(t, bookingInterval)) {
        const [startH, startM] = slot.endTime.split(':').map(Number);
        const slotBookedCount = apptsForSchedule[slot.label] || 0;
        let status = slotBookedCount >= t.people_per_slot ? 'booked' : 'available';
        if (isToday) {
          if (startH < currentHour || (startH === currentHour && startM <= currentMinute)) {
            status = 'disabled';
          }
        }
        if (status === 'available') {
          availableCount++;
        }
      }
      if (availableCount > 0) {
        availableDates.add(dateStr);
      }
    }

    const sortedDates = Array.from(availableDates).sort();
    res.json({
      code: 0,
      message: 'success',
      data: sortedDates
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取排班日期失败' });
  }
});

// 11. Schedules (GET)
app.get('/api/v1/schedules', async (req, res) => {
  const { doctorId, storeId, startDate, endDate } = req.query;
  if (!doctorId || !storeId) {
    return res.status(400).json({ code: 400, message: 'doctorId和storeId不能为空' });
  }

  try {
    const today = getShanghaiNow();
    const todayStr = formatShanghaiDate(today);
    const bookingInterval = await getBookingIntervalMinutes();

    let list;
    if (startDate && endDate) {
      list = await query(
        `SELECT * FROM doctor_schedules
         WHERE doctor_id = ? AND store_id = ? AND date >= ? AND date <= ? AND status = 'available'
         ORDER BY date ASC, start_time ASC`,
        [doctorId, storeId, startDate, endDate]
      );
    } else {
      const { maxDateStr } = await getBookingDateWindow();

      list = await query(
        `SELECT * FROM doctor_schedules
         WHERE doctor_id = ? AND store_id = ? AND date >= ? AND date <= ? AND status = 'available'
         ORDER BY date ASC, start_time ASC`,
        [doctorId, storeId, todayStr, maxDateStr]
      );
    }

    const scheduleIds = list.map(row => row.id);
    const apptMap = {};
    if (scheduleIds.length > 0) {
      const appts = await query(
        `SELECT schedule_id, appointment_time, COUNT(*) as count
         FROM appointments
         WHERE schedule_id IN (${scheduleIds.join(',')}) AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL})
         GROUP BY schedule_id, appointment_time`
      );
      appts.forEach(appt => {
        if (!apptMap[appt.schedule_id]) apptMap[appt.schedule_id] = {};
        apptMap[appt.schedule_id][appt.appointment_time] = appt.count;
      });
    }

    const formatted = list.map(row => {
      const dateStr = formatDate(row.date);
      const isToday = dateStr === todayStr;
      const currentHour = today.getHours();
      const currentMinute = today.getMinutes();

      const apptsForSchedule = apptMap[row.id] || {};
      let availableCount = 0;
      let availableCapacity = 0;
      const scheduleSlots = buildScheduleSlots(row, bookingInterval);
      const peoplePerSlot = Number(row.people_per_slot || 1);
      for (const slot of scheduleSlots) {
        const [startH, startM] = slot.endTime.split(':').map(Number);
        const slotBookedCount = apptsForSchedule[slot.label] || 0;
        let status = slotBookedCount >= peoplePerSlot ? 'booked' : 'available';
        if (isToday) {
          if (startH < currentHour || (startH === currentHour && startM <= currentMinute)) {
            status = 'disabled';
          }
        }
        if (status === 'available') {
          availableCount++;
          availableCapacity += Math.max(0, peoplePerSlot - slotBookedCount);
        }
      }

      const displayTotalSlots = scheduleSlots.length * peoplePerSlot;
      const displayBookedSlots = displayTotalSlots - availableCapacity;
      const displayStatus = availableCapacity === 0 ? 'full' : row.status;

      if (isToday && availableCapacity === 0) {
        return null;
      }

      return {
        id: row.id,
        doctorId: Number(row.doctor_id),
        storeId: Number(row.store_id),
        date: dateStr,
        period: row.period,
        startTime: row.start_time,
        endTime: row.end_time,
        totalSlots: displayTotalSlots,
        bookedSlots: displayBookedSlots,
        status: displayStatus,
        peoplePerSlot
      };
    }).filter(Boolean);

    res.json({
      code: 0,
      message: 'success',
      data: formatted
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取排班信息失败' });
  }
});

app.get('/api/v1/day-slots', async (req, res) => {
  const { doctorId, storeId, date } = req.query;
  if (!doctorId || !storeId || !date) {
    return res.status(400).json({ code: 400, message: 'doctorId、storeId和date不能为空' });
  }

  try {
    const today = getShanghaiNow();
    const todayStr = formatShanghaiDate(today);
    const isToday = String(date) === todayStr;
    const currentHour = today.getHours();
    const currentMinute = today.getMinutes();
    const bookingInterval = await getBookingIntervalMinutes();

    const schedules = await query(
      `SELECT * FROM doctor_schedules
       WHERE doctor_id = ? AND store_id = ? AND date = ? AND status = 'available'
       ORDER BY start_time ASC`,
      [doctorId, storeId, date]
    );

    const scheduleIds = schedules.map((row) => row.id);
    const apptMap = {};
    if (scheduleIds.length > 0) {
      const appts = await query(
        `SELECT schedule_id, appointment_time, COUNT(*) as count
         FROM appointments
         WHERE schedule_id IN (${scheduleIds.join(',')}) AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL})
         GROUP BY schedule_id, appointment_time`
      );
      appts.forEach((appt) => {
        if (!apptMap[appt.schedule_id]) apptMap[appt.schedule_id] = {};
        apptMap[appt.schedule_id][appt.appointment_time] = appt.count;
      });
    }

    const mergedSlots = mergeSlotsByLabel(
      schedules.flatMap((schedule) => {
        const peoplePerSlot = Number(schedule.people_per_slot || 1);
        const apptsForSchedule = apptMap[schedule.id] || {};
        return buildScheduleSlots(schedule, bookingInterval).map((slot) => {
          const [startH, startM] = slot.endTime.split(':').map(Number);
          const slotBookedCount = apptsForSchedule[slot.label] || 0;
          let status = slotBookedCount >= peoplePerSlot ? 'booked' : 'available';
          if (isToday) {
            if (startH < currentHour || (startH === currentHour && startM <= currentMinute)) {
              status = 'disabled';
            }
          }
          return {
            id: slot.id,
            scheduleId: schedule.id,
            startTime: slot.startTime,
            endTime: slot.endTime,
            label: slot.label,
            status,
          };
        });
      })
    );

    res.json({
      code: 0,
      message: 'success',
      data: mergedSlots,
    });
  } catch (error) {
    console.error('Get day slots error:', error);
    res.status(500).json({ code: 500, message: '获取当日可预约时段失败' });
  }
});

// 12. Time Slots (GET)
app.get('/api/v1/schedules/:id/slots', async (req, res) => {
  const { id } = req.params;
  try {
    const t = await get(`SELECT * FROM doctor_schedules WHERE id = ?`, [id]);
    if (!t) {
      return res.status(404).json({ code: 1004, message: '排班不存在' });
    }

    const today = getShanghaiNow();
    const todayStr = formatShanghaiDate(today);
    const isToday = formatDate(t.date) === todayStr;
    const currentHour = today.getHours();
    const currentMinute = today.getMinutes();
    const bookingInterval = await getBookingIntervalMinutes();

    const appts = await query(
      `SELECT appointment_time, COUNT(*) as count
       FROM appointments
       WHERE schedule_id = ? AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL})
       GROUP BY appointment_time`,
      [id]
    );
    const apptMap = {};
    appts.forEach(appt => {
      apptMap[appt.appointment_time] = appt.count;
    });

    const slots = [];
    for (const slot of buildScheduleSlots(t, bookingInterval)) {
      const [startH, startM] = slot.endTime.split(':').map(Number);
      const slotBookedCount = apptMap[slot.label] || 0;
      let status = slotBookedCount >= t.people_per_slot ? 'booked' : 'available';
      if (isToday) {
        if (startH < currentHour || (startH === currentHour && startM <= currentMinute)) {
          status = 'disabled';
        }
      }

      slots.push({
        id: slot.id,
        scheduleId: t.id,
        startTime: slot.startTime,
        endTime: slot.endTime,
        status: status,
        label: slot.label
      });
    }

    res.json({
      code: 0,
      message: 'success',
      data: slots
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取排班分时段失败' });
  }
});

// 13. Create Appointment (POST)
app.post('/api/v1/appointments', authenticateWxToken, async (req, res) => {
  const { doctorId, storeId, scheduleId, appointmentDate, appointmentTime, patientId, type, symptomDesc, essAssessmentId, snoreAssessmentId } = req.body;
  if (!doctorId || !storeId || !scheduleId || !appointmentDate || !appointmentTime || !patientId) {
    return res.status(400).json({ code: 400, message: '预约关键信息缺失' });
  }
  const appointmentType = normalizeAppointmentType(type);
  if (!appointmentType) {
    return res.status(400).json({ code: 400, message: '预约类型无效' });
  }

  const symptomDescClean = symptomDesc ? escapeHtml(symptomDesc) : '';

  try {
    if (await rejectOutsideBookingWindow(appointmentDate, res)) return;
    const resolvedStoreId = normalizeNumericId(storeId);
    const resolvedDoctorId = normalizeNumericId(doctorId);
    const resolvedScheduleId = normalizeNumericId(scheduleId);
    if (!resolvedStoreId || !resolvedDoctorId || !resolvedScheduleId) {
      return res.status(400).json({ code: 400, message: '门店、医生或排班参数无效' });
    }

    const resolvedPatientId = parseInt(patientId, 10);
    if (!Number.isInteger(resolvedPatientId)) {
      return res.status(400).json({ code: 400, message: '请选择有效就诊人' });
    }
    const patient = await get(
      `SELECT p.id, p.age
       FROM user_patient_links upl
       JOIN patients p ON p.id = upl.patient_id
       WHERE upl.user_id = ? AND upl.patient_id = ? AND p.user_id = upl.user_id`,
      [req.user.id, resolvedPatientId]
    );
    if (!patient) {
      return res.status(403).json({ code: 403, message: '无权使用该就诊人档案' });
    }
    const storeObj = await get(`SELECT * FROM stores WHERE id = ? AND status = 'open'`, [resolvedStoreId]);
    if (!storeObj) {
      return res.status(400).json({ code: 400, message: '所选门店不可预约' });
    }
    const doctorObj = await get(`SELECT * FROM doctors WHERE id = ? AND status = 1`, [resolvedDoctorId]);
    if (!doctorObj) {
      return res.status(400).json({ code: 400, message: '所选医生不可预约' });
    }
    const mapping = await get(
      `SELECT id FROM doctor_store_mapping WHERE doctor_id = ? AND store_id = ?`,
      [resolvedDoctorId, resolvedStoreId]
    );
    if (!mapping) {
      return res.status(400).json({ code: 400, message: '该医生未在所选门店出诊' });
    }

    // Find the exact schedule for the given doctor, store, and date
    const schedule = await get(
      `SELECT * FROM doctor_schedules WHERE id = ? AND doctor_id = ? AND store_id = ? AND date = ? AND status = 'available'`,
      [resolvedScheduleId, resolvedDoctorId, resolvedStoreId, appointmentDate]
    );

    if (!schedule) {
      return res.status(400).json({ code: 400, message: '医生在所选日期没有出诊排班' });
    }

    // Generate slots to validate appointmentTime
    const bookingInterval = await getBookingIntervalMinutes();
    const validSlots = buildScheduleSlots(schedule, bookingInterval).map(slot => slot.label);

    if (!validSlots.includes(appointmentTime)) {
      return res.status(400).json({ code: 400, message: '所选预约时段不符合排班规则' });
    }
    assertFutureAppointmentTime(appointmentDate, appointmentTime);

    const essId = normalizeNumericId(essAssessmentId);
    const snoreId = normalizeNumericId(snoreAssessmentId);
    const appointmentPatient = await get(`SELECT * FROM patients WHERE id = ? LIMIT 1`, [resolvedPatientId]);
    const appointmentPatientScope = await getPatientDataScope(appointmentPatient);
    const appointmentPatientIds = appointmentPatientScope.patientIds.length ? appointmentPatientScope.patientIds : [resolvedPatientId];
    const assessmentPlaceholders = buildSqlPlaceholders(appointmentPatientIds);
    if (essId) {
      const ess = await get(
        `SELECT id FROM ess_assessments WHERE id = ? AND patient_id IN (${assessmentPlaceholders})`,
        [essId, ...appointmentPatientIds]
      );
      if (!ess) return res.status(400).json({ code: 400, message: 'ESS评估记录无效' });
    }
    if (snoreId) {
      const snore = await get(
        `SELECT id FROM snore_assessments WHERE id = ? AND patient_id IN (${assessmentPlaceholders})`,
        [snoreId, ...appointmentPatientIds]
      );
      if (!snore) return res.status(400).json({ code: 400, message: '鼾声评估记录无效' });
    }

    let apptNo;

    // Read require_deposit and deposit_amount settings
    const requireDepositRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'require_deposit'`);
    const depositAmountRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'deposit_amount'`);

    const requireDeposit = requireDepositRow ? requireDepositRow.key_value === 'true' : false;
    const depositAmount = depositAmountRow ? parseInt(depositAmountRow.key_value, 10) : 5000;

    const consultFee = doctorObj ? doctorObj.consult_fee : 0;
    const initialStatus = (requireDeposit || consultFee > 0) ? 'pending_payment' : 'pending';

    const result = await transaction(async (conn) => {
      // Lock the parent even when the slot has no appointments yet.
      const [[lockedSchedule]] = await conn.execute(
        `SELECT * FROM doctor_schedules WHERE id = ? AND doctor_id = ? AND store_id = ? AND date = ? AND status = 'available' FOR UPDATE`,
        [schedule.id, resolvedDoctorId, resolvedStoreId, appointmentDate]
      );
      if (!lockedSchedule || !buildScheduleSlots(lockedSchedule, bookingInterval).some(slot => slot.label === appointmentTime)) {
        throw businessError('排班已变更，请刷新后重新选择时段', 409);
      }
      // Check under the schedule lock, before capacity, so concurrent retries
      // reuse the original booking even if it took the last slot.
      const [[existing]] = await conn.execute(
        `SELECT id, appointment_no, status, deposit_amount, consult_fee, type, created_at
         FROM appointments
         WHERE user_id = ? AND patient_id = ? AND schedule_id = ? AND appointment_time = ?
           AND source = 'mini_app' AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL}, 'reminded')
         ORDER BY id LIMIT 1`,
        [req.user.id, resolvedPatientId, schedule.id, appointmentTime]
      );
      if (existing) return { id: existing.id, existing };
      const [slotApptCountRows] = await conn.execute(
        `SELECT COUNT(*) as count
         FROM appointments
         WHERE schedule_id = ? AND appointment_time = ? AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL})`,
        [schedule.id, appointmentTime]
      );
      const slotApptCount = slotApptCountRows && slotApptCountRows[0] ? slotApptCountRows[0].count : 0;
      if (slotApptCount >= lockedSchedule.people_per_slot) {
        const err = new Error('该时间段预约人数已满，请选择其他时间段');
        err.statusCode = 400;
        throw err;
      }

      assertFutureAppointmentTime(appointmentDate, appointmentTime);
      apptNo = await nextAppointmentNumber(conn, appointmentDate);
      const insertResult = await conn.execute(
        `INSERT INTO appointments (appointment_no, user_id, patient_id, store_id, doctor_id, schedule_id, appointment_date, appointment_time, type, status, symptom_desc, source, ess_assessment_id, snore_assessment_id, doctor_name, doctor_title, doctor_specialty, doctor_avatar, consult_fee, deposit_amount, store_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mini_app', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          apptNo,
          req.user.id,
          resolvedPatientId,
          resolvedStoreId,
          resolvedDoctorId,
          schedule.id,
          appointmentDate,
          appointmentTime,
          appointmentType,
          initialStatus,
          symptomDescClean,
          essId || null,
          snoreId || null,
          doctorObj.name || '',
          doctorObj.title || '',
          doctorObj.specialty || '',
          doctorObj.avatar_url || '',
          doctorObj.consult_fee || 0,
          requireDeposit ? depositAmount : 0,
          storeObj.name || ''
        ]
      );
      const newId = insertResult[0]?.insertId || insertResult.insertId;
      const referralCode = req.body.referralCode || req.body.referral_code;
      const hasBoundBackend = await attachBoundBackendReferral(conn, newId, req.user.id);
      if (!hasBoundBackend) {
        await attachAppointmentReferral(conn, newId, referralCode);
      }
      await conn.execute(`UPDATE doctor_schedules SET booked_slots = booked_slots + 1 WHERE id = ?`, [schedule.id]);
      await notifyBusiness(conn, 'appointment', newId, 'created');
      return { id: newId };
    });

    if (initialStatus === 'pending' && !result.existing) {
      triggerWecomAppointmentPaidNotification(result.id, { paymentLabel: '免支付预约成功' });
    }

    const o = {
      id: result.id,
      appointmentNo: result.existing?.appointment_no ?? apptNo,
      userId: req.user.id.toString(),
      patientId: resolvedPatientId,
      doctorId: resolvedDoctorId,
      storeId: resolvedStoreId,
      scheduleId: schedule.id,
      appointmentDate,
      appointmentTime,
      type: result.existing?.type ?? type,
      symptomDesc,
      status: result.existing?.status ?? initialStatus,
      consultFee: Number(result.existing ? result.existing.consult_fee || 0 : consultFee),
      requireDeposit: result.existing ? Number(result.existing.deposit_amount) > 0 : requireDeposit,
      depositAmount: result.existing?.deposit_amount ?? depositAmount,
      reused: Boolean(result.existing),
      source: 'mini_app',
      createdAt: result.existing?.created_at ?? new Date().toISOString()
    };

    res.json({
      code: 0,
      message: 'success',
      data: o
    });
  } catch (error) {
    console.error('Create appointment error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '预约创建失败', referralInvalid:error.referralInvalid===true });
  }
});

// 13.5 Pay Appointment Deposit (POST)
async function queryJsapiOrderIfExists(outTradeNo) {
  try {
    const result = await queryOrderByOutTradeNo(outTradeNo);
    if (!result || result.out_trade_no !== outTradeNo) throw businessError('支付单号不一致', 409);
    return result;
  } catch (error) {
    if (error.statusCode === 404 && error.data?.code === 'ORDER_NOT_EXIST') return null;
    throw error;
  }
}

const appointmentPrepayFlights = new Set();

function isTestingPaymentSkipEnabled() {
  return false;
}

app.post('/api/v1/appointments/:id/pay', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const key = String(id);
  if (appointmentPrepayFlights.has(key)) {
    return res.status(409).json({ code: 409, message: '预约支付正在发起，请稍后重试' });
  }
  appointmentPrepayFlights.add(key);
  try {
    const settled = () => res.json({ code: 0, message: '预约支付状态已同步', data: { appointmentId: id, alreadyPaid: true } });
    const lockAppointment = async conn => {
      const [[row]] = await conn.execute('SELECT * FROM appointments WHERE id=? AND user_id=? FOR UPDATE', [id, req.user.id]);
      if (!row) throw businessError('预约不存在', 404);
      return row;
    };
    const isSettled = async (conn, row) => {
      if (row.status === 'pending_payment') return false;
      if (['cancelled', 'refunding', 'refunded', 'no_show'].includes(row.status)) {
        throw businessError('预约已结束，请核对付款及退款状态', 409);
      }
      await assertAppointmentFeesPaid(conn, row);
      return true;
    };
    const appointment = await transaction(async conn => {
      const row = await lockAppointment(conn);
      return await isSettled(conn, row) ? null : row;
    });
    if (!appointment) return settled();
    const skipPaymentForTesting = isTestingPaymentSkipEnabled();
    // Older clients used the appointment number. Reconcile it before creating a new charge.
    if (!skipPaymentForTesting && appointment.appointment_no) {
      const legacy = await queryJsapiOrderIfExists(appointment.appointment_no);
      if (legacy?.trade_state === 'SUCCESS') {
        await transaction(async conn => {
          const finalized = await finalizePaidAppointment(conn, appointment, req.user.id, legacy);
          if (!finalized) {
            const current = await lockAppointment(conn);
            if (!await isSettled(conn, current)) throw businessError('历史预约付款待核对，请稍后重试', 409);
          }
        });
        return settled();
      }
      if (legacy && legacy.trade_state !== 'CLOSED') {
        throw businessError('历史微信订单尚未关闭，请核对付款状态后重试', 409);
      }
    }
    const prepare = closedCharge => transaction(async conn => {
      const row = await lockAppointment(conn);
      if (await isSettled(conn, row)) return null;
      if (closedCharge) {
        // Only retire the exact pending charge whose provider order was verified closed.
        await conn.execute("UPDATE appointment_charges SET status='cancelled' WHERE id=? AND appointment_id=? AND charge_no=? AND status='pending' AND payment_method='wechat'",
          [closedCharge.id, id, closedCharge.charge_no]);
      }
      return prepareCharge(conn, row, 'wechat', async () => {
        if (!skipPaymentForTesting && (await getMissingWechatPayConfig()).length) {
          throw businessError('微信支付配置未完成，请联系门店', 503);
        }
      });
    });
    let charge = await prepare();
    if (!charge) return settled();
    const settle = async (result) => {
      if (!result || result.trade_state !== 'SUCCESS') throw businessError('微信支付结果尚未确认，请稍后重试', 409);
      if (result.out_trade_no !== charge.charge_no) throw businessError('支付单号不一致', 409);
      const paid = await settleOnlineCharge(result);
      if (paid.status !== 'paid') throw businessError('预约状态已变化，请核对付款及退款状态', 409);
      return settled();
    };
    if (skipPaymentForTesting) {
      return await settle({
        trade_state: 'SUCCESS',
        out_trade_no: charge.charge_no,
        transaction_id: `SKIP_PAY_APT_${charge.id}_${Date.now()}`,
        amount: { total: chargeAmount(charge), currency: 'CNY' },
      });
    }
    let previous = await queryJsapiOrderIfExists(charge.charge_no);
    if (previous?.trade_state === 'CLOSED') {
      if (previous.out_trade_no !== charge.charge_no) throw businessError('支付单号不一致', 409);
      const replacement = await prepare(charge);
      if (!replacement) return settled();
      if (replacement.charge_no === charge.charge_no) throw businessError('收费单未更新，请稍后重试', 409);
      charge = replacement;
      previous = await queryJsapiOrderIfExists(charge.charge_no);
    }
    if (previous?.trade_state === 'SUCCESS') return await settle(previous);
    if (previous && previous.trade_state !== 'NOTPAY') {
      throw businessError('微信订单当前不可支付，请稍后核对预约状态', 409);
    }
    // Keep the claim briefly after returning parameters: another instance may
    // reach this point before the first client has opened the payment sheet.
    const paymentAttemptToken = crypto.randomUUID();
    const claim = await run(
      `UPDATE appointment_charges SET prepay_lease_until = DATE_ADD(UTC_TIMESTAMP(6), INTERVAL 120 SECOND),
           prepay_attempt_token = ?
       WHERE charge_no = ? AND status = 'pending' AND payment_method = 'wechat'
         AND (prepay_lease_until IS NULL OR prepay_lease_until <= UTC_TIMESTAMP(6))`,
      [paymentAttemptToken, charge.charge_no],
    );
    if (claim.changes !== 1) throw businessError('该预约正在发起支付，请稍后重试', 409);
    const totalPayAmount = chargeAmount(charge);
    let payParams;
    try {
      payParams = await serviceBuildPaymentParams('预约收费', totalPayAmount, charge.charge_no, req.user.openid, 'appointment');
    } catch (error) {
      if (error.data?.code !== 'ORDERPAID' && !/(?:微信|商户)?订单已支付/.test(error.message || '')) throw error;
      return await settle(await queryJsapiOrderIfExists(charge.charge_no));
    }
    res.json({
      code: 0, message: 'success',
      data: { appointmentId: id, payAmount: totalPayAmount, ...payParams, paymentAttemptToken },
    });
  } catch (error) {
    console.error('Unified order error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '生成支付订单失败' });
  } finally {
    appointmentPrepayFlights.delete(key);
  }
});

app.post('/api/v1/appointments/:id/release-pay', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const { paymentAttemptToken } = req.body || {};
  if (typeof paymentAttemptToken !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(paymentAttemptToken)) {
    return res.status(400).json({ code: 400, message: '支付请求标识无效' });
  }

  const leaseFilter = `a.id = ? AND a.user_id = ? AND a.status = 'pending_payment'
    AND c.status = 'pending' AND c.payment_method = 'wechat'
    AND c.prepay_attempt_token = ? AND c.prepay_lease_until > UTC_TIMESTAMP(6)`;
  const leaseParams = [id, req.user.id, paymentAttemptToken];
  try {
    const charge = await get(
      `SELECT c.charge_no FROM appointment_charges c JOIN appointments a ON a.id = c.appointment_id
       WHERE ${leaseFilter}`,
      leaseParams
    );
    let released = false;
    if (charge) {
      const payment = await queryJsapiOrderIfExists(charge.charge_no);
      if (payment?.trade_state === 'NOTPAY') {
        // Match the same attempt again because the lease may have changed during the WeChat query.
        const result = await run(
          `UPDATE appointment_charges c JOIN appointments a ON a.id = c.appointment_id
           SET c.prepay_lease_until = NULL, c.prepay_attempt_token = NULL
           WHERE ${leaseFilter} AND c.charge_no = ?`,
          [...leaseParams, charge.charge_no]
        );
        released = result.changes === 1;
      }
    }
    return res.json({ code: 0, data: { released } });
  } catch (error) {
    console.error('Release appointment payment error:', error);
    return res.status(502).json({ code: 502, message: '暂时无法核对微信支付状态，请稍后重试' });
  }
});

// 13.6 Confirm Appointment Payment (POST)
app.post('/api/v1/appointments/:id/confirm-pay', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    const appt = await get(
      `SELECT a.* FROM appointments a WHERE a.id = ? AND a.user_id = ?`,
      [id, req.user.id]
    );
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约不存在' });
    }
    if (appt.status !== 'pending_payment') {
      await transaction(async conn => {
        const [[current]] = await conn.execute('SELECT * FROM appointments WHERE id=? FOR UPDATE', [id]);
        if (['cancelled', 'refunding', 'refunded', 'no_show'].includes(current.status)) throw businessError('预约已结束，请核对付款及退款状态', 409);
        await assertAppointmentFeesPaid(conn, current);
      });
      return res.json({ code: 0, message: '预约支付状态已同步' });
    }

    const charge = await get("SELECT * FROM appointment_charges WHERE appointment_id=? AND status='pending' AND payment_method='wechat' ORDER BY id DESC LIMIT 1", [id]);
    const current = charge ? await queryJsapiOrderIfExists(charge.charge_no) : null;
    if (current?.trade_state === 'SUCCESS') {
      const paid = await settleOnlineCharge(current);
      if (paid.status !== 'paid') throw businessError('预约状态已变化，请核对付款及退款状态', 409);
    } else {
      const legacy = appt.appointment_no ? await queryJsapiOrderIfExists(appt.appointment_no) : null;
      if (legacy?.trade_state !== 'SUCCESS') {
        // A callback can settle between the appointment read and the pending-charge lookup.
        const alreadySettled = await transaction(async conn => {
          const [[latest]] = await conn.execute(
            'SELECT * FROM appointments WHERE id=? AND user_id=? FOR UPDATE', [id, req.user.id]
          );
          if (!latest || ['pending_payment', 'cancelled', 'refunding', 'refunded', 'no_show'].includes(latest.status)) return false;
          await assertAppointmentFeesPaid(conn, latest);
          return true;
        });
        if (alreadySettled) return res.json({ code: 0, message: '预约支付状态已同步' });
        throw businessError('微信支付结果尚未确认，请稍后刷新重试', 409);
      }
      const finalized = await transaction(conn => finalizePaidAppointment(conn, appt, req.user.id, legacy));
      if (!finalized) {
        await transaction(async conn => {
          const [[row]] = await conn.execute('SELECT * FROM appointments WHERE id=? FOR UPDATE', [id]);
          if (!row || ['pending_payment', 'cancelled', 'refunding', 'refunded', 'no_show'].includes(row.status)) {
            throw businessError('历史预约付款待核对，请稍后重试', 409);
          }
          await assertAppointmentFeesPaid(conn, row);
        });
      }
    }

    res.json({ code: 0, message: '支付同步成功' });
  } catch (error) {
    console.error('Confirm pay error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '同步支付状态失败' });
  }
});

app.post('/api/v1/appointments/pay-callback', async (req, res) => {
  try {
    const body = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8')) : req.body;
    const resource = body && body.resource;
    if (!resource) {
      return res.status(400).json({ code: 400, message: '缺少支付回调数据' });
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body || {});
    const signatureOk = await verifyWechatPayCallback(req, rawBody);
    if (!signatureOk) {
      return res.status(401).json({ code: 'FAIL', message: '微信支付回调验签失败' });
    }
    const payload = await serviceDecryptWechatPayResource(resource);
    if (payload.trade_state !== 'SUCCESS') {
      return res.json({ code: 'SUCCESS', message: 'ignored' });
    }
    if (/^AC[a-f0-9]{28}$/.test(payload.out_trade_no || '')) {
      await settleOnlineCharge(payload);
      return res.json({ code: 'SUCCESS', message: 'success' });
    }
    const appt = await get(`SELECT * FROM appointments WHERE appointment_no = ?`, [payload.out_trade_no]);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约不存在' });
    }
    await transaction(conn => finalizePaidAppointment(conn, appt, appt.user_id, payload));
    res.json({ code: 'SUCCESS', message: 'success' });
  } catch (error) {
    console.error('Appointment pay callback error:', error);
    res.status(500).json({ code: 500, message: '预约支付回调处理失败' });
  }
});

async function getBackendReferralRetentionDays() {
  const row = await get(`SELECT key_value FROM system_settings WHERE key_name = 'backend_referral_retention_days'`);
  if (!row || row.key_value === '' || row.key_value === null || row.key_value === undefined) return 7;
  const days = Number(row.key_value);
  return Number.isInteger(days) && days >= 0 && days <= 3650 ? days : 7;
}

// 获取预约配置公开信息 API
app.get('/api/v1/settings/booking', async (req, res) => {
  try {
    const requireDepositRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'require_deposit'`);
    const depositAmountRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'deposit_amount'`);
    const cancelLimit = await getBookingCancelLimit();
    const bookingInterval = await getBookingIntervalMinutes();
    const backendReferralRetentionDays = await getBackendReferralRetentionDays();
    const subscribeTemplateMap = await getSubscribeTemplateMap();
    const subscribeTemplateIds = [...new Set(Object.values(subscribeTemplateMap))];

    res.set('Cache-Control', 'no-store').json({
      code: 0,
      data: {
        requireDeposit: requireDepositRow ? requireDepositRow.key_value === 'true' : false,
        depositAmount: depositAmountRow ? parseInt(depositAmountRow.key_value, 10) : 5000,
        bookingInterval,
        backendReferralRetentionDays,
        ...cancelLimit,
        subscribeTemplateIds,
        subscribeTemplateMap
      }
    });
  } catch (error) {
    console.error('Get booking settings error:', error);
    res.status(500).json({ code: 500, message: '获取预约配置失败' });
  }
});

// 14. List Appointments (GET)
app.get('/api/v1/appointments', authenticateWxToken, async (req, res) => {
  let { status } = req.query;
  if (status === 'undefined' || status === 'null' || status === '') {
    status = undefined;
  }
  try {
    await autoUpdateExpiredAppointments();

    let sql = `SELECT a.*, p.name as patient_name, p.relation as patient_relation, u.nickname as account_nickname, a.doctor_name, a.doctor_title, a.doctor_avatar, a.store_name
               FROM appointments a
               JOIN patients p ON a.patient_id = p.id
               LEFT JOIN users u ON p.user_id = u.id
               WHERE (a.user_id = ?`;
    const params = [req.user.id];

    const identityFilter = await getLinkedPatientIdentityFilter(req.user.id, 'p');
    if (identityFilter.conditions.length > 0) {
      sql += ` OR ${identityFilter.conditions.join(' OR ')}`;
      params.push(...identityFilter.params);
    }
    sql += `)`;

    if (status) {
      sql += ` AND a.status = ?`;
      params.push(status);
    }
    sql += ` ORDER BY a.created_at DESC`;

    const list = await query(sql, params);
    const formatted = list.map(row => ({
      id: row.id,
      appointmentNo: row.appointment_no,
      userId: row.user_id.toString(),
      patientId: row.patient_id,
      doctorId: row.doctor_id,
      storeId: row.store_id,
      scheduleId: row.schedule_id,
      appointmentDate: formatDate(row.appointment_date),
      appointmentTime: row.appointment_time,
      type: row.type,
      status: row.status,
      symptomDesc: row.symptom_desc,
      cancelReason: row.cancel_reason,
      createdAt: row.created_at,
      patientName: row.patient_name || (row.patient_relation === 'self' ? (row.account_nickname || '') : ''),
      doctorName: row.doctor_name,
      doctorTitle: row.doctor_title,
      doctorAvatar: publicAvatar(row.doctor_avatar),
      storeName: row.store_name
    }));

    res.json({
      code: 0,
      message: 'success',
      data: formatted
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取预约列表失败' });
  }
});

// 15. Appointment Detail (GET)
app.post('/api/v1/appointments/:id/visit-reminder-authorization', authenticateWxToken, async (req, res) => {
  try {
    const recorded = await recordVisitReminderAuthorization({
      appointmentId: req.params.id, userId: req.user.id, templateId: req.body?.templateId, openid: req.user.openid
    });
    if (!recorded) return res.status(409).json({ code: 409, message: '当前预约无法订阅就诊提醒' });
    res.json({ code: 0 });
  } catch (error) {
    console.error('Record visit reminder authorization failed:', error.message);
    res.status(500).json({ code: 500, message: '保存就诊提醒订阅结果失败' });
  }
});

app.get('/api/v1/appointments/:id', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    await autoUpdateExpiredAppointments();

    let sql = `SELECT a.*, p.name as patient_name, p.relation as patient_relation, u.nickname as account_nickname, d.hospital as doctor_hospital, d.intro as doctor_intro, d.experience_years as doctor_experience_years, d.expertise as doctor_expertise
               FROM appointments a
               JOIN patients p ON a.patient_id = p.id
               LEFT JOIN users u ON p.user_id = u.id
               LEFT JOIN doctors d ON a.doctor_id = d.id
               WHERE a.id = ? AND (a.user_id = ?`;
    const params = [id, req.user.id];

    const identityFilter = await getLinkedPatientIdentityFilter(req.user.id, 'p');
    if (identityFilter.conditions.length > 0) {
      sql += ` OR ${identityFilter.conditions.join(' OR ')}`;
      params.push(...identityFilter.params);
    }
    sql += `)`;

    const row = await get(sql, params);

    if (!row) {
      return res.status(404).json({ code: 404, message: '预约记录不存在' });
    }

    let expertise = [];
    if (row.doctor_expertise) {
      try {
        const parsed = typeof row.doctor_expertise === 'string' ? JSON.parse(row.doctor_expertise) : row.doctor_expertise;
        if (Array.isArray(parsed) && parsed.length > 0) {
          expertise = parsed;
        }
      } catch (e) {
        console.error('Failed to parse expertise JSON:', e);
      }
    }

    if (expertise.length === 0) {
      const spec = String(row.doctor_specialty || row.specialty || '').trim();
      if (spec.includes('睡眠')) {
        expertise = ['睡眠呼吸暂停综合症', '鼾症非手术治疗', '阻鼾器适配', '下颌前移治疗'];
      } else if (spec.includes('耳鼻喉')) {
        expertise = ['鼻内镜诊断', '上气道评估', '过敏性鼻炎与鼾症', '多导睡眠监测'];
      } else if (spec.includes('口腔') || spec.includes('正畸')) {
        expertise = ['口腔矫治器治疗OSAS', '下颌前移量精准控制', '儿童鼾症', '颞下颌关节保护'];
      } else if (spec.includes('心理')) {
        expertise = ['认知行为治疗', '睡眠心理辅导', '心理健康评估', '依从性管理'];
      } else {
        expertise = ['睡眠健康管理', '鼾症物理治疗'];
      }
    }

    const requireDepositRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'require_deposit'`);
    const depositAmountRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'deposit_amount'`);

    const requireDeposit = requireDepositRow ? requireDepositRow.key_value === 'true' : false;
    const depositAmount = depositAmountRow ? parseInt(depositAmountRow.key_value, 10) : 5000;

    const appt = {
      id: row.id,
      appointmentNo: row.appointment_no,
      userId: row.user_id.toString(),
      canSubscribeVisitReminder: String(row.user_id) === String(req.user.id),
      patientId: row.patient_id,
      doctorId: row.doctor_id,
      storeId: row.store_id,
      scheduleId: row.schedule_id,
      appointmentDate: formatDate(row.appointment_date),
      appointmentTime: row.appointment_time,
      type: row.type,
      status: row.status,
      symptomDesc: row.symptom_desc,
      cancelReason: row.cancel_reason,
      createdAt: row.created_at,
      patientName: row.patient_name || (row.patient_relation === 'self' ? (row.account_nickname || '') : ''),
      doctorName: row.doctor_name,
      doctorTitle: row.doctor_title,
      doctorAvatar: publicAvatar(row.doctor_avatar),
      storeName: row.store_name,
      requireDeposit: row.deposit_amount == null ? requireDeposit : Number(row.deposit_amount) > 0,
      depositAmount: row.deposit_amount == null ? depositAmount : Number(row.deposit_amount),
      consultFee: row.consult_fee,
      appointmentCharge: await readAppointmentCharge(row)
    };

    const medicalRecord = await get(
      `SELECT mr.*, d.name as doctor_name, s.name as store_name
       FROM medical_records mr
       JOIN doctors d ON mr.doctor_id = d.id
       JOIN stores s ON mr.store_id = s.id
       WHERE mr.appointment_id = ?`,
      [id]
    );
    const [storeDetail, evaluation, preExam, essAssessment, snoreAssessment] = await Promise.all([
      get(`SELECT id, name, address, latitude, longitude, phone, open_time, close_time, cover_url, image_urls FROM stores WHERE id = ?`, [row.store_id]),
      get(`SELECT id, rating, content, created_at FROM appointment_evaluations WHERE appointment_id = ? AND user_id = ?`, [id, req.user.id]),
      get(`SELECT * FROM appointment_pre_exams WHERE appointment_id = ? AND user_id = ?`, [id, req.user.id]),
      row.ess_assessment_id ? get(`SELECT id, total_score, risk_level, created_at FROM ess_assessments WHERE id = ?`, [row.ess_assessment_id]) : null,
      row.snore_assessment_id ? get(`SELECT id, avg_decibel, peak_decibel, snore_rate, apnea_events, risk_level, created_at FROM snore_assessments WHERE id = ?`, [row.snore_assessment_id]) : null
    ]);

    let treatmentRecord = null;
    if (medicalRecord) {
      // 1. Try to find a device binding that was created at this appointment
      treatmentRecord = await get(
        `SELECT pd.*
         FROM patient_devices pd
         WHERE pd.bind_medical_record_id = ?`,
        [medicalRecord.id]
      );

      // 2. If not found, see if there was a device adjustment on the date of this medical record
      if (!treatmentRecord) {
        const adjustment = await get(
          `SELECT pd.*, da.adjusted_advancement, da.patient_feedback, da.instructions
           FROM patient_devices pd
           JOIN device_adjustments da ON da.patient_device_id = pd.id
           WHERE pd.patient_id = ? AND (DATE(da.adjust_date) = DATE(?) OR da.adjust_date = ?)
           ORDER BY da.id DESC LIMIT 1`,
          [medicalRecord.patient_id, medicalRecord.visit_date, medicalRecord.visit_date]
        );
        if (adjustment) {
          treatmentRecord = {
            id: adjustment.id,
            device_model: adjustment.device_model,
            initial_advancement: adjustment.initial_advancement,
            current_advancement: adjustment.adjusted_advancement, // use the adjusted value from that day!
            next_adjust_date: adjustment.next_adjust_date,
            status: adjustment.status,
            start_date: adjustment.bound_at
          };
        }
      }
    }

    res.json({
      code: 0,
      message: 'success',
      data: {
        appointment: appt,
        doctor: {
          id: row.doctor_id,
          name: row.doctor_name,
          avatarUrl: publicAvatar(row.doctor_avatar),
          title: row.doctor_title,
          specialty: row.doctor_specialty,
          hospital: row.doctor_hospital,
          intro: row.doctor_intro,
          experienceYears: row.doctor_experience_years,
          expertise: expertise
        },
        store: {
          id: row.store_id,
          name: row.store_name,
          address: storeDetail?.address || '',
          latitude: storeDetail?.latitude || null,
          longitude: storeDetail?.longitude || null,
          phone: storeDetail?.phone || '',
          businessHours: storeDetail ? `${String(storeDetail.open_time || '').slice(0, 5)}-${String(storeDetail.close_time || '').slice(0, 5)}` : ''
        },
        preExam: preExam ? {
          height: preExam.height,
          weight: preExam.weight,
          systolicBp: preExam.systolic_bp,
          diastolicBp: preExam.diastolic_bp,
          neckCircumference: preExam.neck_circumference,
          bmi: preExam.bmi
        } : null,
        evaluation: evaluation ? {
          id: evaluation.id,
          rating: Number(evaluation.rating),
          content: evaluation.content || '',
          createdAt: evaluation.created_at
        } : null,
        assessments: {
          ess: essAssessment ? {
            id: essAssessment.id,
            score: essAssessment.total_score,
            riskLevel: essAssessment.risk_level,
            createdAt: essAssessment.created_at
          } : null,
          snore: snoreAssessment ? {
            id: snoreAssessment.id,
            analysisVersion: snoreAssessment.analysis_version || 1,
            avgDecibel: snoreAssessment.avg_decibel,
            peakDecibel: snoreAssessment.peak_decibel,
            snoreRate: snoreAssessment.snore_rate,
            apneaEvents: snoreAssessment.apnea_events,
            riskLevel: snoreAssessment.risk_level,
            createdAt: snoreAssessment.created_at
          } : null
        },
        medicalRecord: medicalRecord ? {
          id: medicalRecord.id,
          diagnosis: medicalRecord.diagnosis,
          prescription: medicalRecord.prescription,
          doctorAdvice: medicalRecord.doctor_advice,
          note: medicalRecord.note,
          visitDate: formatDate(medicalRecord.visit_date),
          doctorName: medicalRecord.doctor_name,
          storeName: medicalRecord.store_name
        } : null,
        treatmentRecord: treatmentRecord ? {
          id: treatmentRecord.id,
          deviceModel: treatmentRecord.device_model || treatmentRecord.deviceModel,
          initialAdvancement: Number(treatmentRecord.initial_advancement || treatmentRecord.initialAdvancement),
          currentAdvancement: Number(treatmentRecord.current_advancement || treatmentRecord.currentAdvancement),
          nextAdjustDate: formatDate(treatmentRecord.next_adjust_date || treatmentRecord.nextAdjustDate),
          status: treatmentRecord.status,
          startDate: formatDate(treatmentRecord.start_date || treatmentRecord.startDate)
        } : null
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取预约详情失败' });
  }
});

app.post('/api/v1/appointments/:id/evaluation', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const rating = Number(req.body?.rating || 0);
  const content = String(req.body?.content || '').trim();
  if (!Number.isFinite(rating) || rating < 1 || rating > 5) {
    return res.status(400).json({ code: 400, message: '请选择1-5分评价' });
  }
  try {
    const appt = await get(`SELECT * FROM appointments WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!appt) return res.status(404).json({ code: 404, message: '预约不存在' });
    if (!['completed', 'arrived'].includes(appt.status)) {
      return res.status(400).json({ code: 400, message: '完成就诊后才能评价' });
    }
    await run(
      `INSERT INTO appointment_evaluations (appointment_id, doctor_id, user_id, rating, content)
       VALUES (?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE rating = VALUES(rating), content = VALUES(content), created_at = CURRENT_TIMESTAMP`,
      [id, appt.doctor_id, req.user.id, rating, content ? escapeHtml(content).slice(0, 500) : null]
    );
    res.json({ code: 0, message: '评价已提交' });
  } catch (error) {
    console.error('Submit appointment evaluation error:', error);
    res.status(500).json({ code: 500, message: '提交评价失败' });
  }
});

app.post('/api/v1/appointments/:id/pre-exam', authenticateWxToken, async (req, res) => {
  res.status(403).json({ code: 403, message: '预检信息由后台签到时填写，小程序端不支持提交' });
});

// 16. Cancel Appointment (POST)
app.post('/api/v1/appointments/:id/cancel', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const { reason } = req.body;
  const reasonClean = reason ? escapeHtml(reason) : '';
  try {
    let sql = `SELECT a.* FROM appointments a JOIN patients p ON a.patient_id = p.id WHERE a.id = ? AND (a.user_id = ?`;
    const params = [id, req.user.id];

    const identityFilter = await getLinkedPatientIdentityFilter(req.user.id, 'p');
    if (identityFilter.conditions.length > 0) {
      sql += ` OR ${identityFilter.conditions.join(' OR ')}`;
      params.push(...identityFilter.params);
    }
    sql += `)`;

    const appt = await get(sql, params);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约不存在' });
    }
    if (!RESCHEDULABLE_STATUSES.has(appt.status)) {
      return res.status(400).json({ code: 400, message: '该预约状态下不支持取消' });
    }

    if (appt.status !== 'pending_payment') {
      const { cancelLimitHours } = await getBookingCancelLimit();
      try {
        const apptDateTime = getAppointmentStartTime(appt.appointment_date, appt.appointment_time);
        const now = getShanghaiNow();
        if (apptDateTime.getTime() - now.getTime() < cancelLimitHours * 60 * 60 * 1000) {
          return res.status(400).json({ code: 400, message: `距离预约时间已不足${cancelLimitHours}小时，不支持取消预约` });
        }
      } catch (err) {
        console.error('解析预约时间失败:', err);
      }
    }

    await transaction(async (conn) => {
      const { current: lockedAppt } = await lockAppointmentChange(conn, appt);
      if (!lockedAppt || lockedAppt.status !== appt.status || String(lockedAppt.schedule_id) !== String(appt.schedule_id)) {
        throw Object.assign(new Error('预约状态已变更，请刷新后重试'), { statusCode: 409 });
      }
      const [[cashierOrder]] = await conn.execute(
        `SELECT id FROM orders WHERE appointment_id=? AND type != 'appointment_deposit'
         AND status NOT IN ('cancelled','refunded') LIMIT 1`, [id]);
      if (cashierOrder) throw businessError('预约存在门店收银订单，请联系门店处理订单后再取消', 409);
      await conn.execute(
        `UPDATE appointments SET status = 'cancelled', cancel_reason = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
        [reasonClean, id]
      );
      await conn.execute(`UPDATE doctor_schedules SET booked_slots = GREATEST(0, booked_slots - 1) WHERE id = ?`, [appt.schedule_id]);
      await queueCancelledChargeRefunds(conn, lockedAppt.id, reasonClean);
      const [[paidOrder]] = await conn.execute(
        `SELECT id, user_id, order_no, pay_amount, shipping_address, wechat_transaction_id FROM orders WHERE appointment_id = ? AND type = 'appointment_deposit' AND status = 'paid' ORDER BY id DESC LIMIT 1 FOR UPDATE`,
        [id]
      );
      if (paidOrder) {
        const address = typeof paidOrder.shipping_address === 'string' ? JSON.parse(paidOrder.shipping_address || '{}') : (paidOrder.shipping_address || {});
        delete address.refund_rejected_at;
        await conn.execute(
          `UPDATE orders SET status = 'refund_pending', shipping_address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
          [JSON.stringify({ ...address, refund_from_status: 'paid', refund_reason: reasonClean, refund_applied_at: formatShanghaiDateTime() }), paidOrder.id]
        );
        await syncUserMembership(paidOrder.user_id, conn);
        await writeNotification(conn, {userId:paidOrder.user_id, title:"预约退款申请已提交", content:`预约 ${appt.appointment_no} 已取消，已支付金额 ¥${(paidOrder.pay_amount / 100).toFixed(2)} 已申请退款，需等待审核及支付渠道确认。`, type:"appointment", businessType:"appointment", businessId:appt.id});
      } else {
        await writeNotification(conn, {userId:req.user.id, title:"预约已取消", content:`预约 ${appt.appointment_no} 已取消。`, type:"appointment", businessType:"appointment", businessId:appt.id});
      }
    });

    // Appointment deposits now follow the same reviewed, provider-confirmed refund flow.

    const updated = await get(`SELECT * FROM appointments WHERE id = ?`, [id]);
    res.json({
      code: 0,
      message: 'success',
      data: updated
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '取消预约失败' });
  }
});

// 17. Reschedule Appointment (POST)
app.post('/api/v1/appointments/:id/reschedule', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const { scheduleId, appointmentDate, appointmentTime } = req.body;

  try {
    if (await rejectOutsideBookingWindow(appointmentDate, res)) return;
    let sql = `SELECT a.* FROM appointments a JOIN patients p ON a.patient_id = p.id WHERE a.id = ? AND (a.user_id = ?`;
    const params = [id, req.user.id];

    const identityFilter = await getLinkedPatientIdentityFilter(req.user.id, 'p');
    if (identityFilter.conditions.length > 0) {
      sql += ` OR ${identityFilter.conditions.join(' OR ')}`;
      params.push(...identityFilter.params);
    }
    sql += `)`;

    const appt = await get(sql, params);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约不存在' });
    }
    if (appt.status === 'completed' || appt.status === 'arrived' || appt.status === 'cancelled' || appt.status === 'no_show') {
      return res.status(400).json({ code: 400, message: '该预约状态下不支持修改就诊时间' });
    }

    // Check if within 2 hours of appointment time
    try {
      const [year, month, day] = formatDate(appt.appointment_date).split('-').map(Number);
      const [hours, minutes] = appt.appointment_time.split('-')[0].trim().split(':').map(Number);
      const apptDateTime = new Date(year, month - 1, day, hours, minutes, 0);
      const now = getShanghaiNow();
      if (apptDateTime.getTime() - now.getTime() < 2 * 60 * 60 * 1000) {
        return res.status(400).json({ code: 400, message: '距离预约时间已不足2小时，不支持修改就诊时间' });
      }
    } catch (err) {
      console.error('解析预约时间失败:', err);
    }

    const newSchedule = await get(`SELECT * FROM doctor_schedules WHERE id = ? AND status = 'available'`, [scheduleId]);
    if (!newSchedule) {
      return res.status(400).json({ code: 400, message: '目标排班时段不存在' });
    }
    const bookingInterval = await getBookingIntervalMinutes();
    if (!buildScheduleSlots(newSchedule, bookingInterval).some(slot => slot.label === appointmentTime)) {
      return res.status(400).json({ code: 400, message: '目标预约时段不符合排班规则' });
    }
    if (formatDate(newSchedule.date) !== appointmentDate) {
      return res.status(400).json({ code: 400, message: '目标预约日期与排班不一致' });
    }
    assertFutureAppointmentTime(appointmentDate, appointmentTime);
    await transaction(async (conn) => {
      const { current, schedules } = await lockAppointmentChange(conn, appt, scheduleId);
      assertFutureAppointmentTime(appointmentDate, appointmentTime);
      const lockedSchedule = schedules.get(Number(scheduleId));
      if (!RESCHEDULABLE_STATUSES.has(current.status)) throw businessError('当前预约状态不支持改约', 409);
      if (!current || current.status !== appt.status || Number(current.schedule_id) !== Number(appt.schedule_id)
        || current.appointment_time !== appt.appointment_time || formatDate(current.appointment_date) !== formatDate(appt.appointment_date)) {
        throw businessError('预约已变更，请刷新后重试', 409);
      }
      if (!lockedSchedule || lockedSchedule.status !== 'available' || formatDate(lockedSchedule.date) !== appointmentDate
        || Number(lockedSchedule.doctor_id) !== Number(current.doctor_id) || Number(lockedSchedule.store_id) !== Number(current.store_id)
        || !buildScheduleSlots(lockedSchedule, bookingInterval).some(slot => slot.label === appointmentTime)) {
        throw businessError('目标排班已变更或不属于当前医生和门店', 400);
      }
      const [[slotCountRow]] = await conn.execute(
        `SELECT COUNT(*) as count FROM appointments
         WHERE schedule_id = ? AND appointment_time = ? AND status IN (${APPOINTMENT_SLOT_STATUSES_SQL}) AND id != ?`,
        [scheduleId, appointmentTime, id]
      );
      if (slotCountRow.count >= lockedSchedule.people_per_slot) throw businessError('目标预约时段已约满', 400);
      if (Number(appt.schedule_id) !== Number(scheduleId)) {
        await conn.execute(`UPDATE doctor_schedules SET booked_slots = GREATEST(0, booked_slots - 1) WHERE id = ?`, [appt.schedule_id]);
        await conn.execute(`UPDATE doctor_schedules SET booked_slots = booked_slots + 1 WHERE id = ?`, [scheduleId]);
      }
      await conn.execute(
        `UPDATE appointments
         SET schedule_id = ?, appointment_date = ?, appointment_time = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [scheduleId, appointmentDate, appointmentTime, id]
      );
      await recordReschedule(conn, current, {
        ...current, schedule_id:scheduleId, appointment_date:appointmentDate, appointment_time:appointmentTime
      }, 'patient', req.user.id);
      await notifyBusiness(conn, 'appointment', id, 'rescheduled', {previous:current});
    });

    const updated = await get(`SELECT * FROM appointments WHERE id = ?`, [id]);
    res.json({
      code: 0,
      message: 'success',
      data: updated
    });
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '改约失败' });
  }
});

// 18. Products (GET)
app.get('/api/v1/product-categories', async (req, res) => {
  try {
    const list = await query('SELECT code, name, sort_order FROM product_categories ORDER BY sort_order ASC, id ASC');
    res.json({
      code: 200,
      data: list.map((item) => ({
        code: item.code,
        name: item.name,
        sortOrder: Number(item.sort_order || 0),
      })),
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取商品分类失败' });
  }
});

app.get('/api/v1/products', async (req, res) => {
  const { category, page, pageSize, lite } = req.query;
  try {
    const params = [];
    let whereSql = `WHERE status = 'on' AND deleted_at IS NULL`;
    const normalizedCategory = String(category || '').trim().toLowerCase() === 'product'
      ? 'accessory'
      : String(category || '').trim().toLowerCase();
    if (normalizedCategory && normalizedCategory !== 'all') {
      whereSql += ` AND category = ?`;
      params.push(normalizedCategory);
    }
    const isLite = lite === '1' || lite === 'true';
    const hasPagination = page !== undefined || pageSize !== undefined;
    const selectColumns = isLite
      ? 'id, name, category, image_url, price, original_price, stock, sales_count'
      : '*';

    let sql = `SELECT ${selectColumns} FROM products ${whereSql} ORDER BY id DESC`;
    let total = 0;
    let resolvedPage = 1;
    let resolvedPageSize = 0;

    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '20'), 10) || 20));
      const countRow = await get(`SELECT COUNT(*) AS total FROM products ${whereSql}`, params);
      total = Number(countRow?.total || 0);
      const offset = (resolvedPage - 1) * resolvedPageSize;
      sql += ` LIMIT ${resolvedPageSize} OFFSET ${offset}`;
    }

    const list = await query(sql, params);
    const formatted = list.map(p => {
      const base = {
        id: p.id,
        name: p.name,
        category: p.category,
        imageUrl: p.image_url,
        price: p.price,
        originalPrice: p.original_price,
        stock: p.stock,
        salesCount: p.sales_count
      };
      if (!isLite) {
        base.galleryUrls = typeof p.gallery_urls === 'string' ? JSON.parse(p.gallery_urls) : p.gallery_urls;
        base.description = p.description;
      }
      return base;
    });

    if (!hasPagination) {
      total = formatted.length;
    }

    res.json({
      code: 0,
      message: 'success',
      data: {
        list: formatted,
        total,
        ...(hasPagination ? {
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + formatted.length < total
        } : {})
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取商品列表失败' });
  }
});

app.get('/api/v1/user/coupons', authenticateWxToken, async (req, res) => {
  const { status = 'active', minAmount } = req.query;
  try {
    const params = [req.user.id];
    let sql = `
      SELECT uc.id, uc.status, uc.used_at, uc.created_at,
             c.title, c.type, c.value, c.min_spend, c.valid_start, c.valid_end
      FROM user_coupons uc
      JOIN coupons c ON uc.coupon_id = c.id
      WHERE uc.user_id = ?
        AND c.status = 'active'
        AND (c.valid_start IS NULL OR c.valid_start <= CURDATE())
        AND (c.valid_end IS NULL OR c.valid_end >= CURDATE())
    `;
    if (status && status !== 'all') {
      sql += ` AND uc.status = ?`;
      params.push(status);
    }
    if (minAmount) {
      sql += ` AND c.min_spend <= ?`;
      params.push(Number(minAmount));
    }
    sql += ` ORDER BY c.value DESC, uc.created_at DESC`;
    const list = await query(sql, params);
    res.json({
      code: 0,
      message: 'success',
      data: {
        list: list.map(coupon => ({
          id: coupon.id.toString(),
          title: coupon.title,
          type: coupon.type,
          value: Number(coupon.value || 0),
          minSpend: Number(coupon.min_spend || 0),
          status: coupon.status,
          validStart: coupon.valid_start,
          validEnd: coupon.valid_end
        }))
      }
    });
  } catch (error) {
    console.error('Get user coupons error:', error);
    res.status(500).json({ code: 500, message: '获取优惠券失败' });
  }
});

// 18.4 Available Coupons (GET)
app.get('/api/v1/user/coupons/available', authenticateWxToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT * FROM coupons
       WHERE status = 'active'
         AND (valid_start IS NULL OR valid_start <= CURDATE())
         AND (valid_end IS NULL OR valid_end >= CURDATE())`
    );
    res.json({
      code: 0,
      message: 'success',
      data: {
        list: list.map(c => ({
          id: c.id.toString(),
          title: c.title,
          type: c.type,
          value: Number(c.value || 0),
          minSpend: Number(c.min_spend || 0),
          pointsCost: Math.max(1, Math.floor(Number(c.value || 0) / 10)),
          validStart: c.valid_start,
          validEnd: c.valid_end
        }))
      }
    });
  } catch (error) {
    console.error('Get available coupons error:', error);
    res.status(500).json({ code: 500, message: '获取可兑换优惠券失败' });
  }
});

// 18.5 Redeem Coupon (POST)
app.post('/api/v1/user/coupons/redeem', authenticateWxToken, async (req, res) => {
  const { couponId } = req.body;
  if (!couponId) {
    return res.status(400).json({ code: 400, message: '请选择要兑换的优惠券' });
  }
  try {
    const coupon = await get(`SELECT * FROM coupons WHERE id = ? AND status = 'active'`, [couponId]);
    if (!coupon) {
      return res.status(404).json({ code: 404, message: '该优惠券不存在或已下架' });
    }

    // Points cost is value / 10 (e.g. 50 RMB cash coupon costs 500 points)
    const pointsCost = Math.max(1, Math.floor(Number(coupon.value || 0) / 10));

    const user = await get(`SELECT points FROM users WHERE id = ?`, [req.user.id]);
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }

    if (user.points < pointsCost) {
      return res.status(400).json({ code: 400, message: `积分不足，兑换该券需要 ${pointsCost} 积分，当前仅剩 ${user.points} 积分` });
    }

    // Perform redemption transaction
    await transaction(async (conn) => {
      await conn.execute(`UPDATE users SET points = points - ? WHERE id = ?`, [pointsCost, req.user.id]);
      await conn.execute(
        `INSERT INTO user_coupons (user_id, coupon_id, status)
         VALUES (?, ?, 'active')`,
        [req.user.id, coupon.id]
      );
      await conn.execute(
        `INSERT INTO points_logs (user_id, points, type, description)
         VALUES (?, ?, 'redeem_coupon', ?)`,
        [req.user.id, -pointsCost, `积分兑换代金券：${coupon.title}`]
      );
    });

    res.json({
      code: 0,
      message: '兑换成功',
      data: {
        pointsCost,
        remainingPoints: user.points - pointsCost
      }
    });
  } catch (error) {
    console.error('Redeem coupon error:', error);
    res.status(500).json({ code: 500, message: '积分兑换失败，请稍后重试' });
  }
});

// 19. Product Detail (GET)
app.get('/api/v1/products/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const p = await get(`SELECT * FROM products WHERE id = ? AND status = 'on' AND deleted_at IS NULL`, [id]);
    if (!p) {
      return res.status(404).json({ code: 404, message: '商品不存在' });
    }
    const formatted = {
      id: p.id,
      name: p.name,
      category: p.category,
      imageUrl: p.image_url,
      galleryUrls: typeof p.gallery_urls === 'string' ? JSON.parse(p.gallery_urls) : p.gallery_urls,
      price: p.price,
      originalPrice: p.original_price,
      description: p.description,
      stock: p.stock,
      salesCount: p.sales_count
    };
    res.json({
      code: 0,
      message: 'success',
      data: formatted
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取商品详情失败' });
  }
});

// 20. Medical Records (GET)
app.get('/api/v1/user/medical-records', authenticateWxToken, async (req, res) => {
  try {
    const accessiblePatientIds = await getAccessiblePatientIdsForUser(req.user.id);
    if (!accessiblePatientIds.length) {
      return res.json({ code: 0, message: 'success', data: { list: [], total: 0 } });
    }
    const selectedPatientId = req.query.patientId ? String(req.query.patientId) : '';
    const scopedPatientIds = selectedPatientId
      ? accessiblePatientIds.filter((item) => String(item) === selectedPatientId)
      : accessiblePatientIds;
    if (!scopedPatientIds.length) {
      return res.json({ code: 0, message: 'success', data: { list: [], total: 0 } });
    }
    const placeholders = buildSqlPlaceholders(scopedPatientIds);
    const { page, pageSize } = req.query;
    const hasPagination = page !== undefined || pageSize !== undefined;
    let total = 0;
    let resolvedPage = 1;
    let resolvedPageSize = 0;
    let limitSql = '';
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '20'), 10) || 20));
      const countRow = await get(
        `SELECT COUNT(*) AS total FROM medical_records mr WHERE mr.patient_id IN (${placeholders})`,
        scopedPatientIds
      );
      total = Number(countRow?.total || 0);
      limitSql = `LIMIT ${resolvedPageSize} OFFSET ${(resolvedPage - 1) * resolvedPageSize}`;
    }
    const list = await query(
      `SELECT mr.*, p.name as patient_name, p.relation as patient_relation, u.nickname as account_nickname, d.name as doctor_name, s.name as store_name
       FROM medical_records mr
       JOIN patients p ON mr.patient_id = p.id
       LEFT JOIN users u ON p.user_id = u.id
       JOIN doctors d ON mr.doctor_id = d.id
       JOIN stores s ON mr.store_id = s.id
       WHERE mr.patient_id IN (${placeholders})
       ORDER BY mr.visit_date DESC
       ${limitSql}`,
      scopedPatientIds
    );

    const formatted = list.map(mr => ({
      id: mr.id,
      patientId: mr.patient_id,
      patientName: mr.patient_name || (mr.patient_relation === 'self' ? (mr.account_nickname || '') : ''),
      doctorId: mr.doctor_id,
      doctorName: mr.doctor_name,
      storeId: mr.store_id,
      storeName: mr.store_name,
      hospital: mr.store_name,
      visitDate: mr.visit_date,
      type: mr.type || 'first',
      diagnosis: mr.diagnosis,
      prescription: mr.prescription,
      doctorAdvice: mr.doctor_advice,
      note: mr.note,
      attachments: typeof mr.attachments === 'string' ? JSON.parse(mr.attachments) : (mr.attachments || [])
    }));

    res.json({
      code: 0,
      message: 'success',
      data: {
        list: formatted,
        total: hasPagination ? total : formatted.length,
        ...(hasPagination ? {
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + formatted.length < total
        } : {})
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取病历记录失败' });
  }
});

function extractMultipartFileBuffer(bodyBuffer, contentType) {
  const contentTypeText = String(contentType || '');
  const boundaryMatch = contentTypeText.match(/boundary=([^;]+)/i);
  if (!boundaryMatch || !boundaryMatch[1] || !Buffer.isBuffer(bodyBuffer)) {
    return null;
  }

  const boundary = `--${boundaryMatch[1]}`;
  const rawText = bodyBuffer.toString('latin1');
  const firstBoundaryIndex = rawText.indexOf(boundary);
  if (firstBoundaryIndex < 0) {
    return null;
  }

  const headerStart = rawText.indexOf('\r\n', firstBoundaryIndex);
  const dataStartMarker = '\r\n\r\n';
  const dataStart = rawText.indexOf(dataStartMarker, headerStart);
  if (dataStart < 0) {
    return null;
  }

  const fileStart = dataStart + dataStartMarker.length;
  const fileEnd = rawText.indexOf(`\r\n${boundary}`, fileStart);
  if (fileEnd < 0) {
    return null;
  }

  return Buffer.from(rawText.slice(fileStart, fileEnd), 'latin1');
}

// 20.1 Upload File (POST)
app.post('/api/v1/user/upload', authenticateWxToken, express.raw({ type: () => true, limit: '10mb' }), async (req, res) => {
  try {
    const rawExt = (req.query.ext || 'jpg').replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
    const whitelist = ['jpg', 'jpeg', 'png', 'gif', 'pdf', 'mp3', 'm4a', 'wav', 'aac', 'pcm', 'mp4'];
    const ext = whitelist.includes(rawExt) ? rawExt : 'jpg';
    const contentType = String(req.headers['content-type'] || '');
    const fileBuffer = contentType.toLowerCase().includes('multipart/form-data')
      ? extractMultipartFileBuffer(req.body, contentType)
      : (Buffer.isBuffer(req.body) ? req.body : null);

    if (!fileBuffer || !fileBuffer.length) {
      return res.status(400).json({ code: 400, message: '上传文件内容为空' });
    }

    if (['jpg', 'jpeg', 'png', 'gif'].includes(ext)) {
      const imageDecision = await checkWechatImage({
        buffer: fileBuffer,
        filename: `upload.${ext}`,
        ext,
      });
      if (imageDecision === 'too_large') {
        return res.status(400).json({ code: 400, message: '图片大小不能超过 1MB，请压缩后重试' });
      }
      if (rejectUncheckedContent(res, imageDecision)) return;
    }

    const isAvatarUpload = String(req.query.purpose || '').trim().toLowerCase() === 'avatar'
      && ['jpg', 'jpeg', 'png', 'gif'].includes(ext);
    const filename = `${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`;
    const uploadDir = isAvatarUpload ? './uploads/avatars' : './uploads/medical-attachments';
    if (!fs.existsSync(uploadDir)) {
      fs.mkdirSync(uploadDir, { recursive: true });
    }
    fs.writeFileSync(`${uploadDir}/${filename}`, fileBuffer);
    const fileUrl = `${isAvatarUpload ? '/uploads/avatars' : '/uploads/medical-attachments'}/${filename}`;
    if (!isAvatarUpload) {
      await registerPrivateUpload(fileUrl, req.user);
    }
    res.json({
      code: 0,
      message: '上传成功',
      data: { url: fileUrl }
    });
  } catch (err) {
    console.error('Upload error:', err);
    res.status(500).json({ code: 500, message: '上传文件失败' });
  }
});

// 20.2 Add Medical Attachment (POST)
app.post('/api/v1/user/medical-records/:id/attachments', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const url = privateUploadPath(req.body.url);
  if (!url) {
    return res.status(400).json({ code: 400, message: '附件地址不能为空' });
  }
  try {
    if (!await canReadPrivateUpload(url, req.user)) return res.status(403).json({ code: 403, message: '无权使用此附件' });
    const accessiblePatientIds = await getAccessiblePatientIdsForUser(req.user.id);
    if (!accessiblePatientIds.length) {
      return res.status(404).json({ code: 404, message: '该病历不存在或无权操作' });
    }
    const placeholders = buildSqlPlaceholders(accessiblePatientIds);
    // Check ownership of the medical record
    const mrCheck = await get(
      `SELECT mr.id FROM medical_records mr
       JOIN patients p ON mr.patient_id = p.id
       WHERE mr.id = ? AND mr.patient_id IN (${placeholders})`,
      [id, ...accessiblePatientIds]
    );
    if (!mrCheck) {
      return res.status(404).json({ code: 404, message: '该病历不存在或无权操作' });
    }

    let finalAttachments = [];
    await transaction(async (conn) => {
      const [mrRows] = await conn.execute(
        `SELECT attachments FROM medical_records WHERE id = ? FOR UPDATE`,
        [id]
      );
      const mr = mrRows && mrRows[0];
      if (mr && mr.attachments) {
        try {
          finalAttachments = typeof mr.attachments === 'string' ? JSON.parse(mr.attachments) : mr.attachments;
        } catch (e) {
          finalAttachments = [];
        }
      }
      if (!Array.isArray(finalAttachments)) {
        finalAttachments = [];
      }
      finalAttachments.push(url);

      await conn.execute(
        `UPDATE medical_records SET attachments = ? WHERE id = ?`,
        [JSON.stringify(finalAttachments), id]
      );
    });

    res.json({
      code: 0,
      message: '添加报告附件成功',
      data: { attachments: finalAttachments }
    });
  } catch (error) {
    console.error('Add medical attachment error:', error);
    res.status(500).json({ code: 500, message: '保存报告附件失败' });
  }
});

app.get('/api/v1/treatment/records', authenticateWxToken, async (req, res) => {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    if (!patient || !scope.patientIds.length) {
      return res.json({ code: 0, message: 'success', data: { list: [], total: 0 } });
    }
    const placeholders = buildSqlPlaceholders(scope.patientIds);
    const rawRecords = await query(
      `SELECT pd.*, d.name as doctor_name
       FROM patient_devices pd
       LEFT JOIN doctors d ON pd.bind_doctor_id = d.id
       WHERE pd.patient_id IN (${placeholders})
       ORDER BY FIELD(pd.status, 'active', 'inactive', 'replaced'), pd.bound_at DESC, pd.id DESC`,
      scope.patientIds
    );
    const records = rawRecords.filter((record) => !isPlaceholderTreatmentRecord(record));
    res.json({
      code: 0,
      message: 'success',
      data: {
        list: records.map(record => ({
          id: record.id.toString(),
          patientId: patient.id.toString(),
          patientName: patient.name,
          doctorName: record.doctor_name || '',
          deviceModel: record.device_name_snapshot || record.device_model,
          adjustmentValue: Number(record.current_advancement || 0),
          startDate: formatDate(record.bound_at || record.created_at),
          nextAdjustDate: record.next_adjust_date ? formatDate(record.next_adjust_date) : '',
          status: record.status
        })),
        total: records.length
      }
    });
  } catch (error) {
    console.error('Get treatment records error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '获取治疗记录失败' });
  }
});

// 21.01 WeChat Client Treatment Adjustments (GET)
app.get('/api/v1/treatment/adjustments', authenticateWxToken, async (req, res) => {
  try {
    const patient = await resolveUserPatient(req);
    if (!patient) {
      return res.status(400).json({ code: 400, message: '未找到就诊人档案' });
    }
    const patientDevice = await resolvePatientDeviceForPatient(patient, req.query.treatmentId);
    if (!patientDevice || isPlaceholderTreatmentRecord(patientDevice)) {
      return res.json({ code: 0, data: [] });
    }
    const adjustments = await query(
      `SELECT da.*, COALESCE(da.operator_name_snapshot,d.name) as doctor_name
       FROM device_adjustments da
       LEFT JOIN doctors d ON da.operator_id = d.id
       WHERE da.patient_device_id = ?
       ORDER BY da.adjust_date DESC`,
      [patientDevice.id]
    );
    const formatted = adjustments.map(a => ({
      id: a.id.toString(),
      date: formatDate(a.adjust_date),
      value: Number(a.adjusted_advancement),
      note: a.instructions || '',
      doctor: a.doctor_name || '',
      feedback: a.patient_feedback || '',
      comfort: a.patient_feedback && /^\d+$/.test(String(a.patient_feedback)) ? parseInt(a.patient_feedback, 10) : 0
    }));
    res.json({ code: 0, message: 'success', data: formatted });
  } catch (error) {
    console.error('Get adjustments error:', error);
    res.status(500).json({ code: 500, message: '获取调整历史失败' });
  }
});

// 21.02 WeChat Client Sleep Report (GET)
app.get('/api/v1/treatment/sleep-report', authenticateWxToken, async (req, res) => {
  const { range } = req.query; // 'week' or 'month'
  const limitDays = range === 'month' ? 30 : 7;

  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    if (!patient || !scope.patientIds.length) {
      return res.status(400).json({ code: 400, message: '未找到就诊人档案' });
    }
    const safeLimitDays = limitDays === 30 ? 30 : 7;
    const wearResult = await getMiniProgramWearingLogsForPatientScope(scope, { limit: safeLimitDays, treatmentId: req.query.treatmentId });
    const logs = (wearResult?.logs || []).filter(log => Number(log.wear_duration) > 0);

    let totalDuration = 0;
    let totalPainScore = 0;
    let totalAhi = 0;
    let ahiCount = 0;
    let wearCount = 0;
    let trend = [];

    const dateList = [];
    const t = new Date();
    for (let i = limitDays - 1; i >= 0; i--) {
      const u = new Date(t);
      u.setDate(t.getDate() - i);
      const dateStr = formatDate(u);

      const log = logs.find(l => formatDate(l.date) === dateStr);
      let dayScore = 0;
      if (log) {
        const ahiPenalty = log.ahi_index !== null && log.ahi_index !== undefined
          ? Math.max(0, 100 - Number(log.ahi_index || 0) * 4)
          : 100;
        const painScore = resolveLogPainScore(log);
        const painComfortScore = Math.max(0, 100 - painScore * 10);
        dayScore = Math.min(100, Math.round((Number(log.wear_duration || 0) / 8) * 100 * 0.45 + painComfortScore * 0.25 + ahiPenalty * 0.3));
        totalDuration += Number(log.wear_duration || 0);
        totalPainScore += painScore;
        if (log.ahi_index !== null && log.ahi_index !== undefined) {
          totalAhi += Number(log.ahi_index || 0);
          ahiCount++;
        }
        wearCount++;
      } else {
        dayScore = 0;
      }
      trend.push({
        date: `${u.getMonth() + 1}/${u.getDate()}`,
        score: dayScore,
        comfort: log ? Number(log.comfort || 0) : 0,
        painScore: log ? resolveLogPainScore(log) : 0
      });
    }

    const compliance = Math.round((wearCount / limitDays) * 100);
    const weekAvg = wearCount > 0 ? Number((totalDuration / wearCount).toFixed(1)) : 0;
    const avgPainScore = wearCount > 0 ? Number((totalPainScore / wearCount).toFixed(1)) : 0;
    const avgComfort = wearCount > 0 ? Number(Math.max(1, 5 - avgPainScore * 0.4).toFixed(1)) : 0;
    const avgAhi = ahiCount > 0 ? Number((totalAhi / ahiCount).toFixed(1)) : null;

    let streak = 0;
    for (let i = 0; i < limitDays; i++) {
      const checkDate = new Date(t);
      checkDate.setDate(t.getDate() - i);
      const checkDateStr = formatDate(checkDate);
      const found = logs.some(l => formatDate(l.date) === checkDateStr);
      if (found) {
        streak++;
      } else if (i > 0) {
        break;
      }
    }
    const score = wearCount > 0
      ? Math.min(100, Math.round(0.35 * compliance + (weekAvg / 8) * 100 * 0.35 + Math.max(0, 100 - avgPainScore * 10) * 0.2 + (avgAhi === null ? 100 : Math.max(0, 100 - avgAhi * 4)) * 0.1))
      : 0;
    const betterThan = wearCount > 0 ? Math.min(95, Math.max(5, Math.round(score * 0.82))) : 0;
    const assessmentPlaceholders = buildSqlPlaceholders(scope.patientIds);
    const [latestEss, latestSnore] = await Promise.all([
      get(
        `SELECT total_score, risk_level, created_at
         FROM ess_assessments
         WHERE patient_id IN (${assessmentPlaceholders})
         ORDER BY created_at DESC LIMIT 1`,
        scope.patientIds
      ),
      get(
        `SELECT avg_decibel, apnea_events, risk_level, created_at
         FROM snore_assessments
         WHERE patient_id IN (${assessmentPlaceholders})
         ORDER BY created_at DESC LIMIT 1`,
        scope.patientIds
      )
    ]);
    const platformWindowDays = Math.max(limitDays - 1, 0);
    const platformStats = await get(
      `SELECT
         AVG(wear_duration) as avg_duration,
         SUM(CASE WHEN wear_duration > 0 THEN 1 ELSE 0 END) / COUNT(*) * 100 as avg_compliance
       FROM wearing_logs
       WHERE source = 'mini_program_checkin'
         AND date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)`,
      [platformWindowDays]
    );

    res.json({
      code: 0,
      message: 'success',
      data: {
        hasData: wearCount > 0,
        compliance,
        weekAvg,
        avgComfort,
        avgPainScore,
        streak,
        score,
        betterThan,
        platformAvgDuration: platformStats && platformStats.avg_duration !== null ? Number(Number(platformStats.avg_duration).toFixed(1)) : 0,
        platformAvgCompliance: platformStats && platformStats.avg_compliance !== null ? Math.round(Number(platformStats.avg_compliance)) : 0,
        avgAhi,
        latestEss: latestEss ? {
          score: latestEss.total_score,
          riskLevel: latestEss.risk_level,
          createdAt: latestEss.created_at
        } : null,
        latestSnore: latestSnore ? {
          avgDecibel: latestSnore.avg_decibel,
          apneaEvents: latestSnore.apnea_events,
          riskLevel: latestSnore.risk_level,
          createdAt: latestSnore.created_at
        } : null,
        trend
      }
    });
  } catch (error) {
    console.error('Get sleep report error:', error);
    res.status(500).json({ code: 500, message: '获取睡眠报告失败' });
  }
});

// 21. Active Treatment Record (GET)
async function sendTreatmentRecord(req, res, explicitTreatmentId = null) {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    if (!patient || !scope.patientIds.length) {
      return res.json({
        code: 0,
        message: '暂无就诊人档案',
        data: null
      });
    }
    const treatmentId = explicitTreatmentId || req.query.treatmentId;
    const patientDevice = await resolvePatientDeviceForPatient(patient, treatmentId);
    let tr = null;
    if (patientDevice && !isPlaceholderTreatmentRecord(patientDevice)) {
      tr = await get(
        `SELECT pd.*,
                mr.diagnosis,
                mr.doctor_advice,
                d.name as doctor_name,
                tr.created_at as treatment_created_at
         FROM patient_devices pd
         LEFT JOIN treatment_records tr ON tr.id = pd.bind_treatment_record_id
         LEFT JOIN medical_records mr ON mr.id = pd.bind_medical_record_id
         LEFT JOIN doctors d ON d.id = pd.bind_doctor_id
         WHERE pd.id = ?
         LIMIT 1`,
        [patientDevice.id]
      );
    }

    if (!tr) {
      return res.json({
        code: 0,
        message: '暂无治疗记录',
        data: null
      });
    }

    const adjustments = await query(
      `SELECT * FROM device_adjustments WHERE patient_device_id = ? ORDER BY adjust_date DESC, id DESC`,
      [tr.id]
    );

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: tr.id.toString(),
        patientId: tr.patient_id.toString(),
        patientName: patient.name,
        appointmentId: tr.bind_medical_record_id ? tr.bind_medical_record_id.toString() : '',
        doctorId: tr.bind_doctor_id ? tr.bind_doctor_id.toString() : '',
        doctorName: tr.doctor_name || '',
        isPlaceholderRecord: false,
        isRealTreatmentRecord: true,
        diagnosis: tr.diagnosis || '',
        treatmentPlan: `下颌前移式阻鼾器治疗，初始前移量${tr.initial_advancement}mm，当前前移量${tr.current_advancement}mm`,
        deviceModel: tr.device_model,
        deviceProductId: tr.device_product_id ? tr.device_product_id.toString() : '',
        device: tr.device_product_id ? {
          id: tr.device_product_id.toString(),
          name: tr.device_name_snapshot || tr.device_model,
          imageUrl: tr.device_image_snapshot || '',
          price: Number(tr.device_price_snapshot || 0),
          description: tr.device_description_snapshot || '',
          status: 'bound'
        } : null,
        adjustmentValue: Number(tr.current_advancement),
        nextAdjustDate: tr.next_adjust_date ? formatDate(tr.next_adjust_date) : '',
        doctorAdvice: tr.doctor_advice || '',
        followupDate: tr.next_adjust_date ? formatDate(tr.next_adjust_date) : '',
        createdAt: tr.created_at || tr.treatment_created_at,
        startDate: formatDate(tr.bound_at || tr.created_at || tr.treatment_created_at),
        status: tr.status,
        phases: buildTreatmentPhases(tr, adjustments)
      }
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '获取治疗记录失败' });
  }
}

app.get('/api/v1/treatment/record', authenticateWxToken, async (req, res) => {
  return sendTreatmentRecord(req, res);
});

app.get('/api/v1/treatment/records/:id', authenticateWxToken, async (req, res) => {
  return sendTreatmentRecord(req, res, req.params.id);
});

app.get('/api/v1/treatment/device', authenticateWxToken, async (req, res) => {
  return sendTreatmentRecord(req, res);
});

function mapComfortToPainScore(comfort) {
  const value = Number(comfort || 0);
  if (value >= 5) return 0;
  if (value === 4) return 2;
  if (value === 3) return 4;
  if (value === 2) return 6;
  if (value === 1) return 8;
  return 0;
}

function mapPainScoreToComfort(score) {
  const value = Number(score || 0);
  if (value <= 0) return 5;
  if (value <= 2) return 4;
  if (value <= 4) return 3;
  if (value <= 7) return 2;
  return 1;
}

function normalizePainScore(value, fallbackComfort = 3) {
  if (value === undefined || value === null || value === '') {
    return mapComfortToPainScore(fallbackComfort);
  }
  const numberValue = Number(value);
  if (!Number.isInteger(numberValue) || numberValue < 0 || numberValue > 10) {
    const err = new Error('疼痛评分必须在0至10之间');
    err.statusCode = 400;
    throw err;
  }
  return numberValue;
}

function parsePainLocations(value) {
  if (value === undefined || value === null || value === '') {
    return [];
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 20);
  }
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value);
      if (Array.isArray(parsed)) {
        return parsed.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 20);
      }
    } catch (error) {}
    return value.split(/[、,，]/).map((item) => item.trim()).filter(Boolean).slice(0, 20);
  }
  return [];
}

function parseJsonArray(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
}

function resolveLogPainScore(log) {
  if (log && log.pain_score !== undefined && log.pain_score !== null) {
    return Number(log.pain_score);
  }
  return mapComfortToPainScore(log && log.comfort);
}

// 21.1 WeChat Client Wearing Records (GET)
app.get('/api/v1/treatment/wearing-records', authenticateWxToken, async (req, res) => {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    if (!patient || !scope.patientIds.length) {
      return res.json({ code: 0, message: 'success', data: [] });
    }
    const wearResult = await getMiniProgramWearingLogsForPatientScope(scope, { treatmentId: req.query.treatmentId });
    const logs = wearResult?.logs || [];
    const formatTime = (d) => {
      if (!d) return '';
      const date = new Date(d);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const r = String(date.getDate()).padStart(2, '0');
      return `${y}-${m}-${r}`;
    };
    res.json({
      code: 0,
      message: 'success',
      data: logs.map(log => ({
        id: log.id.toString(),
        patientId: patient.id.toString(),
        date: formatTime(log.date),
        wearDuration: Number(log.wear_duration),
        comfort: log.comfort || 3,
        painScore: resolveLogPainScore(log),
        painLocations: parseJsonArray(log.pain_locations),
        note: log.note || '',
        createdAt: log.created_at
      }))
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取佩戴记录失败' });
  }
});

// 21.2 WeChat Client Wearing Summary (GET)
app.get('/api/v1/treatment/wearing-summary', authenticateWxToken, async (req, res) => {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    const defaultSummary = {
      totalDays: 0,
      wornDays: 0,
      compliance: 0,
      monthCompliance: 0,
      weekCompliance: 0,
      avgDuration: 0,
      avgComfort: 0,
      avgPainScore: 0,
      streak: 0,
      weekWorn: 0,
      weekAvg: 0
    };
    if (!patient || !scope.patientIds.length) {
      return res.json({ code: 0, message: 'success', data: defaultSummary });
    }
    const wearResult = await getMiniProgramWearingLogsForPatientScope(scope, { treatmentId: req.query.treatmentId });
    const logs = (wearResult?.logs || []).reverse();
    if (logs.length === 0) {
      return res.json({ code: 0, message: 'success', data: defaultSummary });
    }

    const logMap = {};
    logs.forEach((log) => {
      const dateKey = formatDate(log.date);
      if (dateKey) {
        logMap[dateKey] = log;
      }
    });

    const today = new Date();
    const recent30 = [];
    const recent7 = [];
    for (let i = 29; i >= 0; i -= 1) {
      const currentDate = new Date(today);
      currentDate.setDate(today.getDate() - i);
      const dateKey = formatDate(currentDate);
      recent30.push(logMap[dateKey] || null);
      if (i < 7) {
        recent7.push(logMap[dateKey] || null);
      }
    }

    const worn30Logs = recent30.filter((log) => log && Number(log.wear_duration) > 0);
    const totalDays = 30;
    const wornDays = worn30Logs.length;
    const compliance = Math.round((wornDays / totalDays) * 100);
    const avgDuration = worn30Logs.length > 0
      ? Math.round((worn30Logs.reduce((acc, log) => acc + Number(log.wear_duration || 0), 0) / worn30Logs.length) * 10) / 10
      : 0;
    const avgComfort = worn30Logs.length > 0
      ? Math.round((worn30Logs.reduce((acc, log) => acc + Number(log.comfort || 3), 0) / worn30Logs.length) * 10) / 10
      : 0;
    const avgPainScore = worn30Logs.length > 0
      ? Math.round((worn30Logs.reduce((acc, log) => acc + resolveLogPainScore(log), 0) / worn30Logs.length) * 10) / 10
      : 0;

    let streak = 0;
    for (let i = 0; i < 30; i += 1) {
      const currentDate = new Date(today);
      currentDate.setDate(today.getDate() - i);
      const dateKey = formatDate(currentDate);
      const log = logMap[dateKey];
      if (log && Number(log.wear_duration) > 0) {
        streak++;
      } else {
        break;
      }
    }

    const weekWornLogs = recent7.filter((log) => log && Number(log.wear_duration) > 0);
    const weekWorn = weekWornLogs.length;
    const weekCompliance = Math.round((weekWorn / 7) * 100);
    const weekAvg = weekWorn > 0
      ? Math.round((weekWornLogs.reduce((acc, log) => acc + Number(log.wear_duration || 0), 0) / weekWorn) * 10) / 10
      : 0;

    res.json({
      code: 0,
      message: 'success',
      data: {
        totalDays,
        wornDays,
        compliance,
        monthCompliance: compliance,
        weekCompliance,
        avgDuration,
        avgComfort,
        avgPainScore,
        streak,
        weekWorn,
        weekAvg
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取佩戴汇总失败' });
  }
});

// 21.3 WeChat Client Treatment Timeline (GET)
app.get('/api/v1/treatment/timeline', authenticateWxToken, async (req, res) => {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    if (!patient || !scope.patientIds.length) {
      return res.json({ code: 0, message: 'success', data: [] });
    }
    const treatment = await resolveTreatmentForPatient(patient, req.query.treatmentId);
    const hasRealTreatment = Boolean(treatment && !isPlaceholderTreatmentRecord(treatment));

    const formatTime = (d) => {
      if (!d) return '';
      const date = new Date(d);
      if (Number.isNaN(date.getTime())) return String(d).slice(0, 10);
      const y = date.getFullYear();
      const m = String(date.getMonth() + 1).padStart(2, '0');
      const r = String(date.getDate()).padStart(2, '0');
      return `${y}-${m}-${r}`;
    };
    const toTimestamp = (d) => {
      if (!d) return 0;
      const t = new Date(d).getTime();
      return Number.isFinite(t) ? t : 0;
    };
    const truncateSummary = (value, max = 80) => {
      const clean = String(value || '').replace(/\s+/g, ' ').trim();
      if (!clean) return '';
      return clean.length > max ? `${clean.slice(0, max)}…` : clean;
    };

    const [timelines, medicalRecords, fulfillmentEvents] = await Promise.all([
      hasRealTreatment
        ? query(
            `SELECT *
             FROM treatment_timelines
             WHERE treatment_id = ?
             ORDER BY event_date DESC, id DESC`,
            [treatment.id]
          )
        : Promise.resolve([]),
      query(
        `SELECT m.id, m.visit_date, m.diagnosis, m.doctor_advice, m.created_at,
                d.name AS doctor_name, a.type AS appointment_type
         FROM medical_records m
         LEFT JOIN doctors d ON d.id = m.doctor_id
         LEFT JOIN appointments a ON a.id = m.appointment_id
         WHERE m.patient_id = ?
         ORDER BY m.visit_date ASC, m.id ASC`,
        [patient.id]
      ),
      query(
        `SELECT e.id, e.fulfillment_case_id, e.event_type, e.created_at, c.status AS case_status
         FROM fulfillment_events e
         JOIN fulfillment_cases c ON c.id = e.fulfillment_case_id
         JOIN orders o ON o.id = c.order_id
         WHERE c.patient_id = ?
           AND o.status IN ('paid', 'processing', 'shipping', 'shipped', 'delivered', 'completed')
           AND e.event_type IN ('mold_completed', 'factory_batch_created', 'device_received')
         ORDER BY e.id ASC`,
        [patient.id]
      )
    ]);

    const merged = [];

    for (const t of timelines) {
      const type = t.event_type || 'milestone';
      const priority = type === 'adjust' ? 60 : type === 'milestone' ? 50 : 45;
      merged.push({
        id: String(t.id),
        date: formatTime(t.event_date),
        type,
        title: t.event_title,
        description: t.event_desc || '',
        doctorName: t.doctor_name || '',
        icon: t.icon || '',
        color: t.color || '#3B6BF5',
        _sortTime: toTimestamp(t.created_at || t.event_date),
        _priority: priority
      });
    }

    medicalRecords.forEach((m, index) => {
      const apptType = String(m.appointment_type || '').toLowerCase();
      const isRevisit = apptType === 'revisit' || apptType === 'follow_up' || (index > 0 && apptType !== 'first_visit' && apptType !== 'initial');
      const summary = truncateSummary(m.doctor_advice) || truncateSummary(m.diagnosis) || '已完成本次就诊评估，请留意后续治疗安排';
      merged.push({
        id: `mr_${m.id}`,
        date: formatTime(m.visit_date || m.created_at),
        type: isRevisit ? 'revisit' : 'visit',
        title: isRevisit ? '完成门诊复诊' : '完成门诊初诊',
        description: summary,
        doctorName: m.doctor_name || '',
        icon: 'visit',
        color: '#3B6BF5',
        _sortTime: toTimestamp(m.created_at || m.visit_date),
        _priority: 10
      });
    });

    const latestCaseEvents = new Map();
    for (const e of fulfillmentEvents) {
      const status = String(e.case_status || '');
      if (e.event_type === 'mold_completed' && ['pending_assignment', 'assigned'].includes(status)) continue;
      if (e.event_type === 'factory_batch_created' && ['pending_assignment', 'assigned', 'mold_taken'].includes(status)) continue;
      if (e.event_type === 'device_received' && !['device_received', 'ready_for_fitting', 'fitted'].includes(status)) continue;
      latestCaseEvents.set(`${e.fulfillment_case_id}:${e.event_type}`, e);
    }

    const fulfillmentCopyMap = {
      mold_completed: {
        type: 'custom',
        title: '已完成口腔取模',
        description: '已采集您的口腔模型数据，即将安排专属设备制作',
        color: '#6366F1',
        priority: 20
      },
      factory_batch_created: {
        type: 'custom',
        title: '设备定制制作中',
        description: '您的专属阻鼾器正在制作中，完成后门店将通知您到店试戴',
        color: '#8B5CF6',
        priority: 30
      },
      device_received: {
        type: 'ready',
        title: '设备已到店，待试戴',
        description: '您的定制设备已送达门店并验收合格，请留意门店联系安排试戴',
        color: '#10B981',
        priority: 40
      }
    };

    for (const e of latestCaseEvents.values()) {
      const meta = fulfillmentCopyMap[e.event_type];
      if (!meta) continue;
      merged.push({
        id: `fe_${e.id}`,
        date: formatTime(e.created_at),
        type: meta.type,
        title: meta.title,
        description: meta.description,
        doctorName: '',
        icon: 'device',
        color: meta.color,
        _sortTime: toTimestamp(e.created_at),
        _priority: meta.priority
      });
    }

    merged.sort((a, b) => {
      if (b.date !== a.date) return b.date.localeCompare(a.date);
      if (b._sortTime !== a._sortTime) return b._sortTime - a._sortTime;
      return b._priority - a._priority;
    });

    res.json({
      code: 0,
      message: 'success',
      data: merged.map(({ _sortTime, _priority, ...item }) => item)
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取时间线失败' });
  }
});

// 21.4 WeChat Client Wearing Check-in (POST)
app.post('/api/v1/treatment/wearing', authenticateWxToken, async (req, res) => {
  const { date, wearDuration, comfort, painScore, painLocations, note, ahiIndex } = req.body;
  const explicitPatientId = req.body?.patientId || req.body?.memberId;
  if (!date || wearDuration === undefined) {
    return res.status(400).json({ code: 400, message: '打卡日期和时长不能为空' });
  }
  const durationVal = Number(wearDuration);
  let painScoreVal;
  try {
    painScoreVal = normalizePainScore(painScore, comfort === undefined || comfort === null ? 3 : comfort);
  } catch (error) {
    return res.status(error.statusCode || 400).json({ code: error.statusCode || 400, message: error.message || '疼痛评分无效' });
  }
  const comfortVal = comfort === undefined || comfort === null ? mapPainScoreToComfort(painScoreVal) : Number(comfort);
  const painLocationsVal = parsePainLocations(painLocations);
  if (!Number.isFinite(durationVal) || durationVal < 0 || durationVal > 24) {
    return res.status(400).json({ code: 400, message: '佩戴时长必须在0至24小时之间' });
  }
  if (!Number.isInteger(comfortVal) || comfortVal < 1 || comfortVal > 5) {
    return res.status(400).json({ code: 400, message: '舒适度评分必须在1至5之间' });
  }
  if (new Date(`${date}T00:00:00`).getTime() > Date.now()) {
    return res.status(400).json({ code: 400, message: '不能提交未来日期的佩戴记录' });
  }
  try {
    let patient = await resolveUserPatient(req, 'body');
    if (!patient && !explicitPatientId) {
      patient = await createDefaultSelfPatientForUser(req.user);
    }
    if (!patient) {
      return res.status(404).json({ code: 404, message: '患者档案未找到' });
    }
    const patientDevice = req.body.treatmentId
      ? await resolvePatientDeviceForPatient(patient, req.body.treatmentId)
      : await resolvePatientDeviceForPatient(patient);
    const hasRealPatientDevice = patientDevice && !isPlaceholderTreatmentRecord(patientDevice);
    const patientDeviceId = hasRealPatientDevice ? patientDevice.id : null;
    const treatmentId = hasRealPatientDevice ? patientDevice.bind_treatment_record_id || null : null;
    // Check if check-in log already exists for this date
    const existingLog = await get(
      `SELECT id FROM wearing_logs WHERE patient_id = ? AND date = ? AND source = 'mini_program_checkin'`,
      [patient.id, date]
    );
    if (existingLog) {
      await run(
        `UPDATE wearing_logs
         SET patient_device_id = ?,
             treatment_id = ?,
             wear_duration = ?,
             comfort = ?,
             pain_score = ?,
             pain_locations = ?,
             ahi_index = ?,
             note = ?,
             source = 'mini_program_checkin'
         WHERE id = ?`,
        [patientDeviceId, treatmentId, durationVal, comfortVal, painScoreVal, JSON.stringify(painLocationsVal), ahiIndex ?? null, note || null, existingLog.id]
      );
    } else {
      await run(
        `INSERT INTO wearing_logs (patient_id, patient_device_id, treatment_id, date, wear_duration, comfort, pain_score, pain_locations, ahi_index, note, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'mini_program_checkin')`,
        [patient.id, patientDeviceId, treatmentId, date, durationVal, comfortVal, painScoreVal, JSON.stringify(painLocationsVal), ahiIndex ?? null, note || null]
      );
    }

    res.json({ code: 0, message: '打卡成功' });
  } catch (error) {
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({ code: statusCode, message: error.message || '佩戴打卡失败' });
  }
});

// 21.5 WeChat Client Order List (GET)
app.get('/api/v1/orders', authenticateWxToken, async (req, res) => {
  const { status, page, pageSize } = req.query;
  try {
    await closeExpiredPendingOrders(req.user.id);
    let whereSql = `WHERE user_id = ?`;
    const params = [req.user.id];
    if (status && status !== 'all') {
      whereSql += ` AND status = ?`;
      params.push(status);
    }
    const hasPagination = page !== undefined || pageSize !== undefined;
    let sql = `SELECT * FROM orders ${whereSql} ORDER BY created_at DESC`;
    let total = 0;
    let resolvedPage = 1;
    let resolvedPageSize = 0;
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '15'), 10) || 15));
      const countRow = await get(`SELECT COUNT(*) AS total FROM orders ${whereSql}`, params);
      total = Number(countRow?.total || 0);
      const offset = (resolvedPage - 1) * resolvedPageSize;
      sql += ` LIMIT ${resolvedPageSize} OFFSET ${offset}`;
    }
    const list = await query(sql, params);

    const orderIds = list.map(o => o.id);
    let allOrderItems = [];
    if (orderIds.length > 0) {
      const placeholders = orderIds.map(() => '?').join(',');
      allOrderItems = await query(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, orderIds);
    }

        const orderItemsMap = {};
    allOrderItems.forEach(item => {
      if (!orderItemsMap[item.order_id]) orderItemsMap[item.order_id] = [];
      orderItemsMap[item.order_id].push(item);
    });

    const formattedList = list.map(order => {
      let address = {};
      try {
        address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address) : (order.shipping_address || {});
      } catch (e) {}

      const items = orderItemsMap[order.id] || [];

      return {
        id: order.id.toString(),
        orderNo: order.order_no,
        type: order.type,
        totalAmount: order.total_amount,
        discountAmount: order.discount_amount,
        payAmount: order.pay_amount,
        payMethod: order.pay_method,
        payAt: order.pay_at,
        status: order.status,
        shippingAddress: address,
        createdAt: order.created_at,
        items: items.map(item => ({
          id: item.id.toString(),
          productId: item.product_id.toString(),
          productName: item.product_name,
          productImage: item.product_image,
          price: item.price,
          quantity: item.quantity
        }))
      };
    });

    if (hasPagination) {
      return res.json({
        code: 0,
        message: 'success',
        data: {
          list: formattedList,
          total,
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + formattedList.length < total
        }
      });
    }

    res.json({ code: 0, message: 'success', data: formattedList });
  } catch (error) {
    console.error('Get client orders error:', error);
    res.status(500).json({ code: 500, message: '获取订单列表失败' });
  }
});

// 21.6 WeChat Client Order Detail (GET)
app.get('/api/v1/orders/:id', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    await closeExpiredPendingOrders(req.user.id, id);
    const order = await get(`SELECT * FROM orders WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单未找到' });
    }
    const items = await query(`SELECT * FROM order_items WHERE order_id = ?`, [order.id]);

    let address = {};
    try {
      address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address) : (order.shipping_address || {});
    } catch (e) {}

    res.json({
      code: 0,
      message: 'success',
      data: {
        id: order.id.toString(),
        orderNo: order.order_no,
        type: order.type,
        totalAmount: order.total_amount,
        discountAmount: order.discount_amount,
        payAmount: order.pay_amount,
        payMethod: order.pay_method,
        payAt: order.pay_at,
        status: order.status,
        shippingAddress: address,
        createdAt: order.created_at,
        items: items.map(item => ({
          id: item.id.toString(),
          productId: item.product_id.toString(),
          productName: item.product_name,
          productImage: item.product_image,
          price: item.price,
          quantity: item.quantity
        }))
      }
    });
  } catch (error) {
    console.error('Get client order detail error:', error);
    res.status(500).json({ code: 500, message: '获取订单详情失败' });
  }
});

// 21.6.5 Order Logistics Tracking (GET)
app.get('/api/v1/orders/:id/logistics', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    const order = await get(`SELECT * FROM orders WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在' });
    }

    // Default empty list if not shipped yet
    if (!['shipped', 'completed'].includes(order.status)) {
      return res.json({
        code: 0,
        message: '暂无物流轨迹信息',
        data: { list: [], steps: [], available: false, message: '暂无物流轨迹信息' }
      });
    }

    const shipping = typeof order.shipping_address === 'string'
      ? JSON.parse(order.shipping_address || '{}') : (order.shipping_address || {});
    const company = shipping.express_company || order.express_company || '';
    const tracking = shipping.tracking_number || order.tracking_number || '';

    res.json({
      code: 0,
      message: 'success',
      data: {
        company,
        trackingNumber: tracking,
        list: [],
        steps: [],
        available: false,
        message: '尚未接入物流轨迹服务，请凭运单号向承运方查询'
      }
    });
  } catch (error) {
    console.error('Get order logistics error:', error);
    res.status(500).json({ code: 500, message: '获取物流信息失败' });
  }
});

// 21.7 WeChat Client Create Order (POST)
app.post('/api/v1/orders', authenticateWxToken, async (req, res) => {
  const { items, shippingAddress, couponId, requestId, expectedPayAmount } = req.body;
  if (expectedPayAmount !== undefined && (!Number.isSafeInteger(expectedPayAmount) || expectedPayAmount < 0)) {
    return res.status(400).json({ code: 400, message: '无效的确认金额' });
  }
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[a-z0-9-]{8,64}$/.test(requestId))) {
    return res.status(400).json({ code: 400, message: '无效的下单请求标识' });
  }
  // The existing unique order number also guards concurrent retries at commit time.
  const orderNo = requestId
    ? `ODR${crypto.createHash('sha256').update(`${req.user.id}:${requestId}`).digest('hex').slice(0, 28)}`
    : `OD${Date.now()}${crypto.randomBytes(5).toString('hex')}`;
  const findExistingOrder = () => get(
    'SELECT id, order_no, status, pay_amount FROM orders WHERE order_no = ? AND user_id = ?', [orderNo, req.user.id],
  );
  const sendExistingOrder = order => res.json({
    code: 0,
    message: '订单已存在',
    data: {
      id: order.id.toString(),
      orderNo: order.order_no,
      payAmount: Number(order.pay_amount),
      status: order.status,
      paymentRequired: order.status === 'pending' && Number(order.pay_amount) > 0,
      replayed: true,
    },
  });
  const deliveryMethod = shippingAddress?.deliveryMethod === 'pickup' || shippingAddress?.deliveryMethod === 'offline'
    ? 'pickup'
    : 'online';
  if (!items || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ code: 400, message: '商品列表不能为空' });
  }
  if (
    !shippingAddress ||
    !String(shippingAddress.contactName || '').trim() ||
    !/^1\d{10}$/.test(String(shippingAddress.phone || '')) ||
    (deliveryMethod === 'online' && !String(shippingAddress.detailAddress || '').trim()) ||
    (deliveryMethod === 'pickup' && !shippingAddress.storeId)
  ) {
    return res.status(400).json({ code: 400, message: deliveryMethod === 'online' ? '请填写完整且有效的收货地址' : '请选择自提门店并填写取货联系人信息' });
  }

  try {
    if (requestId) {
      const existing = await findExistingOrder();
      if (existing) return sendExistingOrder(existing);
    }
    const currentUser = await syncUserMemberLevel(req.user.id);
    if (!currentUser) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    const memberDiscountRate = getMemberDiscountRate(currentUser.member_level);
    const quantities = new Map();
    for (const item of items) {
      const productId = Number(item?.productId);
      const quantity = Number(item?.quantity);
      if (!Number.isSafeInteger(productId) || productId <= 0 || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 99) {
        return res.status(400).json({ code: 400, message: '商品或数量不正确' });
      }
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
      if (quantities.get(productId) > 99) return res.status(400).json({ code: 400, message: '同一商品最多购买99件' });
    }
    const normalizedItems = [...quantities].sort((a, b) => a[0] - b[0]).map(([productId, quantity]) => ({ productId, quantity }));
    const productIds = normalizedItems.map(item => item.productId);
    const placeholders = productIds.map(() => '?').join(',');
    const dbProducts = await query(`SELECT * FROM products WHERE id IN (${placeholders}) AND deleted_at IS NULL`, productIds);
    const productMap = {};
    dbProducts.forEach(p => {
      productMap[p.id] = p;
    });

    let totalAmount = 0;
    let subtotalAfterMemberDiscount = 0;
    const validatedItems = [];

    for (const item of normalizedItems) {
      const quantity = parseInt(item.quantity, 10);
      if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 99) {
        return res.status(400).json({ code: 400, message: '商品数量不正确' });
      }
      const dbProduct = productMap[item.productId];
      if (!dbProduct) {
        return res.status(400).json({ code: 400, message: `商品 ID ${item.productId} 不存在` });
      }
      if (dbProduct.status !== 'on') {
        return res.status(400).json({ code: 400, message: `商品 ${dbProduct.name} 已下架` });
      }
      if (dbProduct.stock < quantity) {
        return res.status(400).json({ code: 400, message: `商品 ${dbProduct.name} 库存不足` });
      }
      const basePrice = Number(dbProduct.price || 0);
      const memberPrice = Math.round(basePrice * memberDiscountRate);
      totalAmount += basePrice * quantity;
      subtotalAfterMemberDiscount += memberPrice * quantity;
      validatedItems.push({
        product: dbProduct,
        quantity,
        price: memberPrice,
        isDistributionSnapshot: Number(dbProduct.is_distribution || 0) === 1 ? 1 : 0,
        commissionRateSnapshot: Number(dbProduct.commission_rate_level1 ?? dbProduct.commission_rate ?? 0),
        commissionRateLevel1Snapshot: Number(dbProduct.commission_rate_level1 ?? dbProduct.commission_rate ?? 0),
        commissionRateLevel2Snapshot: Number(dbProduct.commission_rate_level2 || 0)
      });
    }

    const memberDiscountAmount = Math.max(0, totalAmount - subtotalAfterMemberDiscount);
    let couponDiscountAmount = 0;
    if (couponId) {
      const userCoupon = await get(
        `SELECT uc.*, c.value as val, c.min_spend
         FROM user_coupons uc
         JOIN coupons c ON uc.coupon_id = c.id
         WHERE uc.id = ? AND uc.user_id = ? AND uc.status = 'active'
           AND c.status = 'active'
           AND (c.valid_start IS NULL OR c.valid_start <= CURDATE())
           AND (c.valid_end IS NULL OR c.valid_end >= CURDATE())`,
        [couponId, req.user.id]
      );
      if (!userCoupon) {
        return res.status(400).json({ code: 400, message: '优惠券不可用' });
      }
      if (Number(userCoupon.min_spend || 0) > subtotalAfterMemberDiscount) {
        return res.status(400).json({ code: 400, message: '订单金额未达到优惠券使用门槛' });
      }
      couponDiscountAmount = Math.min(Number(userCoupon.val || 0), subtotalAfterMemberDiscount);
    }
    const discountAmount = memberDiscountAmount + couponDiscountAmount;
    const payAmount = Math.max(0, subtotalAfterMemberDiscount - couponDiscountAmount);
    if (expectedPayAmount !== undefined && expectedPayAmount !== payAmount) {
      return res.status(409).json({ code: 409, reason: 'ORDER_AMOUNT_CHANGED', message: '订单金额已变化', data: { payAmount } });
    }
    const orderType = deliveryMethod === 'online' ? 'online' : 'offline';
    let pickupStore = null;
    if (deliveryMethod === 'pickup') {
      pickupStore = await get(`SELECT id, name, address, phone, open_time, close_time FROM stores WHERE id = ? AND status = 'open'`, [shippingAddress.storeId]);
      if (!pickupStore) {
        return res.status(400).json({ code: 400, message: '自提门店不可用' });
      }
    }
    const orderShippingAddress = {
      ...shippingAddress,
      deliveryMethod,
      detailAddress: deliveryMethod === 'online' ? shippingAddress.detailAddress : pickupStore.address,
      storeId: pickupStore ? pickupStore.id : null,
      storeName: pickupStore ? pickupStore.name : '',
      storePhone: pickupStore ? pickupStore.phone : '',
      storeBusinessHours: pickupStore ? `${String(pickupStore.open_time || '').slice(0, 5)}-${String(pickupStore.close_time || '').slice(0, 5)}` : ''
    };

    const createdOrder = await transaction(async (conn) => {
      if (couponId) {
        const [[coupon]] = await conn.execute(`SELECT uc.id, c.value, c.min_spend FROM user_coupons uc
          JOIN coupons c ON c.id = uc.coupon_id WHERE uc.id = ? AND uc.user_id = ?
          AND uc.status = 'active' AND c.status = 'active'
          AND (c.valid_start IS NULL OR c.valid_start <= CURDATE())
          AND (c.valid_end IS NULL OR c.valid_end >= CURDATE()) FOR UPDATE`, [couponId, req.user.id]);
        if (!coupon || Number(coupon.min_spend || 0) > subtotalAfterMemberDiscount ||
            Math.min(Number(coupon.value), subtotalAfterMemberDiscount) !== couponDiscountAmount) {
          throw businessError('优惠券已被使用或发生变更，请重新下单', 409);
        }
      }
      // 1. Insert order
      const [orderResult] = await conn.execute(
        `INSERT INTO orders (order_no, user_id, type, total_amount, discount_amount, coupon_id, pay_amount, pay_method, pay_at, status, shipping_address)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'wechat', NULL, 'pending', ?)`,
        [orderNo, req.user.id, orderType, totalAmount, discountAmount, couponId || null, payAmount, JSON.stringify(orderShippingAddress)]
      );
      const insertedId = orderResult.insertId;

      // 2. Insert order items & Update product stock
      for (const item of validatedItems) {
        await conn.execute(
          `INSERT INTO order_items (order_id, product_id, product_name, product_image, price, quantity, product_category_snapshot, is_distribution_snapshot, commission_rate_snapshot, commission_rate_level1_snapshot, commission_rate_level2_snapshot)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            insertedId,
            item.product.id,
            item.product.name,
            item.product.image_url,
            item.price,
            item.quantity,
            item.product.category,
            item.isDistributionSnapshot,
            item.commissionRateSnapshot,
            item.commissionRateLevel1Snapshot,
            item.commissionRateLevel2Snapshot
          ]
        );

        const [reserved] = await conn.execute(
          `UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ? AND status = 'on' AND deleted_at IS NULL AND price = ?`,
          [item.quantity, item.product.id, item.quantity, item.product.price]
        );
        if (reserved.affectedRows !== 1) {
          const error = businessError(`商品 ${item.product.name} 库存或价格已变更，请刷新`, 409);
          error.reason = 'ORDER_INVENTORY_CONFLICT';
          throw error;
        }
      }

      await snapshotReferralOrder(conn, insertedId);
      // 3. Consume coupon if used
      if (couponId) {
        await conn.execute(
          `UPDATE user_coupons SET status = 'used', used_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND status = 'active'`,
          [couponId, req.user.id]
        );
      }
      if (payAmount === 0) {
        const freeStatus = deliveryMethod === 'online' ? 'shipping' : 'paid';
        await conn.execute(
          `UPDATE orders SET status = ?, pay_at = CURRENT_TIMESTAMP, collection_source='no_payment', updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND status = 'pending'`,
          [freeStatus, insertedId]
        );
        for (const item of validatedItems) {
          if (item.product.category !== 'service') {
            await conn.execute('UPDATE products SET sales_count = sales_count + ? WHERE id = ?', [item.quantity, item.product.id]);
          }
        }
        const freeOrder = {
          id: insertedId,
          order_no: orderNo,
          user_id: req.user.id,
          type: orderType,
          total_amount: totalAmount,
          discount_amount: discountAmount,
          pay_amount: 0,
          pay_method: 'wechat',
          status: freeStatus,
          shipping_address: JSON.stringify(orderShippingAddress)
        };
        await writeNotification(conn, {userId:req.user.id, title:"商品订单已提交", content:`零元商品订单已提交。订单号: ${orderNo}。${freeStatus === 'shipping' ? '我们会尽快为您安排发货。' : '请按门店通知到店取货。'}`, type:"order", businessType:"order", businessId:freeOrder.id});
        await createPendingDistributionCommission(conn, freeOrder, req.user.id);
        await syncUserMembership(req.user.id, conn);
        await createPaidFulfillment(conn, freeOrder);
      }

      if (payAmount > 0) await notifyBusiness(conn, 'order', insertedId, 'created');
      return { id: insertedId, status: payAmount === 0 ? (deliveryMethod === 'online' ? 'shipping' : 'paid') : 'pending' };
    });

    res.json({
      code: 0,
      message: '订单创建成功',
      data: {
        id: createdOrder.id.toString(),
        orderNo,
        payAmount,
        status: createdOrder.status,
        paymentRequired: payAmount > 0
      }
    });
  } catch (error) {
    if (requestId && error.code === 'ER_DUP_ENTRY') {
      try {
        const existing = await findExistingOrder();
        if (existing) return sendExistingOrder(existing);
      } catch (lookupError) {
        console.error('Recover client order error:', lookupError);
      }
    }
    console.error('Create client order error:', error);
    res.status(error.statusCode || 500).json({
      code: error.statusCode || 500,
      message: error.statusCode ? error.message : '订单创建失败',
      ...(error.reason === 'ORDER_INVENTORY_CONFLICT' ? { reason: error.reason } : {}),
    });
  }
});

// 21.8 WeChat Client Pay Order (POST)
app.post('/api/v1/orders/:id/pay', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const { expectedPayAmount, acceptPaidStatus } = req.body || {};
  if (expectedPayAmount !== undefined && (!Number.isSafeInteger(expectedPayAmount) || expectedPayAmount < 0)) {
    return res.status(400).json({ code: 400, message: '无效的确认金额' });
  }
  const sendAmountChanged = payAmount => res.status(409).json({
    code: 409, reason: 'ORDER_AMOUNT_CHANGED', message: '订单金额已变化', data: { payAmount }
  });
  const sendAlreadyPaid = () => expectedPayAmount !== undefined || acceptPaidStatus === true
    ? res.json({ code: 0, data: { orderId: String(id), alreadyPaid: true } })
    : res.status(400).json({ code: 400, message: '订单非待支付状态' });
  const sendPending = () => res.status(409).json({
    code: 409, reason: 'ORDER_PAYMENT_PENDING', message: '微信支付结果待确认，请先核对支付状态'
  });
  try {
    const order = await get('SELECT * FROM orders WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在' });
    }
    if (order.status !== 'pending') {
      if (order.pay_at && order.status !== 'cancelled') return sendAlreadyPaid();
      return res.status(400).json({ code: 400, reason: 'ORDER_STATE_CHANGED', message: '订单非待支付状态' });
    }
    if (['wechat_native', 'wechat_micropay', 'cash', 'bank'].includes(order.pay_method)) {
      return res.status(409).json({ code: 409, message: '该订单使用现场收款，请联系门店处理，勿重复支付' });
    }

    const skipPaymentForTesting = isTestingPaymentSkipEnabled();
    if (!skipPaymentForTesting && (await getMissingWechatPayConfig()).length) {
      return res.status(503).json({ code: 503, message: '支付服务尚未完成配置，请联系商家' });
    }
    if (!order.wechat_prepay_id && expectedPayAmount !== undefined && expectedPayAmount !== Number(order.pay_amount)) {
      return sendAmountChanged(Number(order.pay_amount));
    }
    // Persist intent even if the provider times out. Cancellation must reconcile it.
    await run("UPDATE orders SET wechat_prepay_id=COALESCE(wechat_prepay_id,'REQUESTING'),pay_method='wechat' WHERE id=? AND status='pending' AND (pay_method IS NULL OR pay_method='' OR pay_method='wechat')", [order.id]);
    const payment = await transaction(async conn => {
      if (order.appointment_id) await conn.execute('SELECT id FROM appointments WHERE id=? FOR UPDATE', [order.appointment_id]);
      const [[locked]] = await conn.execute('SELECT * FROM orders WHERE id=? AND user_id=? FOR UPDATE', [order.id, req.user.id]);
      if (!locked) throw businessError('订单不存在', 404);
      if (locked.status !== 'pending') {
        if (locked.pay_at && locked.status !== 'cancelled') return { alreadyPaid: true };
        return { stateChanged: true };
      }
      if (locked.pay_method !== 'wechat' || !locked.wechat_prepay_id) throw businessError('订单支付方式已变更', 409);
      const payAmount = Number(locked.pay_amount);
      if (expectedPayAmount !== undefined && expectedPayAmount !== payAmount) return { changedAmount: payAmount };
      if (skipPaymentForTesting) {
        await finalizePaidProductOrder(conn, locked, {
          trade_state: 'SUCCESS',
          out_trade_no: locked.order_no,
          transaction_id: `SKIP_PAY_ORD_${locked.id}_${Date.now()}`,
          prepay_id: `skip_prepay_${locked.id}`,
          amount: { total: payAmount, currency: 'CNY' },
        });
        return { alreadyPaid: true, skippedForTesting: true };
      }
      let previous;
      try {
        previous = await queryJsapiOrderIfExists(locked.order_no);
      } catch (error) {
        console.warn('Read client order payment state:', error.message);
        return { pending: true };
      }
      if (previous?.trade_state === 'SUCCESS') {
        await finalizePaidProductOrder(conn, locked, previous);
        return { alreadyPaid: true };
      }
      if (previous?.trade_state === 'CLOSED' || previous?.trade_state === 'REVOKED') return { closed: true };
      if (previous && previous.trade_state !== 'NOTPAY') return { pending: true };
      if (previous?.amount?.total != null && Number(previous.amount.total) !== payAmount) {
        return { amountConflict: true };
      }
      const payParams = await serviceBuildPaymentParams(locked.order_no, payAmount, locked.order_no, req.user.openid);
      return { payAmount, ...payParams };
    });

    if (payment.skippedForTesting) {
      return res.json({ code: 0, data: { orderId: String(id), alreadyPaid: true, skippedPaymentForTesting: true } });
    }
    if (payment.alreadyPaid) return sendAlreadyPaid();
    if (payment.stateChanged) return res.status(409).json({
      code: 409, reason: 'ORDER_STATE_CHANGED', message: '订单状态已变更'
    });
    if (payment.changedAmount !== undefined) return sendAmountChanged(payment.changedAmount);
    if (payment.closed) return res.status(409).json({
      code: 409, reason: 'ORDER_PAYMENT_CLOSED', message: '原支付已关闭，请在原订单中核对或取消后重新下单'
    });
    if (payment.amountConflict) return res.status(409).json({
      code: 409, reason: 'ORDER_PAYMENT_AMOUNT_CONFLICT', message: '原微信支付金额与订单不一致，请取消原订单后重新下单'
    });
    if (payment.pending) return sendPending();

    res.json({
      code: 0,
      message: 'success',
      data: {
        orderId: order.id.toString(),
        orderNo: order.order_no,
        ...payment
      }
    });
  } catch (error) {
    if (error.data?.code === 'ORDERPAID') return sendPending();
    console.error('Create client order payment error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '生成支付参数失败' });
  }
});

// 21.80 WeChat Client Confirm Order Payment (POST)
app.post('/api/v1/orders/:id/confirm-pay', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const sendClosed = () => res.status(409).json({
    code: 409, reason: 'ORDER_PAYMENT_CLOSED', message: '原订单已关闭'
  });
  try {
    const order = await get('SELECT * FROM orders WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在' });
    }
    if (!['pending', 'cancelled'].includes(order.status)) {
      if (order.pay_at) return res.json({ code: 0, message: '订单支付状态已同步' });
      return res.status(409).json({ code: 409, message: '订单已关闭，不能确认支付，请核对支付流水' });
    }

    const paymentPayload = order.pay_method === 'wechat_micropay'
      ? await queryMicroPayOrderByOutTradeNo(order.order_no)
      : await queryJsapiOrderIfExists(order.order_no);
    if (order.status === 'cancelled' && !order.pay_at && !order.wechat_prepay_id && !paymentPayload &&
        !['wechat_native', 'wechat_micropay'].includes(order.pay_method)) return sendClosed();
    if (['CLOSED', 'REVOKED'].includes(paymentPayload?.trade_state)) {
      if (order.status === 'cancelled' && !order.pay_at) return sendClosed();
      if (order.status === 'pending') {
        let cancellationError;
        try {
          await transaction(conn => cancelPendingProductOrder(conn, id, req.user.id));
        } catch (error) {
          cancellationError = error;
        }
        const latest = await get('SELECT status, pay_at FROM orders WHERE id = ? AND user_id = ?', [id, req.user.id]);
        if (latest?.status === 'cancelled' && !latest.pay_at) return sendClosed();
        if (latest?.pay_at && latest.status !== 'cancelled') return res.json({ code: 0, message: '订单支付状态已同步' });
        if (cancellationError) throw cancellationError;
      }
    }
    if (!paymentPayload || paymentPayload.trade_state !== 'SUCCESS') {
      return res.status(409).json({
        code: 409,
        message: '微信支付结果尚未确认，请稍后刷新重试',
        ...(order.status === 'pending' && (!paymentPayload || paymentPayload.trade_state === 'NOTPAY')
          ? { reason: 'ORDER_PAYMENT_UNPAID' } : {})
      });
    }

    await transaction(conn => finalizePaidProductOrder(conn, order, paymentPayload));

    res.json({ code: 0, message: '支付同步成功' });
  } catch (error) {
    console.error('Confirm client order payment error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '同步支付状态失败' });
  }
});

app.post('/api/v1/orders/pay-callback', express.raw({ type: 'application/json' }), async (req, res) => {
  try {
    const body = Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString('utf8')) : req.body;
    if (!body || !body.resource) {
      return res.status(400).json({ code: 'FAIL', message: '回调参数缺失' });
    }
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body || {});
    const signatureOk = await verifyWechatPayCallback(req, rawBody);
    if (!signatureOk) {
      return res.status(401).json({ code: 'FAIL', message: '微信支付回调验签失败' });
    }
    const payload = await serviceDecryptWechatPayResource(body.resource);
    if (payload.trade_state !== 'SUCCESS') {
      return res.json({ code: 'SUCCESS', message: 'ignored' });
    }
    if (/^AC[a-f0-9]{28}$/.test(payload.out_trade_no || '')) {
      await settleOnlineCharge(payload);
      return res.json({ code: 'SUCCESS', message: 'success' });
    }
    const order = await get(`SELECT * FROM orders WHERE order_no = ?`, [payload.out_trade_no]);
    if (!order) {
      return res.status(404).json({ code: 'FAIL', message: '订单不存在' });
    }
    await transaction(conn => finalizePaidProductOrder(conn, order, payload));
    res.json({ code: 'SUCCESS', message: 'success' });
  } catch (error) {
    console.error('Wechat order pay callback error:', error);
    res.status(error.statusCode || 500).json({ code: 'FAIL', message: error.message || '支付回调处理失败' });
  }
});

app.post('/api/v1/pay/refund-callback', async (req, res) => {
  try {
    const rawBody = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : JSON.stringify(req.body || {});
    const signatureOk = await verifyWechatPayCallback(req, rawBody);
    if (!signatureOk) {
      return res.status(401).json({ code: 'FAIL', message: '微信支付回调验签失败' });
    }
    const body = Buffer.isBuffer(req.body) ? JSON.parse(rawBody) : req.body;
    if (!body || !body.resource) {
      return res.status(400).json({ code: 'FAIL', message: '回调参数缺失' });
    }
    const payload = await serviceDecryptWechatPayResource(body.resource);
    const refundNo = payload.out_refund_no || '';
    if (!refundNo) {
      return res.json({ code: 'SUCCESS', message: 'ignored' });
    }
    if (/^AR[a-f0-9]{28}$/.test(refundNo)) {
      if (['SUCCESS','ABNORMAL','CLOSED'].includes(payload.refund_status)) await completeChargeRefund(payload);
    } else if (['SUCCESS','ABNORMAL','CLOSED'].includes(payload.refund_status)) {
      await completeRefund(payload);
    }
    res.json({ code: 'SUCCESS', message: 'success' });
  } catch (error) {
    console.error('Wechat refund callback error:', error);
    res.status(error.statusCode || 500).json({ code: 'FAIL', message: error.message || '退款回调处理失败' });
  }
});

// 21.81 WeChat Client Cancel Order (POST)
app.post('/api/v1/orders/:id/cancel', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    const order = await get('SELECT * FROM orders WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在' });
    }
    if (order.status !== 'pending') {
      return res.status(400).json({ code: 400, message: '只能取消待支付状态的订单' });
    }

    const cancelled = await transaction(conn => cancelPendingProductOrder(conn, id, req.user.id));
    if (!cancelled) return res.status(409).json({ code: 409, message: '订单已付款或状态已变更，请刷新后查看' });

    res.json({ code: 0, message: '订单取消成功' });
  } catch (error) {
    console.error('Cancel client order error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '订单取消失败' });
  }
});

// 21.82 WeChat Client Confirm Receipt (POST)
app.post('/api/v1/orders/:id/confirm-receipt', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  try {
    const order = await get('SELECT * FROM orders WHERE id = ? AND user_id = ?', [id, req.user.id]);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在' });
    }
    if (order.status !== 'shipped') {
      return res.status(400).json({ code: 400, message: '只能确认已发货的订单' });
    }

    await transaction(async (conn) => {
      const [completed] = await conn.execute(
        `UPDATE orders SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND user_id = ? AND status = 'shipped'`,
        [id, req.user.id]
      );
      if (completed.affectedRows !== 1) throw businessError('订单状态已变更，请刷新后重试', 409);
      await writeNotification(conn, {userId:req.user.id, title:"订单已完成", content:`您已确认收到订单 ${order.order_no} 的商品，感谢您的购买。`, type:"order", businessType:"order", businessId:order.id});

      const sysSetting = await get(`SELECT key_value FROM system_settings WHERE key_name = 'distribution_settle_days'`);
      const settleDays = parseInt(sysSetting?.key_value, 10);
      const days = Number.isInteger(settleDays) && settleDays >= 0 ? settleDays : 7;
      await conn.execute(
        `UPDATE distribution_orders SET lock_until = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL ? DAY) WHERE order_id = ?`,
        [days, id]
      );
    });

    res.json({ code: 0, message: '确认收货成功' });
  } catch (error) {
    console.error('Confirm receipt error:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '确认收货失败' });
  }
});

// 21.83 WeChat Client Apply Refund (POST)
app.post('/api/v1/orders/:id/refund', authenticateWxToken, async (req, res) => {
  const { id } = req.params;
  const reason = String(req.body?.reason || '').trim();
  const description = String(req.body?.description || '').trim();
  if (!reason) {
    return res.status(400).json({ code: 400, message: '请选择退款原因' });
  }
  try {
    await applyRefund(id, req.user.id, escapeHtml(reason).slice(0, 200), escapeHtml(description).slice(0, 300));

    res.json({ code: 0, message: '已提交退款申请' });
  } catch (error) {
    console.error('Apply refund error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '退款申请失败' });
  }
});

// 21.b1 WeChat Client Bind Distribution Relationship (POST)
app.post('/api/v1/distribution/bind', authenticateWxToken, async (req, res) => {
  const rawCode = req.body && req.body.inviteCode;
  const inviteCode = typeof rawCode === 'string' ? rawCode.trim() : '';
  if (!inviteCode) {
    return res.status(400).json({ code: 400, message: '邀请码不能为空' });
  }

  try {
    const result = await transaction(async (conn) => {
      const readOne = async (sql, args) => {
        const [rows] = await conn.execute(sql, args);
        return rows[0];
      };
      const rejectBinding = (message, reason) => {
        throw Object.assign(new Error(message), { bindingReason: reason });
      };
      const promoter = await readOne(
        'SELECT user_id, status FROM distributors WHERE invite_code = ? FOR UPDATE', [inviteCode]);
      if (!promoter) rejectBinding('无效的邀请码', 'INVALID_INVITE');
      if (!['active', 'pending'].includes(promoter.status)) {
        rejectBinding('推广人已停用', 'PROMOTER_UNAVAILABLE');
      }
      if (!promoter.user_id) rejectBinding('后台推广码仅用于预约推荐，不能直接绑定', 'INVALID_INVITE');
      const parentUserId = promoter.user_id;
      const childUserId = req.user.id;
      if (String(parentUserId) === String(childUserId)) return { status: 'ignored_self', activatedUserId: null };

      // Lock the child even when it has no relationship row yet.
      const childUser = await readOne('SELECT id, nickname, bound_promoter_id FROM users WHERE id = ? FOR UPDATE', [childUserId]);
      const existing = await readOne(
        'SELECT id FROM distribution_relationships WHERE child_user_id = ? LIMIT 1', [childUserId]);
      let hasActiveBoundBackend = false;
      if (childUser?.bound_promoter_id) {
        const activeBound = await readOne("SELECT id FROM distributors WHERE id = ? AND source_type = 'backend' AND status = 'active' LIMIT 1", [childUser.bound_promoter_id]);
        hasActiveBoundBackend = Boolean(activeBound);
      }
      if (existing || hasActiveBoundBackend) return { status: 'already_bound', activatedUserId: null };

      const visited = new Set([String(childUserId)]);
      let ancestor = parentUserId;
      let grandParent = null;
      while (ancestor != null) {
        if (visited.has(String(ancestor))) {
          rejectBinding('不能绑定存在循环的推荐关系', 'INVITE_CYCLE');
        }
        visited.add(String(ancestor));
        // All client bind operations lock each affected user's parent edge.
        // A conflicting traversal may deadlock; MySQL rolls it back without writing a cycle.
        await readOne('SELECT id FROM users WHERE id = ? FOR UPDATE', [ancestor]);
        const relation = await readOne(
          'SELECT parent_user_id, parent_distributor_id FROM distribution_relationships WHERE child_user_id = ? AND level = 1',
          [ancestor]);
        if (String(ancestor) === String(parentUserId)) grandParent = relation;
        ancestor = relation ? relation.parent_user_id : null;
      }

      await conn.execute(
        'INSERT INTO distribution_relationships (parent_user_id, child_user_id, level) VALUES (?, ?, 1)',
        [parentUserId, childUserId]);
      if (promoter.status === 'pending') {
        await conn.execute(
          "UPDATE distributors SET status = 'active' WHERE user_id = ? AND status = 'pending'",
          [parentUserId]);
        { const [[activated]] = await conn.execute('SELECT id FROM distributors WHERE user_id=?', [parentUserId]); if(activated) await notifyBusiness(conn,'promoter',activated.id,'status'); }
      }
      if (grandParent) {
        await conn.execute(
          'INSERT INTO distribution_relationships (parent_user_id, parent_distributor_id, child_user_id, level) VALUES (?, ?, ?, 2)',
          [grandParent.parent_user_id, grandParent.parent_distributor_id || null, childUserId]);
      }
      await syncDirectChildrenSecondLevel(conn, childUserId, parentUserId);
      const childPatient = promoter.status === 'pending'
        ? await readOne('SELECT name FROM patients WHERE user_id = ? ORDER BY id ASC LIMIT 1', [childUserId])
        : null;
      const referredName = String(childPatient?.name || childUser?.nickname || `用户${childUserId}`).trim();
      return { status: 'bound', activatedUserId: promoter.status === 'pending' ? parentUserId : null, referredName };
    });
    const messages = {
      bound: '推荐关系绑定成功',
      ignored_self: '当前账号与邀请人相同，已忽略本次绑定',
      already_bound: '当前账号已绑定过推荐关系，已忽略本次绑定'
    };
    res.json({ code: 0, message: messages[result.status], data: { status: result.status } });
    if (result.activatedUserId) {
      setImmediate(() => sendWechatSubscribeMessage({
        userId: result.activatedUserId,
        event: 'promoter_activated',
        businessId: `promoter_activated:${result.activatedUserId}`,
        page: 'pages/distribution/center/index',
        payload: {
          title: '推广资格已生效',
          remark: '首位邀请用户已绑定，可开始获得推广收益',
          referredName: result.referredName,
          activatedAt: formatShanghaiDateTime(new Date())
        }
      }));
    }
  } catch (error) {
    if (error && error.bindingReason) {
      return res.status(400).json({ code: 400, message: error.message, reason: error.bindingReason });
    }
    if (error && error.code === 'ER_DUP_ENTRY') {
      return res.json({
        code: 0,
        message: '当前账号已绑定过推荐关系，已忽略本次绑定',
        data: { status: 'already_bound' }
      });
    }
    console.error('Bind relationship error:', error);
    res.status(500).json({ code: 500, message: '绑定推荐人失败' });
  }
});

// 21b. WeChat Client Distribution (分销管理)
app.get('/api/v1/distribution/info', authenticateWxToken, async (req, res) => {
  try {
    const summary = await getDistributionSummary(req.user.id, req);
    res.json({ code: 0, data: summary });
  } catch (error) {
    console.error('Get distribution info error:', error);
    res.status(500).json({ code: 500, message: '获取分销信息失败' });
  }
});

app.post('/api/v1/distribution/open', authenticateWxToken, async (req, res) => {
  try {
    const latestSummary = await getDistributionSummary(req.user.id, req, { createIfMissing: true });
    res.json({ code: 0, message: '推广资料已建立，请联系诊所确认推广资格', data: latestSummary });
  } catch (error) {
    console.error('Open distribution error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '开通分销失败' });
  }
});

app.get('/api/v1/distribution/commission-stats', authenticateWxToken, async (req, res) => {
  try {
    const summary = await getDistributionSummary(req.user.id, req);
    res.json({
      code: 0,
      message: 'success',
      data: {
        isDistributor: summary.isDistributor,
        totalCommission: summary.totalCommission,
        availableCommission: summary.availableCommission,
        frozenCommission: summary.frozenCommission,
        withdrawnAmount: summary.withdrawnAmount
      }
    });
  } catch (error) {
    console.error('Get distribution commission stats error:', error);
    res.status(500).json({ code: 500, message: '获取佣金统计失败' });
  }
});

app.get('/api/v1/distribution/invite-info', authenticateWxToken, async (req, res) => {
  try {
    const summary = await getDistributionSummary(req.user.id, req, { createIfMissing: true });
    res.json({
      code: 0,
      message: 'success',
      data: {
        isDistributor: summary.isDistributor,
        inviteCode: summary.inviteCode,
        inviteQrCode: summary.inviteQrCode,
        inviteQrReason: summary.inviteQrReason || '',
        sharePath: `/pages/index/index?inviteCode=${summary.inviteCode}`,
        shareTitle: '邀请你体验兴康明诊所，扫码下单可享专业睡眠健康服务'
      }
    });
  } catch (error) {
    console.error('Get distribution invite info error:', error);
    res.status(500).json({ code: 500, message: '获取邀请信息失败' });
  }
});

app.get('/api/v1/distribution/team', authenticateWxToken, async (req, res) => {
  try {
    const parentUserId = req.user.id;
    let superior = null;
    const relParent = await get(
      `SELECT r.parent_user_id, r.parent_distributor_id, r.created_at,
              pu.nickname AS parent_nickname, pu.avatar_url AS parent_avatar,
              pd.nickname AS dist_nickname, pd.level AS dist_level, pd.status AS dist_status
       FROM distribution_relationships r
       LEFT JOIN users pu ON pu.id = r.parent_user_id
       LEFT JOIN distributors pd ON pd.user_id = r.parent_user_id OR pd.id = r.parent_distributor_id
       WHERE r.child_user_id = ? AND r.level = 1
       LIMIT 1`,
      [parentUserId]
    );
    if (relParent && relParent.parent_user_id) {
      superior = {
        id: String(relParent.parent_user_id),
        nickname: relParent.dist_nickname || relParent.parent_nickname || '推荐人',
        avatar: publicAvatar(relParent.parent_avatar),
        level: relParent.dist_level || 'member',
        roleLabel: '我的上级',
        joinedAt: formatDate(relParent.created_at)
      };
    } else {
      const boundDoc = await get(
        `SELECT bd.id, bd.nickname, bd.level, bd.avatar_url, pa.login_name,
                COALESCE(
                  (SELECT al.created_at FROM audit_logs al JOIN patients p ON p.id = CAST(al.target_id AS UNSIGNED)
                   WHERE al.action = 'bind_patient_promoter' AND al.target_type = 'patient' AND p.user_id = u.id
                   ORDER BY al.id DESC LIMIT 1),
                  (SELECT pc.created_at FROM promoter_conversions pc JOIN orders o ON o.id = pc.order_id
                   WHERE o.user_id = u.id AND pc.distributor_id = bd.id
                   ORDER BY pc.created_at ASC LIMIT 1),
                  (SELECT a.created_at FROM appointments a
                   WHERE a.user_id = u.id AND a.referral_promoter_id = bd.id
                   ORDER BY a.id ASC LIMIT 1),
                  u.updated_at,
                  u.created_at
                ) AS bound_at
         FROM users u
         JOIN distributors bd ON bd.id = u.bound_promoter_id
         LEFT JOIN promoter_accounts pa ON pa.distributor_id = bd.id
         WHERE u.id = ? AND bd.source_type = 'backend' AND bd.status = 'active'
         LIMIT 1`,
        [parentUserId]
      );
      if (boundDoc) {
        superior = {
          id: `doctor_${boundDoc.id}`,
          nickname: boundDoc.nickname || boundDoc.login_name || '推广医生',
          avatar: publicAvatar(boundDoc.avatar_url),
          level: boundDoc.level || 'member',
          roleLabel: '推广医生',
          joinedAt: formatDate(boundDoc.bound_at)
        };
      } else if (relParent && relParent.parent_distributor_id && relParent.dist_status === 'active') {
        superior = {
          id: `dist_${relParent.parent_distributor_id}`,
          nickname: relParent.dist_nickname || '推荐人',
          avatar: '',
          level: relParent.dist_level || 'member',
          roleLabel: '我的上级',
          joinedAt: formatDate(relParent.created_at)
        };
      }
    }

    const currentDistributor = await get(`SELECT id FROM distributors WHERE user_id = ?`, [parentUserId]);
    if (!currentDistributor) {
      return res.json({ code: 0, message: 'success', data: { list: [], total: 0, superior } });
    }
    const relationships = await query(
      `SELECT r.child_user_id, r.level as relation_level, u.nickname, u.avatar_url, u.created_at as joined_at, d.level, d.id as distributor_id
       FROM distribution_relationships r
       JOIN users u ON r.child_user_id = u.id
       LEFT JOIN distributors d ON u.id = d.user_id
       WHERE r.parent_user_id = ?
       ORDER BY r.level ASC, r.id DESC`,
      [parentUserId]
    );

    const list = [];

    const childUserIds = relationships.map(r => r.child_user_id);

    const memberSalesMap = {};
    if (childUserIds.length > 0) {
      const placeholders = childUserIds.map(() => '?').join(',');
      const memberStats = await query(
        `SELECT o.user_id, COUNT(DISTINCT dc.order_id) as count, COALESCE(SUM(dc.order_amount), 0) as sales
         FROM distribution_orders dc
         JOIN orders o ON o.id = dc.order_id
         WHERE dc.distributor_id = ?
           AND dc.status != 'refunded'
           AND o.pay_at IS NOT NULL
           AND o.status IN ('paid', 'processing', 'shipping', 'shipped', 'delivered', 'completed')
           AND o.type <> 'appointment_deposit'
           AND o.user_id IN (${placeholders})
         GROUP BY o.user_id`,
        [currentDistributor.id, ...childUserIds]
      );
      memberStats.forEach(s => {
        memberSalesMap[String(s.user_id)] = {
          count: Number(s.count || 0),
          sales: Number(s.sales || 0)
        };
      });
    }
    let completedAptsSet = new Set();
    let anyAptsSet = new Set();

    if (childUserIds.length > 0) {
      const placeholders = childUserIds.map(() => '?').join(',');

      const completedApts = await query(
        `SELECT DISTINCT user_id FROM appointments WHERE user_id IN (${placeholders}) AND status = 'completed'`,
        childUserIds
      );
      completedApts.forEach(a => completedAptsSet.add(a.user_id));

      const anyApts = await query(
        `SELECT DISTINCT user_id FROM appointments WHERE user_id IN (${placeholders}) AND status != 'cancelled'`,
        childUserIds
      );
      anyApts.forEach(a => anyAptsSet.add(a.user_id));
    }

    for (const rel of relationships) {
      const memberStat = memberSalesMap[String(rel.child_user_id)] || { count: 0, sales: 0 };
      const orderCount = memberStat.count;
      const totalSales = memberStat.sales;

      let status = null;
      let statusText = '';
      let statusClass = '';

      if (orderCount > 0) {
        status = 'paid';
        statusText = '已成交';
        statusClass = 'paid';
      } else if (completedAptsSet.has(rel.child_user_id)) {
        status = 'unpaid';
        statusText = '已到诊';
        statusClass = 'unpaid';
      } else if (anyAptsSet.has(rel.child_user_id)) {
        status = 'booked';
        statusText = '已预约';
        statusClass = 'booked';
      }

      list.push({
        id: rel.child_user_id.toString(),
        nickname: rel.nickname,
        avatar: publicAvatar(rel.avatar_url),
        level: rel.level || 'member',
        relationLevel: Number(rel.relation_level || 0),
        orderCount: orderCount,
        totalSales: totalSales,
        joinedAt: formatDate(rel.joined_at),
        status: status,
        statusText: statusText,
        statusClass: statusClass
      });
    }

    const { page, pageSize } = req.query;
    const hasPagination = page !== undefined || pageSize !== undefined;
    const total = list.length;
    let outputList = list;
    let resolvedPage = 1;
    let resolvedPageSize = total;
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '20'), 10) || 20));
      const offset = (resolvedPage - 1) * resolvedPageSize;
      outputList = list.slice(offset, offset + resolvedPageSize);
    }

    res.json({
      code: 0,
      message: 'success',
      data: {
        list: outputList,
        total,
        superior,
        ...(hasPagination ? {
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + outputList.length < total
        } : {})
      }
    });
  } catch (error) {
    console.error('get team members error:', error);
    res.status(500).json({ code: 500, message: '获取团队成员失败' });
  }
});

async function fetchDistributionLedgerRows(req, res, failMessage) {
  try {
    await settleEligibleDistributionCommissions(req.user.id);
    const dist = await get(`SELECT id FROM distributors WHERE user_id = ?`, [req.user.id]);
    if (!dist) {
      return res.json({ code: 0, data: { list: [], total: 0, hasMore: false } });
    }
    const { status, page, pageSize } = req.query;
    const params = [dist.id];
    let whereSql = `WHERE do.distributor_id = ?`;
    if (status && status !== 'all') {
      whereSql += ` AND do.status = ?`;
      params.push(String(status));
    }
    const hasPagination = page !== undefined || pageSize !== undefined;
    let total = 0;
    let resolvedPage = 1;
    let resolvedPageSize = 0;
    let limitSql = '';
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '20'), 10) || 20));
      const countRow = await get(
        `SELECT COUNT(*) AS total FROM distribution_orders do ${whereSql}`,
        params
      );
      total = Number(countRow?.total || 0);
      const offset = (resolvedPage - 1) * resolvedPageSize;
      limitSql = `LIMIT ${resolvedPageSize} OFFSET ${offset}`;
    }
    const list = await query(
      `SELECT
         do.id,
         do.order_id,
         do.buyer_name,
         do.order_amount,
         do.commission_amount,
         do.commission_level,
         do.status,
         do.created_at,
         do.settled_at,
         MAX(o.order_no) as order_no,
         MAX(oi.product_name) as product_name,
         MAX(oi.product_image) as product_image
       FROM distribution_orders do
       JOIN orders o ON do.order_id = o.id
       LEFT JOIN order_items oi ON oi.order_id = o.id
       ${whereSql}
       GROUP BY do.id
       ORDER BY do.created_at DESC
       ${limitSql}`,
      params
    );
    const formatted = list.map(item => ({
      id: item.id.toString(),
      orderId: item.order_id.toString(),
      orderNo: item.order_no,
      buyerName: item.buyer_name,
      productName: item.product_name || '',
      productImage: item.product_image || '',
      orderAmount: item.order_amount,
      commission: item.commission_amount,
      commissionLevel: item.commission_level,
      status: item.status,
      createdAt: item.created_at,
      settledAt: item.settled_at
    }));
    res.json({
      code: 0,
      data: {
        list: formatted,
        ...(hasPagination ? {
          total,
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + formatted.length < total
        } : {})
      }
    });
  } catch (error) {
    console.error(`${failMessage}:`, error);
    res.status(500).json({ code: 500, message: failMessage });
  }
}

app.get('/api/v1/distribution/commissions', authenticateWxToken, (req, res) =>
  fetchDistributionLedgerRows(req, res, '获取佣金明细失败')
);

app.get('/api/v1/distribution/orders', authenticateWxToken, (req, res) =>
  fetchDistributionLedgerRows(req, res, '获取推广订单失败')
);

app.get('/api/v1/distribution/products', async (req, res) => {
  try {
    const list = await query(
      `SELECT * FROM products WHERE is_distribution = 1 AND status = 'on' AND deleted_at IS NULL`
    );
    res.json({
      code: 0,
      message: 'success',
      data: {
        list: list.map(p => ({
          id: p.id.toString(),
          name: p.name,
          image: p.image_url,
          price: p.price,
          originalPrice: p.original_price,
          commissionRate: p.commission_rate_level1 ?? p.commission_rate,
          commissionRateLevel1: p.commission_rate_level1 ?? p.commission_rate,
          commissionRateLevel2: Number(p.commission_rate_level2 || 0),
          commission: Math.round(p.price * ((p.commission_rate_level1 ?? p.commission_rate ?? 0) / 100)),
          sales: p.sales_count
        })),
        total: list.length
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取分销产品失败' });
  }
});

app.get('/api/v1/distribution/rules', async (req, res, next) => {
  try {
  const featureConfig = await getDistributionFeatureConfig();
  res.json({
    code: 0,
    message: 'success',
    data: {
      enabled: featureConfig.enableDistribution,
      qualificationText: '在分销中心打开邀请好友页面，即可获取你的专属邀请码。将邀请码分享给好友，成功绑定至少 1 位下级好友后，即可成为正式分销员，开启佣金收益资格。',
      levels: [],
      commissionRules: [
        '只有标注支持推广佣金的商品才会产生收益，其余商品不参与分佣。',
        '收益分为两级：好友下单，你拿一级佣金；好友的下级下单，你拿二级佣金。佣金比例以该商品预设比例为准，不会随分销等级额外上浮。',
        `订单确认完成后，佣金会先进入冻结保护期，等待 ${featureConfig.settleDays} 天，到期自动变为可提现余额。`,
        '如果订单发生退款、撤单，这笔订单对应的佣金会直接取消；已经结算到余额里的佣金，也会从可提现余额中扣除。'
      ],
      promotionWays: [
        '分享你的专属邀请页面到微信好友或微信群，好友通过你分享的邀请链接首次进入兴康明小程序并完成绑定，后续其订单都会归属到你的推广关系中，持续产生收益。',
        '保存邀请好友页面自带的专属推广海报，发给别人扫码绑定。'
      ],
      notices: [
        '禁止虚假宣传、夸大疗效或承诺治疗结果。',
        '禁止诱导用户进行不必要的消费。',
        '违规推广将冻结佣金并取消推广资格。'
      ],
      withdrawRules: [
        `提现门槛：满 ${Number((featureConfig.minWithdrawAmount / 100).toFixed(2))} 元即可申请提现；`,
        '提现渠道：支持微信零钱与银行卡提现；',
        `手续费：银行卡提现收取 ${Number((featureConfig.withdrawFeeRates.bank * 100).toFixed(4))}% 手续费，手续费最低 1 元；`,
        '申请后需等待审核，审核通过会安排打款。'
      ]
    }
  });
  } catch (error) {
    next(error);
  }
});

app.get('/api/v1/distribution/withdraw-bank-cards', authenticateWxToken, async (req, res) => {
  const cards = await query(
    `SELECT CAST(id AS CHAR) AS id, bank_name, account_name, last_four, account_no_encrypted IS NOT NULL AS has_account_no
     FROM withdraw_bank_cards WHERE user_id = ? ORDER BY last_withdraw_id DESC, id DESC`,
    [req.user.id]
  );
  res.set('Cache-Control', 'no-store').json({ code: 0, data: { list: cards.map(presentBankCard) } });
});

app.put('/api/v1/distribution/withdraw-bank-cards/:id', authenticateWxToken, async (req, res) => {
  try {
    const card = await transaction(async (conn) => {
      const existing = await lockBankCard(conn, req.user.id, req.params.id);
      const updated = validateBankCard(req.body, existing);
      await conn.execute(
        `UPDATE withdraw_bank_cards SET bank_name = ?, account_name = ?, account_no_encrypted = ?, last_four = ?
         WHERE user_id = ? AND id = ?`,
        [updated.bank_name, updated.account_name, updated.account_no_encrypted, updated.last_four, req.user.id, existing.id]
      );
      return presentBankCard({ id: existing.id, ...updated });
    });
    res.set('Cache-Control', 'no-store').json({ code: 0, data: card });
  } catch (error) {
    if (error.code !== 'ER_DUP_ENTRY') throw error;
    throw businessError('该银行卡已在历史列表中', 409);
  }
});

app.delete('/api/v1/distribution/withdraw-bank-cards/:id', authenticateWxToken, async (req, res) => {
  await transaction(async (conn) => {
    const card = await lockBankCard(conn, req.user.id, req.params.id);
    await conn.execute('DELETE FROM withdraw_bank_cards WHERE user_id = ? AND id = ?', [req.user.id, card.id]);
  });
  res.json({ code: 0, data: {} });
});

async function wechatAuthorizationHandler(req, res) {
  const feature = await getDistributionFeatureConfig();
  if (!feature.enableDistribution) throw businessError('分销功能已停用', 403);
  const distributor = await get("SELECT id FROM distributors WHERE user_id=? AND status='active'", [req.user.id]);
  if (!distributor) throw businessError('推广员账号未启用', 403);
  const data = await getWechatAuthorization(req.user.id, req.method === 'POST', undefined, req.user.openid);
  const { authorizationNumber, ...publicData } = data;
  res.set('Cache-Control', 'no-store').json({ code: 0, data: publicData });
}

app.get('/api/v1/distribution/withdraw-wechat-authorization', authenticateWxToken, wechatAuthorizationHandler);
app.post('/api/v1/distribution/withdraw-wechat-authorization', authenticateWxToken, wechatAuthorizationHandler);

app.post('/api/v1/distribution/withdraw', authenticateWxToken, async (req, res) => {
  const { amount, method = 'wechat', bankInfo, bankCardId } = req.body;
  const withdrawAmount = Number(amount);
  if (!Number.isSafeInteger(withdrawAmount) || withdrawAmount <= 0 || withdrawAmount > 2147483647) {
    return res.status(400).json({ code: 400, message: '提现金额无效' });
  }
  const isWechat = method === 'wechat';
  if (isWechat && process.env.WECHAT_WITHDRAW_ENABLED !== 'true') {
    return res.status(503).json({ code: 503, message: '微信零钱提现暂不可用，请选择银行卡' });
  }
  try {
    const featureConfig = await getDistributionFeatureConfig();
    if (!featureConfig.enableDistribution) {
      return res.status(403).json({ code: 403, message: '分销功能已停用' });
    }
    await settleEligibleDistributionCommissions(req.user.id);
    if (!['wechat', 'bank'].includes(method)) {
      return res.status(400).json({ code: 400, message: '提现方式不支持' });
    }
    const minAmount = featureConfig.minWithdrawAmount;
    if (withdrawAmount < minAmount) {
      return res.status(400).json({ code: 400, message: `最低提现金额为${(minAmount / 100).toFixed(2)}元` });
    }

    const newCard = !isWechat && bankCardId == null ? validateBankCard(bankInfo) : null;

    const bankFeeRate = Number(featureConfig.withdrawFeeRates?.bank || 0);
    const fee = method === 'bank' ? Math.max(Math.round(withdrawAmount * bankFeeRate), 100) : 0;
    const actualAmount = withdrawAmount - fee;
    if (actualAmount <= 0) {
      return res.status(400).json({ code: 400, message: '提现金额不足以支付手续费' });
    }
    const wechat = isWechat ? await prepareWechatWithdrawal(req.user.id, withdrawAmount, req.body, req.user.openid) : null;
    if (!wechat?.existing) await transaction(async (conn) => {
      const [distributors] = await conn.execute(
        `SELECT id, available_commission, status FROM distributors WHERE user_id = ? FOR UPDATE`,
        [req.user.id]
      );
      const dist = distributors[0];
      if (wechat && dist) {
        const [[existing]] = await conn.execute(`SELECT w.amount FROM wechat_withdraw_transfers t
          JOIN withdraw_records w ON w.id=t.withdraw_id WHERE t.user_id=? AND t.request_id=?`,
          [req.user.id, wechat.requestId]);
        if (existing) {
          if (Number(existing.amount) !== withdrawAmount) throw businessError('该请求编号已用于另一笔提现', 409);
          return;
        }
      }
      if (!dist) {
        const error = new Error('您不是推广员');
        error.statusCode = 400;
        throw error;
      }
      if (Number(dist.available_commission || 0) < withdrawAmount) {
        const error = new Error('余额不足');
        error.statusCode = 400;
        throw error;
      }
      if (dist.status !== 'active') {
        throw Object.assign(new Error('推广员账号未启用'), { statusCode: 403 });
      }
      const ledger = await readCommissionLedger(conn, dist.id, req.user.id);
      if (ledger.available !== Number(dist.available_commission) || ledger.available < withdrawAmount) {
        throw Object.assign(new Error('佣金账务不一致，请联系运营核对后再提现'), { statusCode: 409 });
      }

      const card = isWechat ? null : newCard || await lockBankCard(conn, req.user.id, bankCardId);
      const accountInfo = isWechat ? JSON.stringify({ method: 'wechat', label: '微信零钱' }) : bankWithdrawalSnapshot(card);
      const [result] = await conn.execute(
        `INSERT INTO withdraw_records (user_id, distributor_id, amount, fee, actual_amount, status, account_info)
         VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
        [req.user.id, isWechat ? dist.id : null, withdrawAmount, fee, actualAmount, accountInfo]
      );
      await conn.execute(
        `UPDATE distributors SET available_commission = available_commission - ? WHERE id = ?`,
        [withdrawAmount, dist.id]
      );
      if (wechat) await storeWechatWithdrawal(conn, result.insertId, req.user.id, wechat);
      else await storeSubmittedBankCard(conn, req.user.id, card, result.insertId);
      await notifyBusiness(conn, 'withdraw', result.insertId, 'submitted');
    });


    res.json({
      code: 0,
      message: '申请提现成功，等待管理员审批',
      data: { amount: withdrawAmount, fee, actualAmount, method }
    });
  } catch (error) {
    if (!error.statusCode) console.error('Distribution withdraw error:', error.code || error.name);
    const statusCode = Number(error.statusCode || 500);
    res.status(statusCode).json({ code: statusCode, message: statusCode === 500 ? '申请失败' : error.message });
  }
});

async function handleDistributionWithdrawRecords(req, res) {
  try {
    const allRecords = await getDistributionWithdrawRecordList(req.user.id);
    const { page, pageSize } = req.query;
    const hasPagination = page !== undefined || pageSize !== undefined;
    const total = allRecords.length;
    let list = allRecords;
    let resolvedPage = 1;
    let resolvedPageSize = total;
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '20'), 10) || 20));
      const offset = (resolvedPage - 1) * resolvedPageSize;
      list = allRecords.slice(offset, offset + resolvedPageSize);
    }
    res.json({
      code: 0,
      message: 'success',
      data: {
        list,
        ...(hasPagination ? {
          total,
          page: resolvedPage,
          pageSize: resolvedPageSize,
          hasMore: (resolvedPage - 1) * resolvedPageSize + list.length < total
        } : {})
      }
    });
  } catch (error) {
    console.error('Get distribution withdraw records error:', error);
    res.status(500).json({ code: 500, message: '获取提现记录失败' });
  }
}

app.get('/api/v1/distribution/withdraws', authenticateWxToken, handleDistributionWithdrawRecords);
app.get('/api/v1/distribution/withdraw-records', authenticateWxToken, handleDistributionWithdrawRecords);

// 22. WeChat Home Stats (GET)
app.get('/api/v1/home/stats', async (req, res) => {
  try {
    const BASE_DISPLAY_PATIENTS = 4000;
    const patientCountRow = await get(`SELECT COUNT(*) as count FROM patients`);
    const realPatientCount = Number(patientCountRow?.count || 0);
    const displayPatientCount = BASE_DISPLAY_PATIENTS + (Number.isFinite(realPatientCount) && realPatientCount > 0 ? realPatientCount : 0);
    const storeCountRow = await get(`SELECT COUNT(*) as count FROM stores WHERE status = 'open'`);
    // Calculate satisfaction rate dynamically from average rating in evaluations table
    const avgRatingRow = await get(`SELECT COUNT(*) as count, AVG(rating) as avg FROM appointment_evaluations`);
    const backendReferralRetentionDays = await getBackendReferralRetentionDays();
    const satisfaction = avgRatingRow?.avg == null
      ? null : Math.round((Number(avgRatingRow.avg) / 5) * 100);

    res.json({
      code: 0,
      message: 'success',
      data: {
        patientCount: displayPatientCount,
        storeCount: storeCountRow ? storeCountRow.count : 0,
        satisfaction,
        totalPatients: displayPatientCount,
        satisfactionRate: satisfaction,
        reviewCount: Number(avgRatingRow?.count || 0),
        backendReferralRetentionDays
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取首页统计失败' });
  }
});

// 1) 获取与客服的聊天记录
app.get('/api/v1/im/messages', authenticateWxToken, async (req, res) => {
  try {
    const result=await transaction(async conn=>{
      const patient=await resolveImPatient(req.user.id,req.query.patientId,conn);
      const [messages]=await conn.execute("SELECT id,sender,sender_name AS senderName,text,DATE_FORMAT(created_at,'%H:%i') AS time,is_read AS isRead FROM im_messages WHERE patient_id=? ORDER BY created_at ASC",[patient.id]);
      await conn.execute("UPDATE im_messages SET is_read=1 WHERE patient_id=? AND sender='doctor' AND is_read=0",[patient.id]);
      return {messages,patient};
    });
    let imPatientName = result.patient.name || '';
    if (!imPatientName && result.patient.relation === 'self') {
      const ownerUser = await get(`SELECT nickname FROM users WHERE id = ?`, [req.user.id]);
      imPatientName = ownerUser?.nickname || '';
    }
    res.json({code:0,message:'success',data:result.messages,conversation:{patientId:String(result.patient.id),patientName:imPatientName}});
  } catch(error) {
    if(error.statusCode===404 && !req.query.patientId)return res.json({code:0,data:[]});
    res.status(error.statusCode || 500).json({code:error.statusCode || 500,message:error.statusCode?error.message:'获取消息失败'});
  }
});
app.get('/api/v1/im/unread-count', authenticateWxToken, async (req,res)=>{
  try {
    const patient=await resolveImPatient(req.user.id,req.query.patientId);
    const row=await get("SELECT COUNT(*) AS count FROM im_messages WHERE patient_id=? AND sender='doctor' AND is_read=0",[patient.id]);
    res.json({code:0,data:{unread:Number(row.count)}});
  }catch(error){
    if(error.statusCode===404 && !req.query.patientId)return res.json({code:0,data:{unread:0}});
    res.status(error.statusCode || 500).json({code:error.statusCode || 500,message:error.statusCode?error.message:'获取未读消息数量失败'});
  }
});
app.post('/api/v1/im/send', authenticateWxToken, async(req,res)=>{
  try {
    const text=await validateImText(req.body?.text, req.user.id);
    const id=await transaction(async conn=>{
      const patient=await resolveImPatient(req.user.id,req.body.patientId,conn);
      const [message]=await conn.execute("INSERT INTO im_messages(patient_id,sender,sender_name,text,is_read) VALUES(?,'patient',?,?,0)",[patient.id,patient.name,text]);
      return message.insertId;
    });
    res.json({code:0,message:'发送成功',data:{id:String(id)}});
  }catch(error){res.status(error.statusCode || 500).json({code:error.statusCode || 500,message:error.statusCode?error.message:'发送失败'});}
});

// 3) 获取维护记录
app.get('/api/v1/treatment/device-maintenance', authenticateWxToken, async (req, res) => {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    const patientDevice = patient ? await resolvePatientDeviceForPatient(patient, req.query.treatmentId) : null;
    const params = [];
    let sql = `SELECT * FROM device_maintenance WHERE 1 = 0`;
    if (patientDevice && !isPlaceholderTreatmentRecord(patientDevice)) {
      sql = `SELECT * FROM device_maintenance WHERE patient_device_id = ?`;
      params.push(patientDevice.id);
      if (scope.isSelfScope) {
        sql += ` OR (user_id = ? AND patient_device_id IS NULL)`;
        params.push(req.user.id);
      }
    } else if (scope.isSelfScope) {
      sql = `SELECT * FROM device_maintenance WHERE user_id = ?`;
      params.push(req.user.id);
    } else {
      return res.json({ code: 0, message: 'success', list: [], total: 0 });
    }
    sql += ` ORDER BY service_date DESC`;
    const records = await query(
      sql,
      params
    );
    const mapped = records.map(r => ({
      id: r.id.toString(),
      treatmentId: r.treatment_id ? r.treatment_id.toString() : '',
      patientDeviceId: r.patient_device_id ? r.patient_device_id.toString() : '',
      date: formatDate(r.service_date),
      type: r.service_type,
      description: r.description || '',
      cost: r.cost || 0
    }));
    res.json({ code: 0, message: 'success', list: mapped, total: mapped.length });
  } catch (error) {
    console.error('Get device maintenance error:', error);
    res.status(500).json({ code: 500, message: '获取维护记录失败' });
  }
});

// 4) 获取设备反馈记录
app.get('/api/v1/treatment/device-feedback', authenticateWxToken, async (req, res) => {
  try {
    const scope = await resolvePatientScope(req);
    const patient = scope.primaryPatient;
    const patientDevice = patient ? await resolvePatientDeviceForPatient(patient, req.query.treatmentId) : null;
    const params = [];
    let sql = `SELECT * FROM device_feedback WHERE 1 = 0`;
    if (patientDevice && !isPlaceholderTreatmentRecord(patientDevice)) {
      sql = `SELECT * FROM device_feedback WHERE patient_device_id = ?`;
      params.push(patientDevice.id);
      if (scope.isSelfScope) {
        sql += ` OR (user_id = ? AND patient_device_id IS NULL)`;
        params.push(req.user.id);
      }
    } else if (scope.isSelfScope) {
      sql = `SELECT * FROM device_feedback WHERE user_id = ?`;
      params.push(req.user.id);
    } else {
      return res.json({ code: 0, message: 'success', list: [], total: 0 });
    }
    sql += ` ORDER BY created_at DESC`;
    const records = await query(
      sql,
      params
    );
    const mapped = records.map(r => ({
      id: r.id.toString(),
      treatmentId: r.treatment_id ? r.treatment_id.toString() : '',
      patientDeviceId: r.patient_device_id ? r.patient_device_id.toString() : '',
      date: formatDate(r.created_at),
      rating: r.rating || 5,
      content: r.feedback_desc,
      status: r.status,
      reply: r.reply_content || null
    }));
    res.json({ code: 0, message: 'success', list: mapped, total: mapped.length });
  } catch (error) {
    console.error('Get device feedback error:', error);
    res.status(500).json({ code: 500, message: '获取反馈记录失败' });
  }
});

// 5) 提交使用反馈
app.post('/api/v1/treatment/feedback', authenticateWxToken, async (req, res) => {
  const { rating, content, patientId, treatmentId } = req.body;
  if (!content) {
    return res.status(400).json({ code: 400, message: '反馈内容不能为空' });
  }
  try {
    const patient = await resolveUserPatient(req, 'body');
    const patientDevice = patient ? await resolvePatientDeviceForPatient(patient, treatmentId) : null;
    const result = await run(
      `INSERT INTO device_feedback (user_id, patient_device_id, treatment_id, rating, feedback_desc, status) VALUES (?, ?, ?, ?, ?, 'pending')`,
      [req.user.id, patientDevice ? patientDevice.id : null, patientDevice ? patientDevice.bind_treatment_record_id || null : null, rating || 5, content]
    );
    res.json({
      code: 0,
      message: 'success',
      data: {
        id: result.id.toString(),
        date: formatDate(new Date()),
        rating: rating || 5,
        content: content,
        reply: null
      }
    });
  } catch (error) {
    console.error('Submit device feedback error:', error);
    res.status(500).json({ code: 500, message: '提交反馈失败' });
  }
});

// 6) 获取科普直播列表
app.get('/api/v1/live/rooms', async (req, res) => {
  try {
    const { page, pageSize } = req.query;
    const hasPagination = page !== undefined || pageSize !== undefined;
    let total = 0;
    let resolvedPage = 1;
    let resolvedPageSize = 0;
    let limitSql = '';
    if (hasPagination) {
      resolvedPage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
      resolvedPageSize = Math.min(50, Math.max(1, Number.parseInt(String(pageSize || '15'), 10) || 15));
      const countRow = await get(`SELECT COUNT(*) AS total FROM live_rooms`);
      total = Number(countRow?.total || 0);
      limitSql = `LIMIT ${resolvedPageSize} OFFSET ${(resolvedPage - 1) * resolvedPageSize}`;
    }
    const rooms = await query(`SELECT * FROM live_rooms ORDER BY start_time DESC ${limitSql}`);
    const mapped = rooms.map(r => {
      let pIds = [];
      try {
        pIds = typeof r.product_ids === 'string' ? JSON.parse(r.product_ids) : (r.product_ids || []);
      } catch (e) {
        pIds = [];
      }
      let tags = [];
      try {
        tags = typeof r.tags === 'string' ? JSON.parse(r.tags) : (r.tags || ['科普', '健康']);
      } catch (e) {
        tags = ['科普', '健康'];
      }
      return {
        id: r.id.toString(),
        title: r.title,
        cover: r.cover_url,
        wechatRoomId: r.wechat_room_id ? String(r.wechat_room_id) : '',
        anchorName: r.anchor_name,
        anchorAvatar: publicAvatar(r.anchor_avatar),
        status: r.status,
        startTime: r.start_time,
        endTime: r.end_time || null,
        viewerCount: r.viewer_count || 0,
        replayUrl: r.replay_url || '',
        productIds: pIds,
        description: r.description || '',
        tags: tags
      };
    });
    res.json({
      code: 0,
      message: 'success',
      list: mapped,
      total: hasPagination ? total : mapped.length,
      ...(hasPagination ? {
        page: resolvedPage,
        pageSize: resolvedPageSize,
        hasMore: (resolvedPage - 1) * resolvedPageSize + mapped.length < total
      } : {})
    });
  } catch (error) {
    console.error('Get live rooms error:', error);
    res.status(500).json({ code: 500, message: '获取直播列表失败' });
  }
});

// 7) 获取直播间详情
app.get('/api/v1/live/rooms/:id', async (req, res) => {
  try {
    const r = await get(`SELECT * FROM live_rooms WHERE id = ?`, [req.params.id]);
    if (!r) {
      return res.status(404).json({ code: 404, message: '直播不存在' });
    }
    let pIds = [];
    try {
      pIds = typeof r.product_ids === 'string' ? JSON.parse(r.product_ids) : (r.product_ids || []);
    } catch (e) {
      pIds = [];
    }
    let tags = [];
    try {
      tags = typeof r.tags === 'string' ? JSON.parse(r.tags) : (r.tags || ['科普', '健康']);
    } catch (e) {
      tags = ['科普', '健康'];
    }
    res.json({
      code: 0,
      message: 'success',
      data: {
        id: r.id.toString(),
        title: r.title,
        cover: r.cover_url,
        wechatRoomId: r.wechat_room_id ? String(r.wechat_room_id) : '',
        anchorName: r.anchor_name,
        anchorAvatar: publicAvatar(r.anchor_avatar),
        status: r.status,
        startTime: r.start_time,
        endTime: r.end_time || null,
        viewerCount: r.viewer_count || 0,
        replayUrl: r.replay_url || '',
        productIds: pIds,
        description: r.description || '',
        tags: tags
      }
    });
  } catch (error) {
    console.error('Get live room detail error:', error);
    res.status(500).json({ code: 500, message: '获取直播详情失败' });
  }
});

export default app;
