import { completeAfterSalesAdjustment } from '../after-sales-adjustment.js';
import { installCommunityReportRoutes } from '../community-notifications.js';
import { publishPatientMessage } from '../im-socket.js';
import { resolveImPatient } from '../im-access.js';
import { notifyAppointmentStatus, notifyConsultationCompleted, notifyScheduleImpact, notifyAvailabilityImpact, notifyFittingDateChange, notifyFollowupCompleted } from '../clinical-notifications.js';
import { writeNotification, notifyBusiness, runAndNotify } from '../notification-center.js';
import { getWecomAppointmentConfig, postWecomWebhook, triggerWecomAppointmentPaidNotification, validateWecomWebhookUrl } from '../wecom-notifier.js';
import { getPublicOrigin as buildRequestOrigin } from '../public-urls.js';
import { completeFittingTreatment } from '../fulfillment-treatment.js';
import { readDistributionTrends } from '../distribution-trends.js';
import { installTemporaryRuntimeCleanup } from '../temporary-runtime-cleanup/index.js';
import { recordReschedule, parseRescheduleHistory } from '../appointment-reschedule-history.js';
import { nextAppointmentNumber } from '../appointment-number.js';
import { readScopedPromoters, promoterReadScope, commissionReadScope, relationReadScope, withdrawalReadScope, wholeWalletScope } from '../distribution-read-scope.js';
import { appointmentReadScope, patientReadScope, orderReadScope, dataStoreScope, medicalReadScope, treatmentReadScope, followupReadScope, doctorReadScope, storeReadScope, userReadScope, auditReadScope } from '../data-read-scope.js';
import { attachDataScope, validateDataScope, parseDataScope, personalScope } from '../data-scope.js';
import { dashboardScope, dashboardAppointmentScope, dashboardOrderScope } from '../dashboard-scope.js';
import { readChargeOperator, chargeAmount, lockChargeAppointment, prepareCharge, settleCharge, settleOnlineCharge, queueCancelledChargeRefunds, submitChargeRefund, syncChargeRefund } from '../appointment-charges.js';
import { reviewRefund, syncRefund, registerOfflineRefund } from '../refunds.js';
import { resolveArticlePublisher } from '../article-publisher.js';
import { publicAvatar } from '../brand-avatar.js';
import { syncDirectChildrenSecondLevel } from '../distribution-relationships.js';
import { assertFutureAppointmentTime, lockAppointmentChange, RESCHEDULABLE_STATUSES, TERMINAL_STATUSES, assertAppointmentFeesPaid, orderCoversAppointmentFees, assertConsultationAllowed, settlePaidAppointmentOrder } from '../appointment-workflow.js';
import { patientAccessScope, orderAccessScope, fulfillmentAccessScope, readPagination } from '../admin-scope.js';
import { lockFulfillmentCase } from '../fulfillment-guard.js';
import { readFulfillmentClinical, resolveFulfillmentMedicalRecord } from '../fulfillment-clinical.js';
import { registerDeliveryWorkflow } from '../delivery-workflow.js';
import { signPrivateUploadResponses, registerPrivateUpload, privateUploadPath, canReadPrivateUpload } from '../private-uploads.js';
import { validateProduct } from '../product-validation.js';
import { hasAdminPermission, requiredAdminPermissions } from '../admin-permissions.js';
import { snapshotReferralOrder, attachBoundBackendReferral } from '../backend-referrals.js';
import { registerBackendPromoterAdmin } from '../backend-promoter-admin.js';
import { cancelPendingProductOrder, finalizePaidProductOrder, createPendingDistributionCommission } from './client.js';
import { createPaidFulfillment } from '../paid-fulfillment.js';
import { readStoreReport } from '../operations-report.js';
import { readPatientActivity } from '../patient-activity.js';
import express from 'express';
import { createAsyncRouter } from '../async-router.js';
import jwt from 'jsonwebtoken';
import { publicWithdrawAccount, withdrawStatus, businessError, settleCommissions, readCommissionLedger } from '../distribution-ledger.js';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { query, get, run, rawQuery, transaction, autoUpdateExpiredAppointments, syncDatabaseSchema } from '../db.js';
import { generateUniquePatientNo } from '../patientNo.js';
import { setUserMembership, syncUserMembership } from '../membership.js';
import {
  JWT_SECRET,
  checkStoreIsOpen,
  authenticateToken,
  getPrimaryPatientForUser,
  getScopedPatientIdsForUser,
  verifyPatientAccess,
  verifyUserAccess,
  maskPhone,
  logAdminAction,
  hashPassword,
  verifyPassword,
  formatShanghaiDate,
  formatShanghaiDateTime,
  decryptPII,
  encryptPII,
  escapeHtml
} from '../helpers.js';
import { getWechatNotificationSettings, sendWechatSubscribeMessage } from '../wechatSubscribe.js';
import { notificationConfigKey, validateNotificationConfig, WECHAT_NOTIFICATION_EVENTS } from '../wechat-notification-config.js';
import { getWechatMiniAccessToken } from '../wechatMiniToken.js';
import {
  closeOrderByOutTradeNo,
  createMicroPay,
  createNativePayment,
  createWechatRefund,
  getMissingWechatPayConfig,
  inspectWechatPayConfig,
  queryMicroPayOrderByOutTradeNo,
  queryOrderByOutTradeNo
} from '../wechatPay.js';

const app = createAsyncRouter();
installTemporaryRuntimeCleanup(app, authenticateToken);
app.use(signPrivateUploadResponses);
registerBackendPromoterAdmin(app);
registerDeliveryWorkflow(app);

app.get('/api/admin/reports/store', authenticateToken, async (req, res) => {
  try {
    res.json({ code: 200, data: await readStoreReport(req.user, req.query) });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '报表读取失败' });
  }
});
const PAID_ORDER_STATUSES = ['paid', 'shipping', 'shipped', 'processing', 'completed'];
const PAID_ORDER_STATUSES_SQL = PAID_ORDER_STATUSES.map(status => `'${status}'`).join(', ');
const APPOINTMENT_TYPES = new Set(['first', 'followup', 'adjust']);
const assignedStoreIds = (user) => [...new Set((user?.store_ids || []).map(Number).filter(Number.isInteger))];
const canAccessStore = (user, storeId) => user?.role === 'super_admin' || assignedStoreIds(user).includes(Number(storeId));
const storeInScope = (user, column = 'store_id') => {
  if (user?.role === 'super_admin') return { sql: '1=1', params: [] };
  const storeIds = assignedStoreIds(user);
  if (!storeIds.length) return { sql: '1=0', params: [] };
  return { sql: `${column} IN (${storeIds.map(() => '?').join(',')})`, params: storeIds };
};

const isExportRequest = (req) => req.query.is_export === '1' || req.query.is_export === 1;
const formatAdminPhone = (phone, showFull = false) => {
  const decrypted = decryptPII(phone);
  return showFull ? decrypted : maskPhone(decrypted);
};

async function buildPatientPhoneSearchClause(searchText, { patientAlias = 'p', userAlias = 'u', includeUserPhone = true, scope = { sql: '1=1', params: [] } } = {}) {
  const raw = String(searchText || '').trim();
  if (!raw) return { sql: '1=1', params: [] };
  const digits = raw.replace(/[\s-]/g, '');
  const clauses = [];
  const params = [];
  if (digits.length === 11 && /^\d{11}$/.test(digits)) {
    const encrypted = encryptPII(digits);
    clauses.push(`${patientAlias}.phone = ?`);
    params.push(encrypted);
    if (includeUserPhone) {
      clauses.push(`${userAlias}.phone = ?`);
      params.push(encrypted);
    }
  }
  if (/^\d{3,11}$/.test(digits)) {
    const rows = await query(
      `SELECT ${patientAlias}.id, ${patientAlias}.phone${includeUserPhone ? `, ${userAlias}.phone AS user_phone` : ''}
       FROM patients ${patientAlias}
       ${includeUserPhone ? `LEFT JOIN users ${userAlias} ON ${patientAlias}.user_id = ${userAlias}.id` : ''}
       WHERE ${scope.sql}`,
      scope.params
    );
    const matchedIds = rows
      .filter(r => decryptPII(r.phone || '').includes(digits) || (includeUserPhone && decryptPII(r.user_phone || '').includes(digits)))
      .map(r => r.id);
    if (matchedIds.length > 0) {
      clauses.push(`${patientAlias}.id IN (${matchedIds.map(() => '?').join(',')})`);
      params.push(...matchedIds);
    }
  } else {
    const like = `%${raw}%`;
    clauses.push(`(${patientAlias}.phone NOT LIKE 'det:%' AND ${patientAlias}.phone LIKE ?)`);
    params.push(like);
    if (includeUserPhone) {
      clauses.push(`(${userAlias}.phone NOT LIKE 'det:%' AND ${userAlias}.phone LIKE ?)`);
      params.push(like);
    }
  }
  return { sql: clauses.length ? `(${clauses.join(' OR ')})` : '1=0', params };
}

const normalizeAppointmentType = (type) => {
  const value = String(type || 'first').trim();
  return APPOINTMENT_TYPES.has(value) ? value : null;
};

const formatDateOnly = (value) => {
  const text = String(value || '').trim();
  if (!text) return '';
  const matched = text.match(/^(\d{4}-\d{2}-\d{2})/);
  if (matched) return matched[1];
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return text;
  return formatShanghaiDate(date);
};

const isSecretSetting = key => /secret|password|private_key|api_v[23]_key|access_token|refresh_token|webhook_url/i.test(key);

function ensureOperationPermission(req, res) {
  if (!hasAdminPermission(req.user, requiredAdminPermissions(req.method, req.route?.path, req.permissionContext || req))) {
    res.status(403).json({ code: 403, message: '没有此操作的权限' });
    return false;
  }
  return true;
}



async function normalizeAdminStoreIds(value) {
  const rawIds = Array.isArray(value) ? value : [];
  const storeIds = [...new Set(rawIds.map(Number).filter(Number.isInteger).filter(id => id > 0))];
  if (!storeIds.length) return [];
  const rows = await query(`SELECT id FROM stores WHERE id IN (${storeIds.map(() => '?').join(',')})`, storeIds);
  if (rows.length !== storeIds.length) {
    const error = new Error('包含不存在的门店');
    error.statusCode = 400;
    throw error;
  }
  return storeIds;
}

async function assertAdminStoreAssignment(roleId, storeIds, allStores = false) {
  const role = await get('SELECT code FROM roles WHERE id = ?', [roleId]);
  if (!role) {
    const error = new Error('角色不存在');
    error.statusCode = 400;
    throw error;
  }

}

function normalizeSqlStatement(sql) {
  const normalized = String(sql || '').trim();
  if (!normalized) {
    const error = new Error('SQL 语句不能为空');
    error.statusCode = 400;
    throw error;
  }

  const withoutTrailingSemicolon = normalized.replace(/;\s*$/, '').trim();
  if (!withoutTrailingSemicolon) {
    const error = new Error('SQL 语句不能为空');
    error.statusCode = 400;
    throw error;
  }

  if (withoutTrailingSemicolon.includes(';')) {
    const error = new Error('一次只允许执行一条 SQL 语句');
    error.statusCode = 400;
    throw error;
  }

  return withoutTrailingSemicolon;
}

function resolveSqlOperation(sql) {
  const match = String(sql || '').trim().match(/^([a-zA-Z]+)/);
  return match ? match[1].toUpperCase() : '';
}

function ensureReadonlySql(operation) {
  const allowedOperations = new Set(['SELECT', 'SHOW', 'DESC', 'DESCRIBE', 'EXPLAIN']);
  if (!allowedOperations.has(operation)) {
    const error = new Error('只支持查询类 SQL，不允许执行写入或结构变更语句');
    error.statusCode = 400;
    throw error;
  }
}

function formatSqlExecutionResult(result, operation) {
  if (Array.isArray(result)) {
    const rows = result.slice(0, 500);
    const columns = rows.length
      ? Object.keys(rows.reduce((acc, row) => Object.assign(acc, row || {}), {}))
      : [];
    return {
      mode: 'rows',
      operation,
      columns,
      rows,
      rowCount: result.length,
      truncated: result.length > rows.length
    };
  }

  return {
    mode: 'result',
    operation,
    affectedRows: Number(result?.affectedRows || 0),
    insertId: result?.insertId ?? null,
    changedRows: Number(result?.changedRows || 0),
    warningStatus: Number(result?.warningStatus || 0),
    info: result?.info || ''
  };
}

const TABLE_COMMENT_FALLBACKS = {
  users: '小程序用户主表，保存登录账号、昵称、手机号、会员等级等信息',
  patients: '患者档案表，保存患者基础资料、病历号、性别、年龄、身份证等信息',
  user_patient_links: '用户与患者关系表，标记本人、配偶、父母、子女等关联关系',
  admin_users: '后台管理员账号表，保存后台登录账号、角色、门店归属等信息',
  roles: '后台角色表，定义超级管理员、门店管理员、医生等角色',
  permissions: '角色权限资源表，定义每个角色可访问的功能点',
  stores: '门店表，保存门店名称、地址、营业时间、状态等信息',
  store_features: '门店特色标签表，例如停车、监测、热门等标签',
  store_hours: '门店营业时间表，支持按时段维护营业时间',
  doctors: '医生档案表，保存医生姓名、头衔、简介、专业方向等信息',
  doctor_store_mapping: '医生与门店关联表，表示医生在哪些门店坐诊',
  schedules: '排班表，保存医生某日某门店的出诊排班',
  appointments: '预约表，保存用户/患者预约挂号记录',
  medical_records: '病历表，保存诊断、处方、主诉等就诊记录',
  appointment_evaluations: '预约评价表，保存用户对医生或就诊体验的评分',
  treatment_records: '治疗记录表，保存设备适配、治疗状态、调整计划等信息',
  patient_devices: '患者设备表，保存患者绑定的阻鼾器或治疗设备信息',
  device_adjustments: '设备调整记录表，保存参数调整历史',
  wearing_logs: '佩戴日志表，保存患者每日佩戴、VAS痛感、疼痛部位、AHI 等数据',
  device_feedback: '设备反馈表，保存患者提交的设备使用反馈',
  device_maintenance: '设备维护表，保存维护保养记录',
  ess_assessments: 'ESS 量表评估表，保存嗜睡量表评分与风险等级',
  snore_assessments: '鼾声评估表，保存鼾声分析结果与风险等级',
  products: '商品表，保存商城和分销商品信息',
  product_categories: '商品分类表，保存商城商品分类',
  orders: '订单表，保存商城订单、支付、发货、退款等信息',
  order_items: '订单明细表，保存订单中的商品项',
  coupons: '优惠券模板表，保存优惠券规则',
  user_coupons: '用户优惠券表，保存用户领取和使用状态',
  distributors: '分销员表，保存分销资格、邀请码、佣金等信息',
  distribution_relationships: '分销上下级关系表，保存邀请绑定关系',
  distribution_orders: '分销订单佣金表，保存订单佣金拆分与结算状态',
  withdraw_records: '提现记录表，保存佣金提现申请和审核状态',
  community_posts: '患者社区帖子表，保存发帖内容',
  community_comments: '患者社区评论表，保存帖子评论和回复',
  content_banners: '轮播图内容表，保存首页轮播图配置',
  content_articles: '科普文章表，保存文章内容',
  content_categories: '文章分类表，保存文章分类配置',
  live_rooms: '直播间表，保存直播活动与房间信息',
  user_notifications: '用户通知表，保存小程序站内通知消息',
  im_messages: '客服 IM 消息表，保存用户与客服聊天记录',
  mini_program_logs: '小程序日志表，保存小程序端上报的调试与错误日志',
  audit_logs: '后台审计日志表，保存管理员关键操作记录',
  system_settings: '系统设置表，保存预约、分销、支付、模板消息等配置项',
  points_logs: '积分流水表，保存用户积分变动记录',
  wechat_subscribe_logs: '微信订阅消息日志表，保存发送记录与结果'
};

const COLUMN_COMMENT_FALLBACKS = {
  id: '主键 ID',
  user_id: '关联用户 ID',
  patient_id: '关联患者 ID',
  doctor_id: '关联医生 ID',
  store_id: '关联门店 ID',
  order_id: '关联订单 ID',
  schedule_id: '关联排班 ID',
  appointment_id: '关联预约 ID',
  role_id: '关联角色 ID',
  product_id: '关联商品 ID',
  category_id: '关联分类 ID',
  coupon_id: '关联优惠券 ID',
  name: '名称',
  nickname: '昵称',
  username: '登录账号',
  phone: '手机号，可能为加密存储',
  openid: '微信小程序用户唯一标识',
  avatar_url: '头像图片地址',
  gender: '性别，通常 1=男，2=女，0=未知',
  age: '年龄',
  birthday: '生日',
  id_card: '身份证号，可能为加密存储',
  patient_no: '患者病历号',
  card_no: '就诊卡号或展示病历号',
  relation: '与主账号关系，如 self、spouse、parent、child',
  status: '状态字段',
  created_at: '创建时间',
  updated_at: '更新时间',
  deleted_at: '删除时间',
  title: '标题',
  content: '内容',
  description: '描述信息',
  remark: '备注',
  note: '备注说明',
  code: '编码或业务编号',
  price: '价格，通常单位为分或元',
  pay_amount: '实际支付金额',
  total_amount: '总金额',
  quantity: '数量',
  amount: '金额',
  score: '评分或得分',
  total_score: '总分',
  risk_level: '风险等级',
  source: '来源渠道',
  source_type: '来源类型',
  start_time: '开始时间',
  end_time: '结束时间',
  appointment_date: '预约日期',
  appointment_time: '预约时间',
  visit_date: '就诊日期',
  due_date: '到期日期',
  start_date: '开始日期',
  end_date: '结束日期',
  pay_at: '支付时间',
  completed_at: '完成时间',
  open_time: '营业开始时间',
  close_time: '营业结束时间',
  image_url: '图片地址',
  cover_url: '封面图片地址',
  file_url: '文件地址',
  url: '链接地址',
  api_url: '接口地址',
  message: '消息内容',
  event: '事件名称',
  level: '日志等级',
  key_name: '配置键名',
  key_value: '配置值',
  action: '操作动作',
  target_type: '操作对象类型',
  target_id: '操作对象 ID',
  ip_address: '来源 IP 地址'
};

function inferTableComment(tableName, tableComment) {
  const current = String(tableComment || '').trim();
  if (current) return current;
  return TABLE_COMMENT_FALLBACKS[tableName] || '暂无表说明';
}

function inferColumnComment(columnName, columnComment) {
  const current = String(columnComment || '').trim();
  if (current) return current;
  return COLUMN_COMMENT_FALLBACKS[columnName] || '暂无字段说明';
}

async function getBookingIntervalMinutes() {
  const row = await get(`SELECT key_value FROM system_settings WHERE key_name = 'booking_interval'`);
  const interval = Number(row?.key_value || 30);
  return Number.isFinite(interval) && interval > 0 ? interval : 30;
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
  for (let slotStart = startMins; slotStart < endMins; slotStart += safeInterval) {
    const slotEnd = Math.min(slotStart + safeInterval, endMins);
    if (slotStart < lunchEndMins && slotEnd > lunchStartMins) {
      continue;
    }
    const startH = Math.floor(slotStart / 60);
    const startM = slotStart % 60;
    const endH = Math.floor(slotEnd / 60);
    const endM = slotEnd % 60;
    slots.push(`${String(startH).padStart(2, '0')}:${String(startM).padStart(2, '0')}-${String(endH).padStart(2, '0')}:${String(endM).padStart(2, '0')}`);
  }
  return slots;
}

function getSlotStatusPriority(status) {
  if (status === 'available') return 3;
  if (status === 'full') return 2;
  if (status === 'disabled') return 1;
  return 0;
}

function mergeAdminDaySlots(slots = []) {
  const slotMap = new Map();
  slots.forEach((slot) => {
    const key = String(slot?.time || '').trim();
    if (!key) return;
    const existing = slotMap.get(key);
    if (!existing || getSlotStatusPriority(slot.status) > getSlotStatusPriority(existing.status)) {
      slotMap.set(key, slot);
    }
  });
  return Array.from(slotMap.values()).sort((a, b) => a.time.localeCompare(b.time));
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

function normalizePayMethod(method) {
  const value = String(method || '').trim();
  return ['wechat', 'wechat_native', 'wechat_micropay', 'cash', 'bank'].includes(value) ? value : null;
}

export async function finalizeAdminPaidOrder(order, paymentPayload = null) {
  await transaction(conn => finalizePaidProductOrder(conn, order, paymentPayload));
  return get(`SELECT * FROM orders WHERE id = ?`, [order.id]);
}

async function canAccessPaymentOrder(order, user) {
  if(user.read_data_scope) {
    const scope=orderReadScope(user,'o');
    return !!await get(`SELECT id FROM orders o WHERE o.id=? AND ${scope.sql}`,[order.id,...scope.params]);
  }
  if (user.role === 'super_admin') return true;
  const storeIds = assignedStoreIds(user);
  if (!storeIds.length) return false;
  if (order.appointment_id) {
    return !!await get(`SELECT id FROM appointments WHERE id=? AND store_id IN (${storeIds.map(() => '?').join(',')})`, [order.appointment_id, ...storeIds]);
  }
  try {
    const address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address) : order.shipping_address;
    return !!address?.storeId && storeIds.includes(Number(address.storeId));
  } catch { return false; }
}

const patientScope = patientAccessScope;

const orderScope = orderAccessScope;

async function requestAdminPayment(order, method, actorId, createPayment) {
  if (order.pay_method === 'wechat') throw Object.assign(new Error('该订单由用户在小程序支付，请勿重复发起现场收款'), { statusCode: 409 });
  const collector = await get('SELECT id,name,username FROM admin_users WHERE id=?', [actorId]);
  if (!collector) throw businessError('操作账号不存在，请重新登录', 403);
  // Persist intent and operator before contacting the channel, including uncertain responses.
  const marked = await run(`UPDATE orders SET wechat_prepay_id=COALESCE(wechat_prepay_id,'REQUESTING'),pay_method=?,
    collected_by_name=IF(collected_by_admin_id IS NULL,?,collected_by_name),
    collected_by_admin_id=COALESCE(collected_by_admin_id,?)
    WHERE id=? AND status='pending' AND COALESCE(pay_method,'')<>'wechat'
    AND (wechat_prepay_id IS NULL OR pay_method=?)`, [method, collector.name || collector.username, collector.id, order.id, method]);
  if (!marked.changes) throw Object.assign(new Error('订单状态或支付方式已变更，请刷新'), { statusCode: 409 });
  return transaction(async conn => {
    const [[current]] = await conn.execute('SELECT status FROM orders WHERE id=? FOR UPDATE', [order.id]);
    if (current?.status !== 'pending') throw Object.assign(new Error('订单状态已变更，请刷新'), { statusCode: 409 });
    return createPayment();
  });
}

const buildTreatmentDeviceSnapshot = (product) => ({
  id: product.id,
  name: product.name,
  imageUrl: product.image_url || '',
  price: Number(product.price || 0),
  description: product.description || ''
});

const safeJsonArray = (value) => {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch (error) {
    return [];
  }
};

const mapPatientSource = (source) => {
  const map = {
    '小程序': 'mini_app',
    '分销': 'distribution',
    '转介绍': 'referral',
    '门店': 'walk_in',
    '直播': 'live',
    mini_app: 'mini_app',
    distribution: 'distribution',
    referral: 'referral',
    walk_in: 'walk_in',
    live: 'live',
    admin: 'admin'
  };
  return map[source] || source || 'walk_in';
};

const getRolePermissions = async (roleId) => {
  const perms = await query(`SELECT permission_resource FROM permissions WHERE role_id = ?`, [roleId]);
  return perms.map(p => p.permission_resource);
};

function mapWechatLiveStatus(status) {
  const code = Number(status);
  if (code === 101) return 'live';
  if (code === 102) return 'upcoming';
  if ([103, 104, 105, 106, 107].includes(code)) return 'replay';
  return 'upcoming';
}

async function fetchWechatLiveRoom(roomId) {
  if (!/^\d+$/.test(String(roomId || ''))) {
    const err = new Error('微信直播间ID必须为纯数字');
    err.statusCode = 400;
    throw err;
  }
  const token = await getWechatMiniAccessToken();
  const response = await fetch(`https://api.weixin.qq.com/wxa/business/getliveinfo?access_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      action: 'get_by_ids',
      room_ids: [Number(roomId)]
    })
  });
  const data = await response.json();
  if (!response.ok || data.errcode) {
    const err = new Error(data.errmsg || '获取微信直播间信息失败');
    err.statusCode = 502;
    throw err;
  }

  const rawRoom = Array.isArray(data.room_info) ? data.room_info[0] : null;
  if (!rawRoom) {
    const err = new Error('未查询到对应微信直播间');
    err.statusCode = 404;
    throw err;
  }

  return {
    raw: rawRoom,
    title: rawRoom.name || rawRoom.title || '',
    coverUrl: rawRoom.cover_img || rawRoom.coverUrl || '',
    anchorName: rawRoom.anchor_name || rawRoom.anchorName || '',
    startTime: rawRoom.start_time ? formatShanghaiDateTime(new Date(Number(rawRoom.start_time) * 1000)) : '',
    endTime: rawRoom.end_time ? formatShanghaiDateTime(new Date(Number(rawRoom.end_time) * 1000)) : null,
    status: mapWechatLiveStatus(rawRoom.live_status)
  };
}

function isHttpUrl(value) {
  return /^https?:\/\//i.test(String(value || ''));
}

function normalizeWechatTimestamp(value) {
  if (!value) return 0;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 0;
  return Math.floor(date.getTime() / 1000);
}

async function uploadWechatMediaFromUrl(url) {
  if (!isHttpUrl(url)) {
    const err = new Error('直播封面不是可访问的图片URL，请填写微信素材media_id或可公网访问的图片地址');
    err.statusCode = 400;
    throw err;
  }

  const token = await getWechatMiniAccessToken();
  const imageResponse = await fetch(url);
  if (!imageResponse.ok) {
    const err = new Error('下载直播封面失败，无法上传到微信素材库');
    err.statusCode = 400;
    throw err;
  }

  const contentType = imageResponse.headers.get('content-type') || 'image/jpeg';
  const fileExt = contentType.includes('png') ? 'png' : contentType.includes('webp') ? 'webp' : 'jpg';
  const blob = new Blob([await imageResponse.arrayBuffer()], { type: contentType });
  const form = new FormData();
  form.append('media', blob, `live-cover.${fileExt}`);

  const mediaResponse = await fetch(`https://api.weixin.qq.com/cgi-bin/media/upload?access_token=${encodeURIComponent(token)}&type=image`, {
    method: 'POST',
    body: form
  });
  const mediaData = await mediaResponse.json();
  if (!mediaResponse.ok || mediaData.errcode || !mediaData.media_id) {
    const err = new Error(mediaData.errmsg || '上传微信直播封面素材失败');
    err.statusCode = 502;
    throw err;
  }

  return mediaData.media_id;
}

async function createWechatLiveRoom(payload) {
  const {
    title,
    cover_url,
    wechat_cover_media_id,
    wechat_share_media_id,
    anchor_name,
    wechat_anchor_wechat,
    start_time,
    end_time
  } = payload;

  const startTime = normalizeWechatTimestamp(start_time);
  const endTime = normalizeWechatTimestamp(end_time);
  if (!title || !anchor_name || !wechat_anchor_wechat || !startTime || !endTime) {
    const err = new Error('创建微信直播间缺少必填字段');
    err.statusCode = 400;
    throw err;
  }
  if (endTime <= startTime) {
    const err = new Error('直播结束时间必须晚于开始时间');
    err.statusCode = 400;
    throw err;
  }

  const token = await getWechatMiniAccessToken();
  const coverMediaId = wechat_cover_media_id || await uploadWechatMediaFromUrl(cover_url);
  const shareMediaId = wechat_share_media_id || coverMediaId;

  const response = await fetch(`https://api.weixin.qq.com/wxaapi/broadcast/room/create?access_token=${encodeURIComponent(token)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: title,
      coverImg: coverMediaId,
      shareImg: shareMediaId,
      startTime,
      endTime,
      anchorName: anchor_name,
      anchorWechat: wechat_anchor_wechat,
      type: 1,
      screenType: 0,
      closeLike: 0,
      closeGoods: 0,
      closeComment: 0,
      closeReplay: 0
    })
  });
  const data = await response.json();
  if (!response.ok || data.errcode) {
    const err = new Error(data.errmsg || '创建微信直播间失败');
    err.statusCode = 502;
    throw err;
  }

  return {
    roomId: String(data.roomId || data.room_id || ''),
    coverMediaId,
    shareMediaId
  };
}

const failedAttempts = new Map(); // source + username -> { count, lockUntil, updatedAt }
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const MAX_LOGIN_ATTEMPT_KEYS = 10000;

function cleanupLoginAttempts(now) {
  for (const [key, attempt] of failedAttempts) {
    if ((attempt.lockUntil && attempt.lockUntil <= now) || attempt.updatedAt + LOGIN_LOCK_MS <= now) {
      failedAttempts.delete(key);
    }
  }
}

function loginAttemptKey(req, username) {
  const source = req.ip || req.socket?.remoteAddress || 'unknown';
  return `${source}:${String(username || '').trim().toLowerCase()}`;
}

app.post('/api/admin/login', async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ code: 400, message: '用户名和密码不能为空' });
  }

  const now = Date.now();
  cleanupLoginAttempts(now);
  const attemptKey = loginAttemptKey(req, username);
  if (!failedAttempts.has(attemptKey) && failedAttempts.size >= MAX_LOGIN_ATTEMPT_KEYS) {
    return res.status(429).json({ code: 429, message: '登录请求过于频繁，请稍后重试' });
  }
  const attempt = failedAttempts.get(attemptKey) || { count: 0, lockUntil: 0, updatedAt: now };

  if (attempt.lockUntil > now) {
    const remainingMinutes = Math.ceil((attempt.lockUntil - now) / 60000);
    return res.status(429).json({
      code: 429,
      message: `账号已被临时锁定，请在 ${remainingMinutes} 分钟后重新尝试登录`
    });
  }

  try {
    const user = await get(
      `SELECT u.*, r.name as role_name, r.code as role_code, r.status as role_status, r.data_scope AS role_data_scope,
              d.name as doctor_name
       FROM admin_users u 
       JOIN roles r ON u.role_id = r.id 
       LEFT JOIN doctors d ON u.doctor_id = d.id
       WHERE u.username = ?`,
      [username]
    );

    if (!user || !verifyPassword(password, user.password_hash)) {
      attempt.count += 1;
      attempt.updatedAt = now;
      if (attempt.count >= 5) {
        attempt.lockUntil = now + LOGIN_LOCK_MS;
        failedAttempts.set(attemptKey, attempt);
        return res.status(429).json({
          code: 429,
          message: '密码错误次数过多，账号已临时锁定，请 15 分钟后再试'
        });
      }
      failedAttempts.set(attemptKey, attempt);
      return res.status(400).json({
        code: 400,
        message: `用户名或密码不正确（连续输入错误 5 次将被锁定，还剩 ${5 - attempt.count} 次机会）`
      });
    }

    if (user.status !== 'online') {
      return res.status(403).json({ code: 403, message: '该账号已被停用/禁用，请联系超级管理员' });
    }
    if (user.role_status === 'inactive') {
      return res.status(403).json({ code: 403, message: '该账号所属角色已禁用，请联系超级管理员' });
    }

    // Reset failed attempts
    failedAttempts.delete(attemptKey);

    // Update last login
    await run(`UPDATE admin_users SET last_login_at = CURRENT_TIMESTAMP WHERE id = ?`, [user.id]);

    // Write audit log
    await logAdminAction(user.id, 'login', 'admin', user.id, { username: user.username });
    await attachDataScope(user);
    const permissions = await getRolePermissions(user.role_id);
    const allStores = Number(user.all_stores) === 1;
    const assignedStores = await query(
      allStores
        ? 'SELECT id, name FROM stores ORDER BY id'
        : `SELECT s.id, s.name FROM admin_user_stores aus JOIN stores s ON s.id = aus.store_id
           WHERE aus.admin_user_id = ? ORDER BY s.id`,
      allStores ? [] : [user.id]
    );
    const storeIds = assignedStores.map(store => Number(store.id));

    const token = jwt.sign(
      { id: user.id, username: user.username, role: user.role_code, store_ids: storeIds, doctor_id: user.doctor_id || null, token_version: Number(user.token_version || 0) },
      JWT_SECRET,
      { expiresIn: '7d' }
    );

    res.json({
      code: 200,
      message: '登录成功',
      data: {
        token,
        user: {
          id: user.id,
          role_member_data_scope: user.role_member_data_scope,
          role_data_scope: user.role_data_scope,
          effective_data_scope: user.effective_data_scope,
          data_scope_source: user.data_scope_source,
          username: user.username,
          name: user.name,
          phone: user.phone,
          role_name: user.role_name,
          role_code: user.role_code,
          store_ids: storeIds,
          stores: assignedStores,
          all_stores: allStores,
          doctor_id: user.doctor_id,
          doctor_name: user.doctor_name,
          permissions
        }
      }
    });
  } catch (error) {
    console.error('Login Error:', error);
    res.status(500).json({ code: 500, message: '系统内部错误，请稍后再试' });
  }
});

// SMS authentication stays disabled until a real delivery provider is configured.
for (const path of ['/api/admin/send-code', '/api/admin/sms-login']) {
  app.post(path, (req, res) => res.status(503).json({
    code: 503, message: '短信登录尚未接入真实短信服务，请使用账号密码登录'
  }));
}

app.get('/api/admin/me', authenticateToken, async (req, res) => {
  try {
    const user = await get(
      `SELECT u.id, u.username, u.name, u.phone, u.all_stores, u.doctor_id, u.role_id, u.data_scope, r.data_scope AS role_data_scope,
              r.name as role_name, r.code as role_code,
              d.name as doctor_name, d.title as doctor_title
       FROM admin_users u 
       JOIN roles r ON u.role_id = r.id 
       LEFT JOIN doctors d ON u.doctor_id = d.id
       WHERE u.id = ?`,
      [req.user.id]
    );
    if (!user) {
      return res.status(404).json({ code: 404, message: '用户不存在' });
    }
    user.all_stores = Number(user.all_stores) === 1;
    user.stores = await query(
      user.all_stores
        ? 'SELECT id, name FROM stores ORDER BY id'
        : `SELECT s.id, s.name FROM admin_user_stores aus JOIN stores s ON s.id = aus.store_id
           WHERE aus.admin_user_id = ? ORDER BY s.id`,
      user.all_stores ? [] : [user.id]
    );
    user.store_ids = user.stores.map(store => Number(store.id));
    await attachDataScope(user);
    user.permissions = await getRolePermissions(user.role_id);
    res.json({ code: 200, data: user });
  } catch (error) {
    res.status(500).json({ code: 500, message: '系统错误' });
  }
});

app.post('/api/admin/logout', authenticateToken, async (req, res) => {
  await run('UPDATE admin_users SET token_version = token_version + 1 WHERE id = ?', [req.user.id]);
  res.json({ code: 200, message: '已安全退出登录' });
});

app.put('/api/admin/profile', authenticateToken, async (req, res) => {
  const { name, phone } = req.body;
  try {
    await run(
      `UPDATE admin_users SET name = ?, phone = ? WHERE id = ?`,
      [name || '', phone || '', req.user.id]
    );
    res.json({ code: 200, message: '个人资料修改成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '修改个人资料失败' });
  }
});

app.put('/api/admin/change-password', authenticateToken, async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  if (typeof oldPassword !== 'string' || typeof newPassword !== 'string' || !oldPassword ||
      oldPassword.length > 1024 || newPassword.length < 6 || newPassword.length > 1024 || !newPassword.trim()) {
    return res.status(400).json({ code: 400, message: '请输入原密码，新密码长度须为6至1024位且不能全为空格' });
  }
  try {
    await transaction(async conn => {
      const [[user]] = await conn.execute('SELECT password_hash FROM admin_users WHERE id=? FOR UPDATE', [req.user.id]);
      if (!user) throw businessError('用户不存在',404);
      if (!verifyPassword(oldPassword,user.password_hash)) throw businessError('原始密码不正确',400);
      await conn.execute('UPDATE admin_users SET password_hash=? WHERE id=?',[hashPassword(newPassword),req.user.id]);
    });
    res.json({ code: 200, message: '密码修改成功' });
  } catch (error) {
    console.error(error);
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '修改密码失败' });
  }
});

// ----------------------------------------
// 2. DASHBOARD / STATS
// ----------------------------------------
app.get('/api/admin/dashboard/lists', authenticateToken, async (req, res) => {
  try {
    const appointmentsScope = appointmentReadScope(req.user, 'a');
    const ordersScope = orderReadScope(req.user, 'o');
    const appointments = await query(`SELECT a.id, p.name AS patient_name, p.gender AS patient_gender,
      d.name AS doctor_name, a.appointment_time, a.status FROM appointments a
      JOIN patients p ON p.id=a.patient_id JOIN doctors d ON d.id=a.doctor_id
      WHERE a.appointment_date=CURDATE() AND ${appointmentsScope.sql}
      ORDER BY a.appointment_time, a.id LIMIT 5`, appointmentsScope.params);
    const orders = await query(`SELECT o.id, o.order_no, o.pay_amount, o.status FROM orders o
      WHERE ${ordersScope.sql} ORDER BY o.created_at DESC, o.id DESC LIMIT 5`, ordersScope.params);
    for (const order of orders) {
      order.items = await query('SELECT product_name FROM order_items WHERE order_id=? ORDER BY id', [order.id]);
    }
    res.json({ code: 200, data: { appointments, orders } });
  } catch (error) {
    console.error('Dashboard lists error:', error);
    res.status(500).json({ code: 500, message: '获取看板列表失败' });
  }
});

app.get('/api/admin/dashboard/stats', authenticateToken, async (req, res) => {
  const range = req.query.range || 'month'; // 'today', 'week', 'month'
  
  if (!['today', 'week', 'month'].includes(range)) return res.status(400).json({ code: 400, message: '统计范围不正确' });
  const storeInScope = (user, column = 'store_id') => {
    if (column === 'm.store_id') return medicalReadScope(user, 'm');
    if (column === 'a.store_id') return appointmentReadScope(user, 'a');
    const scope = appointmentReadScope(user, 'scope_a');
    return { sql: `id IN (SELECT scope_a.id FROM appointments scope_a WHERE ${scope.sql})`, params: scope.params };
  };

  let dateFilterAppt = `appointment_date >= DATE_FORMAT(CURDATE(), '%Y-%m-01') AND appointment_date < DATE_ADD(LAST_DAY(CURDATE()), INTERVAL 1 DAY)`;
  let dateFilterOrder = `pay_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01') AND pay_at < DATE_ADD(LAST_DAY(CURDATE()), INTERVAL 1 DAY)`;
  let dateFilterPatient = `created_at >= DATE_FORMAT(CURDATE(), '%Y-%m-01') AND created_at < DATE_ADD(LAST_DAY(CURDATE()), INTERVAL 1 DAY)`;
  
  let prevDateFilterAppt = `appointment_date >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01') AND appointment_date < DATE_FORMAT(CURDATE(), '%Y-%m-01')`;
  let prevDateFilterOrder = `pay_at >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01') AND pay_at < DATE_FORMAT(CURDATE(), '%Y-%m-01')`;
  let prevDateFilterPatient = `created_at >= DATE_FORMAT(DATE_SUB(CURDATE(), INTERVAL 1 MONTH), '%Y-%m-01') AND created_at < DATE_FORMAT(CURDATE(), '%Y-%m-01')`;
  
  let periodLabel = '本月';

  if (range === 'today') {
    dateFilterAppt = `appointment_date = CURDATE()`;
    dateFilterOrder = `DATE(pay_at) = CURDATE()`;
    dateFilterPatient = `DATE(created_at) = CURDATE()`;
    
    prevDateFilterAppt = `appointment_date = DATE_SUB(CURDATE(), INTERVAL 1 DAY)`;
    prevDateFilterOrder = `DATE(pay_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)`;
    prevDateFilterPatient = `DATE(created_at) = DATE_SUB(CURDATE(), INTERVAL 1 DAY)`;
    
    periodLabel = '今日';
  } else if (range === 'week') {
    dateFilterAppt = `YEARWEEK(appointment_date, 1) = YEARWEEK(CURDATE(), 1)`;
    dateFilterOrder = `YEARWEEK(pay_at, 1) = YEARWEEK(CURDATE(), 1)`;
    dateFilterPatient = `YEARWEEK(created_at, 1) = YEARWEEK(CURDATE(), 1)`;
    
    prevDateFilterAppt = `YEARWEEK(appointment_date, 1) = YEARWEEK(DATE_SUB(CURDATE(), INTERVAL 1 WEEK), 1)`;
    prevDateFilterOrder = `YEARWEEK(pay_at, 1) = YEARWEEK(DATE_SUB(CURDATE(), INTERVAL 1 WEEK), 1)`;
    prevDateFilterPatient = `YEARWEEK(created_at, 1) = YEARWEEK(DATE_SUB(CURDATE(), INTERVAL 1 WEEK), 1)`;
    
    periodLabel = '本周';
  }

  try {
    const readCash = async (filter, group = false) => {
      const orderScope = orderReadScope(req.user, 'o');
      const scope = ` AND ${orderScope.sql}`;
      const scopeParams = orderScope.params;
      const dateFormat = range === 'today' ? '%H:00' : '%Y-%m-%d';
      const receiptDate = group ? `DATE_FORMAT(pay_at, '${dateFormat}')` : 'NULL';
      const refundDate = group ? `DATE_FORMAT(refund_at, '${dateFormat}')` : 'NULL';
      const appointmentFilter = appointmentReadScope(req.user, 'a');
      const appointmentScope = ` AND ${appointmentFilter.sql}`;
      const appointmentParams = appointmentFilter.params;
      return query(`SELECT ${group ? 'date' : 'NULL AS date'}, COALESCE(SUM(amount), 0) AS total FROM (
        SELECT ${receiptDate} AS date, pay_amount AS amount FROM orders o WHERE pay_at IS NOT NULL AND ${filter}${scope}
        UNION ALL
        SELECT ${refundDate} AS date, -pay_amount AS amount FROM orders o WHERE status = 'refunded' AND ${filter.replaceAll('pay_at', 'refund_at')}${scope}
        UNION ALL
        SELECT ${receiptDate.replaceAll('pay_at','c.paid_at')} AS date, c.consult_fee+c.deposit_amount AS amount
        FROM appointment_charges c JOIN appointments a ON a.id=c.appointment_id
        WHERE c.paid_at IS NOT NULL AND ${filter.replaceAll('pay_at','c.paid_at')}${appointmentScope}
        UNION ALL
        SELECT ${refundDate.replaceAll('refund_at','r.refunded_at')} AS date, -r.amount
        FROM appointment_charge_refunds r JOIN appointment_charges c ON c.id=r.charge_id JOIN appointments a ON a.id=c.appointment_id
        WHERE r.status='refunded' AND ${filter.replaceAll('pay_at','r.refunded_at')}${appointmentScope}
      ) cash ${group ? 'GROUP BY date ORDER BY date DESC' : ''}`,
      [...scopeParams, ...scopeParams, ...appointmentParams, ...appointmentParams]);
    };
    const [revRow] = await readCash(dateFilterOrder);
    const [prevRevRow] = await readCash(prevDateFilterOrder);
    const revenue = Number(revRow.total);
    const prevRevenue = Number(prevRevRow.total);

    // 2. Appointments count (Current & Previous)
    let apptSql = `SELECT COUNT(*) as count FROM appointments WHERE ${dateFilterAppt}`;
    let prevApptSql = `SELECT COUNT(*) as count FROM appointments WHERE ${prevDateFilterAppt}`;
    const apptParams = [];
    const prevApptParams = [];
    if (dashboardScope(req.user).kind !== 'all') {
      const scope = storeInScope(req.user);
      apptSql += ` AND ${scope.sql}`;
      prevApptSql += ` AND ${scope.sql}`;
      apptParams.push(...scope.params);
      prevApptParams.push(...scope.params);
    }
    const apptRow = await get(apptSql, apptParams);
    const prevApptRow = await get(prevApptSql, prevApptParams);
    const appointments = apptRow.count || 0;
    const prevAppointments = prevApptRow.count || 0;

    // 3. New Patients count (Current & Previous)
    let patientSql = `SELECT COUNT(*) as count FROM patients WHERE ${dateFilterPatient}`;
    let prevPatientSql = `SELECT COUNT(*) as count FROM patients WHERE ${prevDateFilterPatient}`;
    const patientParams = [];
    const prevPatientParams = [];
    const patientFilter = patientReadScope(req.user, 'scope_p');
    const patientWhere = ` AND id IN (SELECT scope_p.id FROM patients scope_p WHERE ${patientFilter.sql})`;
    patientSql += patientWhere;
    prevPatientSql += patientWhere;
    patientParams.push(...patientFilter.params);
    prevPatientParams.push(...patientFilter.params);
    const patientRow = await get(patientSql, patientParams);
    const prevPatientRow = await get(prevPatientSql, prevPatientParams);
    const newPatients = patientRow.count || 0;
    const prevNewPatients = prevPatientRow.count || 0;

    // 4. Visit rate (completed / total appointments) (Current & Previous)
    let completedApptSql = `SELECT COUNT(*) as count FROM appointments WHERE status IN ('completed', 'arrived', 'settled') AND ${dateFilterAppt}`;
    let prevCompletedApptSql = `SELECT COUNT(*) as count FROM appointments WHERE status IN ('completed', 'arrived', 'settled') AND ${prevDateFilterAppt}`;
    const completedApptParams = [];
    const prevCompletedApptParams = [];
    if (dashboardScope(req.user).kind !== 'all') {
      const scope = storeInScope(req.user);
      completedApptSql += ` AND ${scope.sql}`;
      prevCompletedApptSql += ` AND ${scope.sql}`;
      completedApptParams.push(...scope.params);
      prevCompletedApptParams.push(...scope.params);
    }
    const completedApptRow = await get(completedApptSql, completedApptParams);
    const prevCompletedApptRow = await get(prevCompletedApptSql, prevCompletedApptParams);
    const completedAppts = completedApptRow.count || 0;
    const prevCompletedAppts = prevCompletedApptRow.count || 0;
    const visitRate = appointments > 0 ? Math.round((completedAppts / appointments) * 100) : 0;
    const prevVisitRate = prevAppointments > 0 ? Math.round((prevCompletedAppts / prevAppointments) * 100) : 0;

    // Helper to calculate comparison trend percentage
    const calculateTrend = (curr, prev) => {
      if (prev === 0) {
        if (curr === 0) return { trend: '0%', trendType: 'neutral' };
        return { trend: '+100%', trendType: 'up' };
      }
      const diff = curr - prev;
      const pct = Math.round((diff / Math.abs(prev)) * 100);
      if (pct === 0) return { trend: '0%', trendType: 'neutral' };
      if (pct > 0) {
        return { trend: `+${pct}%`, trendType: 'up' };
      } else {
        return { trend: `${pct}%`, trendType: 'down' };
      }
    };

    const apptTrendInfo = calculateTrend(appointments, prevAppointments);
    const revenueTrendInfo = calculateTrend(revenue, prevRevenue);
    const patientTrendInfo = calculateTrend(newPatients, prevNewPatients);
    
    const rateTrendInfo = calculateTrend(visitRate, prevVisitRate);

    // 5. Department distribution based on appointment counts
    let deptSql = `
      SELECT d.specialty as name, COUNT(*) as count 
      FROM appointments a
      JOIN doctors d ON a.doctor_id = d.id
      WHERE ${dateFilterAppt.replaceAll('appointment_date', 'a.appointment_date')}
    `;
    const deptParams = [];
    if (dashboardScope(req.user).kind !== 'all') {
      const scope = storeInScope(req.user, 'a.store_id');
      deptSql += ` AND ${scope.sql}`;
      deptParams.push(...scope.params);
    }
    deptSql += ` GROUP BY d.specialty`;
    const deptRows = await query(deptSql, deptParams);
    
    let totalApptsAll = 0;
    deptRows.forEach(r => totalApptsAll += r.count);
    
    const colors = ['#3B6BF5', '#5A85F5', '#1A9D5C', '#F5A623', '#8B5CF6'];
    const depts = deptRows.map((r, idx) => ({
      name: r.name,
      percent: totalApptsAll > 0 ? Math.round((r.count / totalApptsAll) * 100) : 0,
      color: colors[idx % colors.length]
    })).sort((a, b) => b.percent - a.percent);



    let docSql = `SELECT COUNT(*) as count FROM doctors WHERE status = 1`;
    const docParams = [];
    if (dashboardScope(req.user).kind !== 'all') {
      const scope = storeInScope(req.user, 'm.store_id');
      docSql = `
        SELECT COUNT(DISTINCT d.id) as count 
        FROM doctors d 
        JOIN doctor_store_mapping m ON d.id = m.doctor_id 
        WHERE d.status = 1 AND ${scope.sql}
      `;
      docParams.push(...scope.params);
    }
    if (dashboardScope(req.user).kind === 'self') {
      const ownAppointment = appointmentReadScope(req.user, 'own_appt');
      docSql = `SELECT COUNT(*) AS count FROM doctors d WHERE d.status=1 AND (d.id=? OR EXISTS(SELECT 1 FROM appointments own_appt WHERE own_appt.doctor_id=d.id AND ${ownAppointment.sql}))`;
      docParams.splice(0, docParams.length, Number(req.user.doctor_id)||0, ...ownAppointment.params);
    }
    const onlineDoctorsRow = await get(docSql, docParams);
    const onlineDoctors = onlineDoctorsRow.count || 0;

    // 6. Chart: Appointments grouped by date/time based on range
    let apptTrendSql = '';
    const apptTrendParams = [];
    if (range === 'today') {
      apptTrendSql = `
        SELECT appointment_time as date, COUNT(*) as count 
        FROM appointments 
        WHERE appointment_date = CURDATE()
      `;
      if (dashboardScope(req.user).kind !== 'all') {
        const scope = storeInScope(req.user);
        apptTrendSql += ` AND ${scope.sql}`;
        apptTrendParams.push(...scope.params);
      }
      apptTrendSql += `
        GROUP BY appointment_time 
        ORDER BY appointment_time DESC
      `;
    } else if (range === 'week') {
      apptTrendSql = `
        SELECT DATE_FORMAT(appointment_date, '%Y-%m-%d') as date, COUNT(*) as count 
        FROM appointments 
        WHERE YEARWEEK(appointment_date, 1) = YEARWEEK(CURDATE(), 1)
      `;
      if (dashboardScope(req.user).kind !== 'all') {
        const scope = storeInScope(req.user);
        apptTrendSql += ` AND ${scope.sql}`;
        apptTrendParams.push(...scope.params);
      }
      apptTrendSql += `
        GROUP BY appointment_date 
        ORDER BY appointment_date DESC
      `;
    } else { // month
      apptTrendSql = `
        SELECT DATE_FORMAT(appointment_date, '%Y-%m-%d') as date, COUNT(*) as count 
        FROM appointments 
        WHERE appointment_date >= DATE_FORMAT(CURDATE(), '%Y-%m-01') AND appointment_date <= LAST_DAY(CURDATE())
      `;
      if (dashboardScope(req.user).kind !== 'all') {
        const scope = storeInScope(req.user);
        apptTrendSql += ` AND ${scope.sql}`;
        apptTrendParams.push(...scope.params);
      }
      apptTrendSql += `
        GROUP BY appointment_date 
        ORDER BY appointment_date DESC
      `;
    }
    const appointmentTrends = await query(apptTrendSql, apptTrendParams);

    const revenueTrends = await readCash(dateFilterOrder, true);

    res.json({
      code: 200,
      data: {
        range,
        periodLabel,
        totalRevenue: revenue,
        totalAppointments: appointments,
        totalPatients: newPatients,
        visitRate: visitRate + '%',
        trends: {
          appointments: apptTrendInfo,
          revenue: revenueTrendInfo,
          patients: patientTrendInfo,
          visitRate: rateTrendInfo
        },
        departments: depts,
        onlineDoctors,
        appointmentTrends: appointmentTrends.reverse(),
        revenueTrends: revenueTrends.reverse()
      }
    });
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ code: 500, message: '获取看板统计数据失败' });
  }
});


// ----------------------------------------
// 3. APPOINTMENTS
// ----------------------------------------
// Business selectors expose only the fields needed by the owning workflow.
// They do not grant access to the store/doctor/account management endpoints.
for (const context of ['appointments', 'schedules', 'doctors']) {
  app.get(`/api/admin/${context}/options/stores`, authenticateToken, async (req, res) => {
    const scope = storeReadScope(req.user, 's.id');
    res.json({ code: 200, data: await query(`SELECT s.id, s.name FROM stores s WHERE ${scope.sql} ORDER BY s.id`, scope.params) });
  });
  app.get(`/api/admin/${context}/options/doctors`, authenticateToken, async (req, res) => {
    const scope = doctorReadScope(req.user, 'd');
    const params = [...scope.params];
    let where = scope.sql;
    if (req.query.store_id && req.query.store_id !== 'all') {
      where += ' AND EXISTS (SELECT 1 FROM doctor_store_mapping m WHERE m.doctor_id=d.id AND m.store_id=?)';
      params.push(req.query.store_id);
    }
    const rows = await query(`SELECT d.id, d.name, d.title, d.specialty, d.avatar_url, d.status, d.consult_fee, d.is_recommended FROM doctors d WHERE ${where} ORDER BY d.id`, params);
    const visibleStores = storeReadScope(req.user, 's.id');
    const mappings = rows.length ? await query(`SELECT m.doctor_id, s.id, s.name FROM doctor_store_mapping m JOIN stores s ON s.id=m.store_id WHERE m.doctor_id IN (${rows.map(() => '?').join(',')}) AND ${visibleStores.sql}`, [...rows.map(d => d.id), ...visibleStores.params]) : [];
    res.json({ code: 200, data: rows.map(d => ({ ...d, store_ids: mappings.filter(m => m.doctor_id === d.id).map(m => m.id), store_names: mappings.filter(m => m.doctor_id === d.id).map(m => m.name) })) });
  });
}
app.get('/api/admin/appointments/options/booking-settings', authenticateToken, async (req, res) => {
  const rows = await query("SELECT key_name, key_value FROM system_settings WHERE key_name IN ('require_deposit','deposit_amount','booking_interval')");
  res.json({ code: 200, data: Object.fromEntries(rows.map(r => [r.key_name, r.key_value])) });
});
const APPOINTMENT_REFERRAL_DOCTOR_NAME_SQL = `(SELECT COALESCE(NULLIF(d.nickname, ''), NULLIF(pa.login_name, ''), d.invite_code)
   FROM distributors d
   LEFT JOIN promoter_accounts pa ON pa.distributor_id = d.id
   WHERE d.id = a.referral_promoter_id AND (d.source_type = 'backend' OR d.user_id IS NULL)
   LIMIT 1)`;
const APPOINTMENT_CASHIER_ORDER_FIELDS_SQL = `
  (SELECT o.id FROM orders o WHERE o.appointment_id = a.id AND o.status NOT IN ('cancelled', 'refunded') ORDER BY o.id DESC LIMIT 1) AS cashier_order_id,
  (SELECT o.order_no FROM orders o WHERE o.appointment_id = a.id AND o.status NOT IN ('cancelled', 'refunded') ORDER BY o.id DESC LIMIT 1) AS cashier_order_no,
  (SELECT o.status FROM orders o WHERE o.appointment_id = a.id AND o.status NOT IN ('cancelled', 'refunded') ORDER BY o.id DESC LIMIT 1) AS cashier_order_status`;

const APPOINTMENT_REFERRAL_PROMOTER_NAME_SQL = `(SELECT COALESCE(NULLIF(d2.nickname, ''), NULLIF(pu2.nickname, ''), d2.invite_code)
   FROM users pu2
   LEFT JOIN distributors d2 ON d2.user_id = pu2.id
   WHERE pu2.id = a.referral_user_id
   LIMIT 1)`;

for (const context of ['orders', 'content', 'appointments']) {
  app.get(`/api/admin/${context}/options/products`, authenticateToken, async (req, res) => {
    const condition = context === 'content'
      ? "status='on' AND deleted_at IS NULL"
      : "status IN ('on', 'admin_only') AND deleted_at IS NULL";
    res.json({ code: 200, data: await query(`SELECT id, name, price, category, status FROM products WHERE ${condition} ORDER BY id`) });
  });
}
app.get('/api/admin/patients/options/followers', authenticateToken, async (req, res) => {
  const scope = dashboardScope(req.user);
  let where = 'u.id=?', params = [req.user.id];
  if (scope.kind === 'all') { where = '1=1'; params = []; }
  if (scope.kind === 'stores') {
    where = scope.stores.length ? `EXISTS (SELECT 1 FROM admin_user_stores aus WHERE aus.admin_user_id=u.id AND aus.store_id IN (${scope.stores.map(() => '?').join(',')}))` : '1=0';
    params = scope.stores;
  }
  res.json({ code: 200, data: await query(`SELECT u.id, u.name, u.username FROM admin_users u WHERE u.status='online' AND ${where} ORDER BY u.id`, params) });
});

app.get('/api/admin/orders/options/patients', authenticateToken, async (req, res) => {
  const scope = patientReadScope(req.user, 'p');
  const search = String(req.query.search || '').trim();
  if (!search) return res.json({ code: 200, data: [] });
  const phoneClause = await buildPatientPhoneSearchClause(search, { includeUserPhone: false, scope });
  const rows = await query(`SELECT p.id, p.name, p.phone FROM patients p WHERE ${scope.sql} AND (p.name LIKE ? OR ${phoneClause.sql}) ORDER BY p.id DESC LIMIT 30`, [...scope.params, '%' + search + '%', ...phoneClause.params]);
  res.json({ code: 200, data: rows.map(p => ({ ...p, phone: formatAdminPhone(p.phone || '') })) });
});

app.get('/api/admin/appointments', authenticateToken, async (req, res) => {
  const { date, tab, search, patient_id } = req.query;
  const page = req.query.page ? parseInt(req.query.page, 10) : null;
  const pageSize = req.query.pageSize ? parseInt(req.query.pageSize, 10) : 10;
  if (req.query.page !== undefined && (!Number.isSafeInteger(page) || page < 1)) {
    return res.status(400).json({ code: 400, message: '页码必须为正整数' });
  }
  if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    return res.status(400).json({ code: 400, message: '每页数量必须为1至200的整数' });
  }
  const allowedStatuses = new Set(['pending_payment', 'pending', 'waiting', 'checked_in', 'completed', 'arrived', 'no_show', 'cancelled']);
  if (req.query.status && !allowedStatuses.has(req.query.status)) {
    return res.status(400).json({ code: 400, message: '预约状态筛选值不正确' });
  }

  // 1. Build Base Where Clause
  let baseWhere = '';
  const baseParams = [];

  if (patient_id) {
    baseWhere += ` AND a.patient_id = ?`;
    baseParams.push(patient_id);
  }

  if (date && tab !== 'today') {
    if (date.includes(',')) {
      const [start, end] = date.split(',');
      if (start && end) {
        baseWhere += ` AND a.appointment_date >= ? AND a.appointment_date <= ?`;
        baseParams.push(start, end);
      }
    } else {
      baseWhere += ` AND a.appointment_date = ?`;
      baseParams.push(date);
    }
  }

  if (req.query.year) {
    baseWhere += ` AND a.appointment_date LIKE ?`;
    baseParams.push(`${req.query.year}%`);
  }

  if (req.query.month) {
    baseWhere += ` AND a.appointment_date LIKE ?`;
    baseParams.push(`${req.query.month}%`);
  }

  if (req.query.store_name) {
    baseWhere += ` AND a.store_name = ?`;
    baseParams.push(req.query.store_name);
  }

  if (req.query.doctor_name) {
    baseWhere += ` AND a.doctor_name = ?`;
    baseParams.push(req.query.doctor_name);
  }

  const apptPhoneClause = search ? await buildPatientPhoneSearchClause(String(search).trim(), { includeUserPhone: false }) : null;
  if (search) {
    baseWhere += ` AND (p.name LIKE ? OR ${apptPhoneClause.sql} OR a.doctor_name LIKE ? OR a.appointment_no LIKE ? OR a.referral_code LIKE ? OR EXISTS (SELECT 1 FROM distributors d WHERE d.id = a.referral_promoter_id AND (d.nickname LIKE ? OR d.invite_code LIKE ?)) OR EXISTS (SELECT 1 FROM users ru LEFT JOIN distributors rd ON rd.user_id = ru.id WHERE ru.id = a.referral_user_id AND (ru.nickname LIKE ? OR rd.nickname LIKE ? OR rd.invite_code LIKE ?)))`;
    const searchParam = `%${search}%`;
    baseParams.push(searchParam, ...apptPhoneClause.params, searchParam, searchParam, searchParam, searchParam, searchParam, searchParam, searchParam, searchParam);
  }

  const scope = appointmentReadScope(req.user, 'a');
  baseWhere += ` AND ${scope.sql}`;
  baseParams.push(...scope.params);

  // 2. Build Specific Where Clause for the queried list
  let listWhere = baseWhere;
  const listParams = [...baseParams];

  if (tab === 'today') {
    listWhere += ` AND a.appointment_date = CURDATE()`;
  } else if (tab === 'week') {
    listWhere += ` AND a.appointment_date >= '2026-05-25' AND a.appointment_date <= '2026-05-31'`;
  } else if (req.query.status) {
    const statusVal = req.query.status;
    if (statusVal === 'waiting') {
      listWhere += ` AND a.status IN ('confirmed', 'waiting', 'called')`;
    } else if (statusVal === 'completed') {
      listWhere += ` AND a.status IN ('completed', 'arrived', 'settled')`;
    } else if (statusVal === 'arrived') {
      listWhere += ` AND a.status IN ('arrived', 'settled')`;
    } else {
      listWhere += ` AND a.status = ?`;
      listParams.push(statusVal);
    }
  }

  try {
    await autoUpdateExpiredAppointments();
    if (page) {
      // Query list count
      const countSql = `
        SELECT COUNT(*) as total
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        WHERE 1=1 ${listWhere}
      `;
      const countRes = await get(countSql, listParams);
      const total = countRes ? countRes.total : 0;

      // Query status stats counts for frontend tab badges
      const statsSql = `
        SELECT a.status, COUNT(*) as count
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        WHERE 1=1 ${baseWhere}
        GROUP BY a.status
      `;
      const statsRows = await query(statsSql, baseParams);

      // Build today params dynamically
      let todayWhere = '';
      const todayParams = [];
      if (patient_id) { todayWhere += ` AND a.patient_id = ?`; todayParams.push(patient_id); }
      if (req.query.store_name) { todayWhere += ` AND a.store_name = ?`; todayParams.push(req.query.store_name); }
      if (req.query.doctor_name) { todayWhere += ` AND a.doctor_name = ?`; todayParams.push(req.query.doctor_name); }
      if (search) {
        todayWhere += ` AND (p.name LIKE ? OR ${apptPhoneClause.sql} OR a.doctor_name LIKE ? OR a.appointment_no LIKE ? OR a.referral_code LIKE ? OR EXISTS (SELECT 1 FROM distributors d WHERE d.id = a.referral_promoter_id AND (d.nickname LIKE ? OR d.invite_code LIKE ?)) OR EXISTS (SELECT 1 FROM users ru LEFT JOIN distributors rd ON rd.user_id = ru.id WHERE ru.id = a.referral_user_id AND (ru.nickname LIKE ? OR rd.nickname LIKE ? OR rd.invite_code LIKE ?)))`;
        const searchParam = `%${search}%`;
        todayParams.push(searchParam, ...apptPhoneClause.params, searchParam, searchParam, searchParam, searchParam, searchParam, searchParam, searchParam, searchParam);
      }
      const todayScope = appointmentReadScope(req.user, 'a');
      todayWhere += ` AND ${todayScope.sql}`;
      todayParams.push(...todayScope.params);

      const todayCountRes = await get(
        `SELECT COUNT(*) as total
         FROM appointments a
         JOIN patients p ON a.patient_id = p.id
         WHERE a.appointment_date = CURDATE() ${todayWhere}`,
        todayParams
      );
      const todayCount = todayCountRes ? todayCountRes.total : 0;

      const countsMap = {
        all: 0,
        today: todayCount,
        pending_payment: 0,
        pending: 0,
        waiting: 0,
        checked_in: 0,
        completed: 0,
        arrived: 0,
        no_show: 0,
        cancelled: 0
      };
      
      statsRows.forEach(row => {
        const status = row.status;
        const count = row.count || 0;
        if (status === 'pending_payment') countsMap.pending_payment += count;
        else if (status === 'pending') countsMap.pending += count;
        else if (['confirmed', 'waiting', 'called'].includes(status)) countsMap.waiting += count;
        else if (status === 'checked_in') countsMap.checked_in += count;
        else if (status === 'completed') countsMap.completed += count;
        else if (['arrived', 'settled'].includes(status)) {
          countsMap.arrived += count;
          countsMap.completed += count;
        }
        else if (status === 'no_show') countsMap.no_show += count;
        else if (status === 'cancelled') countsMap.cancelled += count;
      });

      const allCountRes = await get(
        `SELECT COUNT(*) as total
         FROM appointments a
         JOIN patients p ON a.patient_id = p.id
         WHERE 1=1 ${baseWhere}`,
        baseParams
      );
      countsMap.all = allCountRes ? allCountRes.total : 0;

      const offset = (page - 1) * pageSize;
      const dataSql = `
        SELECT a.*, ${APPOINTMENT_REFERRAL_DOCTOR_NAME_SQL} AS referral_doctor_name, ${APPOINTMENT_REFERRAL_PROMOTER_NAME_SQL} AS referral_promoter_name, ${APPOINTMENT_CASHIER_ORDER_FIELDS_SQL}, p.patient_no, p.name as patient_name, p.phone as patient_phone, p.gender as patient_gender, p.age as patient_age
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        WHERE 1=1 ${listWhere}
        ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `;
      const list = await query(dataSql, listParams);
      const maskedList = list.map(item => ({
        ...item,
        patient_phone: formatAdminPhone(item.patient_phone, isExportRequest(req))
      }));

      res.json({
        code: 200,
        data: {
          list: maskedList,
          total,
          counts: countsMap,
          page,
          pageSize
        }
      });
    } else {
      const dataSql = `
        SELECT a.*, ${APPOINTMENT_REFERRAL_DOCTOR_NAME_SQL} AS referral_doctor_name, ${APPOINTMENT_REFERRAL_PROMOTER_NAME_SQL} AS referral_promoter_name, ${APPOINTMENT_CASHIER_ORDER_FIELDS_SQL}, p.patient_no, p.name as patient_name, p.phone as patient_phone, p.gender as patient_gender, p.age as patient_age
        FROM appointments a
        JOIN patients p ON a.patient_id = p.id
        WHERE 1=1 ${listWhere}
        ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC
        LIMIT 200
      `;
      const list = await query(dataSql, listParams);
      const maskedList = list.map(item => ({
        ...item,
        patient_phone: formatAdminPhone(item.patient_phone, isExportRequest(req))
      }));
      res.json({ code: 200, data: maskedList });
    }
  } catch (error) {
    console.error('Failed to query appointments list:', error);
    res.status(500).json({ code: 500, message: '获取预约列表失败' });
  }
});

function assertChargeAccess(user, appointment) {
  if (!canAccessStore(user, appointment.store_id) ||
      (user.role === 'doctor' && Number(user.doctor_id) !== Number(appointment.doctor_id))) {
    throw businessError('您无权处理该预约', 403);
  }
}

async function adminChargeAppointment(req) {
  const appointment = await get('SELECT * FROM appointments WHERE id=?', [req.params.id]);
  if (!appointment) throw businessError('预约不存在', 404);
  if (req.user.read_data_scope) {
    const scope = appointmentReadScope(req.user, 'a');
    if (!await get(`SELECT a.id FROM appointments a WHERE a.id=? AND ${scope.sql}`, [appointment.id, ...scope.params])) throw businessError('预约不存在或无权查看', 404);
  } else assertChargeAccess(req.user, appointment);
  return appointment;
}

app.get('/api/admin/appointments/:id/charges', authenticateToken, async (req, res) => {
  const appointment = await adminChargeAppointment(req);
  const [charges, orders, patient] = await Promise.all([
    query('SELECT c.*,r.status AS refund_status,r.refund_no,r.amount AS refund_amount,r.refunded_by_admin_id,r.refunded_by_name,r.refund_requested_at,r.refunded_at FROM appointment_charges c LEFT JOIN appointment_charge_refunds r ON r.charge_id=c.id WHERE c.appointment_id=? ORDER BY c.id DESC', [appointment.id]),
    query('SELECT * FROM orders WHERE appointment_id=? ORDER BY id DESC', [appointment.id]),
    get('SELECT name FROM patients WHERE id=?', [appointment.patient_id])
  ]);
  const legacy = orders.find(order => !['cancelled','refunded'].includes(order.status) && orderCoversAppointmentFees(order, appointment))
    || (!charges.length && orders.find(order => orderCoversAppointmentFees(order, appointment)));
  const { id, status, consult_fee, deposit_amount } = appointment;
  res.json({ code: 200, data: { appointment: { id, status, consult_fee, deposit_amount, appointment_no: appointment.appointment_no, patient_name: patient?.name, doctor_name: appointment.doctor_name, store_name: appointment.store_name, appointment_date: formatDateOnly(appointment.appointment_date), appointment_time: appointment.appointment_time }, charges, legacy_order_id: legacy?.id || null } });
});

app.post('/api/admin/appointments/:id/charges', authenticateToken, async (req, res) => {
  const method = req.body.method;
  const paymentReference = String(req.body.payment_reference || '').trim();
  if (paymentReference.length > 128 || (method === 'offline' && !paymentReference)) {
    throw businessError('请填写线下收款凭证（最多128字）', 400);
  }
  if (!['cash', 'offline', 'wechat_native', 'wechat'].includes(method)) throw businessError('请选择有效的收费方式', 400);
  if (!['wechat_native', 'wechat'].includes(method) && req.body.payment_confirmed !== true) {
    throw businessError('请确认已实际收到款项', 400);
  }
  const charge = await transaction(async conn => {
    const appointment = await lockChargeAppointment(conn, req.params.id);
    assertChargeAccess(req.user, appointment);
    const row = await prepareCharge(conn, appointment, method, async () => {
      if (['wechat_native', 'wechat'].includes(method) && (await getMissingWechatPayConfig()).length) throw businessError('微信支付配置未完成', 503);
    });
    if (['wechat_native', 'wechat'].includes(method)) return row;
    return settleCharge(conn, appointment, row, null, paymentReference || null, { actorId:req.user.id, ip:req.ip });
  });
  if (method === 'wechat_native') {
    const result = charge.qr_code_url ? { code_url: charge.qr_code_url }
      : await createNativePayment({ subject: '预约收费', amount: chargeAmount(charge), outTradeNo: charge.charge_no });
    if (!charge.qr_code_url) await run("UPDATE appointment_charges SET qr_code_url=? WHERE id=? AND status='pending'", [result.code_url, charge.id]);
    res.json({ code: 200, data: { ...charge, code_url: result.code_url } });
    return;
  }
  res.json({ code: 200, data: charge });
});

app.post('/api/admin/appointments/:id/charges/:chargeId/sync', authenticateToken, async (req, res) => {
  const appointment = await adminChargeAppointment(req);
  const row = await get('SELECT * FROM appointment_charges WHERE id=? AND appointment_id=?', [req.params.chargeId, appointment.id]);
  if (!row) throw businessError('收费单不存在', 404);
  if (row.status !== 'pending' || !['wechat_native', 'wechat'].includes(row.payment_method)) {
    return res.json({ code: 200, data: row });
  }
  const result = await queryOrderByOutTradeNo(row.charge_no);
  if (result?.out_trade_no !== row.charge_no) throw businessError('支付单号不一致', 409);
  if (result.trade_state === 'SUCCESS') return res.json({ code: 200, data: await settleOnlineCharge(result) });
  if (['CLOSED', 'REVOKED', 'PAYERROR'].includes(result.trade_state)) {
    await transaction(async conn => {
      const current = await lockChargeAppointment(conn, appointment.id);
      assertChargeAccess(req.user, current);
      await conn.execute("UPDATE appointment_charges SET status='cancelled' WHERE id=? AND status='pending' AND paid_at IS NULL", [row.id]);
    });
    return res.json({ code: 200, data: await get('SELECT * FROM appointment_charges WHERE id=?', [row.id]) });
  }
  res.json({ code: 200, data: row });
});

app.post('/api/admin/appointments/:id/charges/:chargeId/refund', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  const reason = String(req.body.reason || '').trim();
  if (!reason || reason.length > 255) throw businessError('请填写退款原因（最多255字）', 400);
  const appointment = await adminChargeAppointment(req);
  const charge = await get('SELECT payment_method FROM appointment_charges WHERE id=? AND appointment_id=?', [req.params.chargeId, appointment.id]);
  if (!charge) throw businessError('收费单不存在', 404);
  if (['wechat','wechat_native'].includes(charge.payment_method) && (await getMissingWechatPayConfig()).length) {
    throw businessError('微信支付配置未完成', 503);
  }
  if (!['wechat','wechat_native'].includes(charge.payment_method) && req.body.offline_confirmed !== true) {
    throw businessError('请确认已完成线下退款', 400);
  }
  const data = await submitChargeRefund(appointment.id, req.params.chargeId, reason,
    row => assertChargeAccess(req.user, row), undefined, { actorId:req.user.id, ip:req.ip });
  res.json({ code: 200, data });
});

app.post('/api/admin/appointments/:id/charges/:chargeId/refund-sync', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  const appointment = await adminChargeAppointment(req);
  const data = await syncChargeRefund(appointment.id, req.params.chargeId);
  res.json({ code: 200, data });
});

app.get('/api/admin/appointments/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    await autoUpdateExpiredAppointments();
    let sql = `
      SELECT a.*,
             doc.name AS doctor_name,
             st.name AS store_name,
             ${APPOINTMENT_REFERRAL_DOCTOR_NAME_SQL} AS referral_doctor_name,
             ${APPOINTMENT_REFERRAL_PROMOTER_NAME_SQL} AS referral_promoter_name,
             ${APPOINTMENT_CASHIER_ORDER_FIELDS_SQL},
             p.patient_no, p.name as patient_name, p.phone as patient_phone, p.gender as patient_gender, p.age as patient_age, p.user_id as patient_user_id,
             p.medical_history as patient_medical_history, p.allergy_history as patient_allergy_history,
             COALESCE(ml.code, 'normal') AS member_level
      FROM appointments a
      JOIN patients p ON a.patient_id = p.id
      LEFT JOIN doctors doc ON a.doctor_id = doc.id
      LEFT JOIN stores st ON a.store_id = st.id
      LEFT JOIN users u ON p.user_id = u.id
      LEFT JOIN user_memberships um ON um.user_id = u.id
      LEFT JOIN member_levels ml ON ml.id = um.level_id
    `;
    const isNo = isNaN(id) || id.startsWith('BK');
    if (isNo) {
      sql += ` WHERE a.appointment_no = ?`;
    } else {
      sql += ` WHERE a.id = ?`;
    }
    const params = [id];
    const scope = appointmentReadScope(req.user, 'a');
    sql += ` AND ${scope.sql}`;
    params.push(...scope.params);
    const appt = await get(sql, params);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约记录不存在' });
    }
    appt.reschedule_history = parseRescheduleHistory(await query('SELECT * FROM appointment_reschedule_history WHERE appointment_id=? ORDER BY id DESC', [appt.id]));
    appt.patient_phone = formatAdminPhone(appt.patient_phone);
    const preExam = await get('SELECT * FROM appointment_pre_exams WHERE appointment_id = ?', [appt.id]);
    appt.pre_exam = preExam || null;
    const latestPreExam = await get(
      `SELECT pe.* 
       FROM appointment_pre_exams pe
       JOIN appointments a ON pe.appointment_id = a.id
       WHERE a.patient_id = ? AND ${scope.sql}
       ORDER BY pe.id DESC LIMIT 1`,
      [appt.patient_id, ...scope.params]
    );
    appt.latest_pre_exam = latestPreExam || null;

    const previousPreExam = await get(
      `SELECT pe.* 
       FROM appointment_pre_exams pe
       JOIN appointments a ON pe.appointment_id = a.id
       WHERE a.patient_id = ? AND a.id != ? AND ${scope.sql}
       ORDER BY pe.id DESC LIMIT 1`,
      [appt.patient_id, appt.id, ...scope.params]
    );
    appt.previous_pre_exam = previousPreExam || null;

    if (req.query.include_patient_summary === '1') {
      appt.patient_summary = await readPatientActivity(req.user, appt.patient_id);
    }

    res.json({ code: 200, data: appt });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取预约详情失败' });
  }
});

app.put('/api/admin/appointments/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { status, cancel_reason, store_id, doctor_id, date, period, time, symptom_desc } = req.body;

  try {
    let checkSql = `SELECT * FROM appointments`;
    const isNo = isNaN(id) || id.startsWith('BK');
    if (isNo) {
      checkSql += ` WHERE appointment_no = ?`;
    } else {
      checkSql += ` WHERE id = ?`;
    }
    const checkParams = [id];
    if (req.user.role !== 'super_admin') {
      const scope = storeInScope(req.user);
      checkSql += ` AND ${scope.sql}`;
      checkParams.push(...scope.params);
    }
    const appt = await get(checkSql, checkParams);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约记录不存在' });
    }
    if (req.user.role === 'doctor' && req.user.doctor_id && Number(appt.doctor_id) !== Number(req.user.doctor_id)) {
      return res.status(403).json({ code: 403, message: '您无权修改其他医生的预约' });
    }

    if (date || time || doctor_id || store_id) {
      const nextStoreId = Number(store_id || appt.store_id);
      const nextDoctorId = Number(doctor_id || appt.doctor_id);
      const nextDate = date || formatDate(appt.appointment_date);
      const nextTime = time || appt.appointment_time;
      const nextPeriod = period || (parseInt(String(nextTime).split(':')[0], 10) < 12 ? 'morning' : 'afternoon');
      assertFutureAppointmentTime(nextDate, nextTime);
      if (req.user.role !== 'super_admin' && !canAccessStore(req.user, nextStoreId)) {
        return res.status(403).json({ code: 403, message: '您无权改约到该门店' });
      }
      if (req.user.role === 'doctor' && req.user.doctor_id && nextDoctorId !== Number(req.user.doctor_id)) {
        return res.status(403).json({ code: 403, message: '医生账号不能将预约改约给其他医生' });
      }
      if (!await assertDoctorStoreMapping(nextDoctorId, nextStoreId)) {
        return res.status(400).json({ code: 400, message: '目标医生未绑定该门店，不能改约' });
      }

      const nextSchedule = await get(
        `SELECT * FROM doctor_schedules
         WHERE doctor_id = ? AND store_id = ? AND date = ? AND period = ? AND status = 'available'`,
        [nextDoctorId, nextStoreId, nextDate, nextPeriod]
      );
      if (!nextSchedule) {
        return res.status(400).json({ code: 400, message: '目标日期没有医生排班' });
      }
      const bookingInterval = await getBookingIntervalMinutes();
      if (!buildScheduleSlots(nextSchedule, bookingInterval).includes(nextTime)) {
        return res.status(400).json({ code: 400, message: '目标时段不在可约时段内' });
      }
      // Allow overbooking in admin panel, bypass capacity checks
      /*
      if (nextSchedule.booked_slots >= nextSchedule.total_slots && Number(nextSchedule.id) !== Number(appt.schedule_id)) {
        return res.status(400).json({ code: 400, message: '目标号源已满' });
      }

      const conflict = await get(
        `SELECT id FROM appointments
         WHERE id != ? AND doctor_id = ? AND appointment_date = ? AND appointment_time = ?
           AND status NOT IN ('cancelled', 'no_show')`,
        [appt.id, nextDoctorId, nextDate, nextTime]
      );
      if (conflict) {
        return res.status(400).json({ code: 400, message: '目标时段已有预约' });
      }
      */

      const doctorObj = await get(`SELECT * FROM doctors WHERE id = ?`, [nextDoctorId]);
      const storeObj = await get(`SELECT * FROM stores WHERE id = ?`, [nextStoreId]);
      await transaction(async (conn) => {
        const { current, schedules } = await lockAppointmentChange(conn, appt, nextSchedule.id);
        assertFutureAppointmentTime(nextDate, nextTime);
        if (!RESCHEDULABLE_STATUSES.has(current.status)) throw businessError('当前预约状态不支持改约', 409);
        const lockedSchedule = schedules.get(Number(nextSchedule.id));
        if (lockedSchedule.status !== 'available' || Number(lockedSchedule.doctor_id) !== nextDoctorId
          || Number(lockedSchedule.store_id) !== nextStoreId || formatDate(lockedSchedule.date) !== nextDate
          || lockedSchedule.period !== nextPeriod || !buildScheduleSlots(lockedSchedule, bookingInterval).includes(nextTime)) {
          throw businessError('目标排班已变更，请刷新后重试', 409);
        }
        if (Number(appt.schedule_id) !== Number(nextSchedule.id)) {
          await conn.execute(
            `UPDATE doctor_schedules SET booked_slots = GREATEST(0, booked_slots - 1) WHERE id = ?`,
            [appt.schedule_id]
          );
          await conn.execute(
            `UPDATE doctor_schedules SET booked_slots = booked_slots + 1 WHERE id = ?`,
            [nextSchedule.id]
          );
        }
        await conn.execute(
          `UPDATE appointments
           SET store_id = ?, doctor_id = ?, schedule_id = ?, appointment_date = ?, appointment_time = ?,
               status = ?, symptom_desc = COALESCE(?, symptom_desc),
               doctor_name = ?, doctor_title = ?, doctor_specialty = ?, doctor_avatar = ?, consult_fee = ?, store_name = ?,
               updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`,
          [
            nextStoreId,
            nextDoctorId,
            nextSchedule.id,
            nextDate,
            nextTime,
            current.status,
            symptom_desc || null,
            doctorObj ? doctorObj.name : appt.doctor_name,
            doctorObj ? doctorObj.title : appt.doctor_title,
            doctorObj ? doctorObj.specialty : appt.doctor_specialty,
            doctorObj ? doctorObj.avatar_url : appt.doctor_avatar,
            current.consult_fee,
            storeObj ? storeObj.name : appt.store_name,
            appt.id
          ]
        );
        await recordReschedule(conn, current, {
          ...current, store_id:nextStoreId, store_name:storeObj?.name || current.store_name,
          doctor_id:nextDoctorId, doctor_name:doctorObj?.name || current.doctor_name,
          schedule_id:nextSchedule.id, appointment_date:nextDate, appointment_time:nextTime
        }, 'admin', req.user.id);
        await notifyBusiness(conn, 'appointment', appt.id, 'rescheduled', {previous:current});
      });
      await logAdminAction(req.user.id, 'reschedule_appointment', 'appointment', appt.id, { nextDate, nextTime, nextDoctorId, nextStoreId });
      return res.json({ code: 200, message: '预约改约成功' });
    }

    const refundAction = req.body.refund_action;
    if (refundAction !== undefined && (!['refund', 'waive'].includes(refundAction) || !['cancelled', 'no_show'].includes(status))) throw businessError('退款处理方式无效', 400);
    if (refundAction === 'waive' && status !== 'no_show') throw businessError('只有未到诊预约可以选择无需退款', 400);
    const allowed = new Set(['pending', 'confirmed', 'checked_in', 'waiting', 'called', 'arrived', 'completed', 'cancelled', 'no_show']);
    if (!allowed.has(status)) throw businessError('不支持该预约状态操作', 400);
    await transaction(async conn => {
      const { current } = await lockAppointmentChange(conn, appt);
      if (current.status !== status && TERMINAL_STATUSES.has(current.status)) throw businessError('预约已结束，不能修改状态', 409);
      if (refundAction) {
        const [charges] = await conn.execute('SELECT * FROM appointment_charges WHERE appointment_id=? ORDER BY id FOR UPDATE', [current.id]);
        const paid = charges.filter(c => ['paid','refund_pending'].includes(c.status));
        if (refundAction === 'waive' && charges.some(c => ['refunding','refunded'].includes(c.status))) throw businessError('退款已经发起或完成，不能改为无需退款', 409);
        if (refundAction === 'refund' && charges.some(c => c.status === 'refund_waived')) throw businessError('该预约已确认无需退款', 409);
        if (refundAction === 'refund' && paid.some(c => !['wechat','wechat_native'].includes(c.payment_method)) && req.body.offline_confirmed !== true) throw businessError('请确认现金或线下款项已实际退还', 400);
        if (refundAction === 'refund' && paid.some(c => ['wechat','wechat_native'].includes(c.payment_method)) && (await getMissingWechatPayConfig()).length) throw businessError('微信支付配置未完成', 503);
        const [[legacy]] = await conn.execute("SELECT id FROM orders WHERE appointment_id=? AND status NOT IN ('cancelled','refunded') LIMIT 1", [current.id]);
        if (legacy) throw businessError('该预约有关联订单，请先按原订单流程处理', 409);
        if (refundAction === 'waive') {
          const operator = await readChargeOperator(conn, req.user.id);
          await conn.execute("UPDATE appointment_charge_refunds r JOIN appointment_charges c ON c.id=r.charge_id SET r.status='waived',r.waived_by_admin_id=?,r.waived_by_name=?,r.waived_at=CURRENT_TIMESTAMP WHERE c.appointment_id=? AND r.status='pending'", [operator.id,operator.name,current.id]);
          await conn.execute("UPDATE appointment_charges SET status='refund_waived',waived_by_admin_id=?,waived_by_name=?,waived_at=CURRENT_TIMESTAMP WHERE appointment_id=? AND status IN ('paid','refund_pending')", [operator.id,operator.name,current.id]);
        }
      }
      if (current.status === status) return;
      if (status === 'arrived') throw businessError('收费不改变预约状态，请通过诊疗完成操作结束就诊', 409);
      if (!['cancelled', 'no_show'].includes(status)) await assertAppointmentFeesPaid(conn, current);
      if (status === 'cancelled') {
        const [[openOrder]] = await conn.execute(
          `SELECT id FROM orders WHERE appointment_id = ? AND status NOT IN ('cancelled','refunded') LIMIT 1`, [current.id]);
        if (openOrder) throw businessError('该预约存在未关闭或未退款订单，请先处理订单后再取消', 409);
      }
      if (['cancelled', 'no_show'].includes(status)) {
        await conn.execute('UPDATE doctor_schedules SET booked_slots = GREATEST(0, booked_slots - 1) WHERE id = ?', [current.schedule_id]);
      }
      if (status === 'cancelled' || status === 'no_show') {
        await queueCancelledChargeRefunds(conn, current.id, cancel_reason || (status === 'no_show' ? '预约未到诊' : '预约已取消'));
      }
      // Record actual milestones; do not infer a historical check-in from later statuses.
      if (status === 'confirmed' && ['pending', 'waiting', 'called'].includes(current.status)
          && !current.consultation_started_at && current.checkin_mode !== 'skipped') {
        await conn.execute("UPDATE appointments SET checkin_mode='normal', checkin_at=COALESCE(checkin_at,CURRENT_TIMESTAMP) WHERE id=?", [current.id]);
      }
      if (status === 'called' && current.status === 'pending' && !current.checkin_mode) {
        await conn.execute("UPDATE appointments SET checkin_mode='unchecked' WHERE id=?", [current.id]);
      }
      if (status === 'checked_in') {
        const skipped = current.checkin_mode === 'unchecked' || (!current.checkin_mode && current.status === 'pending');
        await conn.execute(`UPDATE appointments SET consultation_started_at=COALESCE(consultation_started_at,CURRENT_TIMESTAMP),
          checkin_mode=CASE WHEN ? THEN 'skipped' ELSE checkin_mode END WHERE id=?`, [skipped, current.id]);
      }
      if (status === 'completed') {
        await conn.execute('UPDATE appointments SET consultation_completed_at=COALESCE(consultation_completed_at,CURRENT_TIMESTAMP) WHERE id=?', [current.id]);
      }
      await conn.execute('UPDATE appointments SET status = ?, cancel_reason = COALESCE(?, cancel_reason), updated_at = CURRENT_TIMESTAMP WHERE id = ?',
        [status, cancel_reason || null, current.id]);
      await notifyAppointmentStatus(conn, current, status, cancel_reason);
    });

    const refundErrors = [];
    if (refundAction === 'refund') {
      const charges = await query("SELECT id FROM appointment_charges WHERE appointment_id=? AND status IN ('paid','refund_pending')", [appt.id]);
      for (const charge of charges) {
        try { await submitChargeRefund(appt.id, charge.id, cancel_reason || (status === 'no_show' ? '预约未到诊' : '预约已取消'), row => assertChargeAccess(req.user,row), undefined, {actorId:req.user.id,ip:req.ip}); }
        catch (error) { refundErrors.push({charge_id:charge.id,message:error.message}); }
      }
    }
    if (refundAction) await logAdminAction(req.user.id, refundAction === 'waive' ? 'waive_appointment_refund' : 'confirm_appointment_refund', 'appointment', appt.id, {status,refundErrors});
    res.json({ code: 200, message: refundErrors.length ? '预约状态已更新，部分退款尚未确认，请在收费与退款中核对' : '更新预约状态成功', data: {refund_errors:refundErrors} });
  } catch (error) {
    console.error(error);
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '更新预约状态失败' });
  }
});

app.post('/api/admin/appointments', authenticateToken, async (req, res) => {
  const { patient_id, store_id, doctor_id, date, period, time, type, symptom_desc, consult_fee, deposit_amount } = req.body;
  
  if (!patient_id || !store_id || !doctor_id || !date || !time) {
    return res.status(400).json({ code: 400, message: '必填参数缺失' });
  }
  const appointmentType = normalizeAppointmentType(type);
  if (!appointmentType) {
    return res.status(400).json({ code: 400, message: '预约类型无效' });
  }

  if (req.user.role !== 'super_admin' && !canAccessStore(req.user, store_id)) {
    return res.status(403).json({ code: 403, message: '您无权在该门店创建预约' });
  }
  if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(doctor_id))) {
    return res.status(403).json({ code: 403, message: '医生账号只能为本人创建预约' });
  }
  if (!await assertDoctorStoreMapping(doctor_id, store_id)) {
    return res.status(400).json({ code: 400, message: '所选医生未绑定该门店，不能创建预约' });
  }

  try {
    assertFutureAppointmentTime(date, time);
    const patientObj = await get(`SELECT user_id FROM patients WHERE id = ?`, [patient_id]);
    if (!patientObj) throw businessError('患者不存在', 404);
    if (!await verifyPatientAccess(patient_id, req.user)) {
      throw businessError('您无权为该患者创建预约', 403);
    }
    const user_id = patientObj.user_id;
    let appointment_no;
    
    const nextPeriod = period || 'morning';
    const schedule = await get(
      `SELECT * FROM doctor_schedules WHERE doctor_id = ? AND store_id = ? AND date = ? AND period = ? AND status = 'available'`,
      [doctor_id, store_id, date, nextPeriod]
    );
    if (!schedule) {
      return res.status(400).json({ code: 400, message: '所选医生当天没有对应门店和时段排班' });
    }
    const bookingInterval = await getBookingIntervalMinutes();
    if (!buildScheduleSlots(schedule, bookingInterval).includes(time)) {
      return res.status(400).json({ code: 400, message: '所选时段不在可约时段内' });
    }
    // Allow overbooking in admin panel, bypass capacity and conflict checks
    /*
    if (Number(schedule.booked_slots || 0) >= Number(schedule.total_slots || 0)) {
      return res.status(400).json({ code: 400, message: '所选时段号源已满' });
    }
    const conflict = await get(
      `SELECT id FROM appointments
       WHERE doctor_id = ? AND appointment_date = ? AND appointment_time = ?
         AND status NOT IN ('cancelled', 'no_show')`,
      [doctor_id, date, time]
    );
    if (conflict) {
      return res.status(400).json({ code: 400, message: '该医生在所选时间已有预约' });
    }
    */

    const schedule_id = schedule.id;
    const doctorObj = await get(`SELECT * FROM doctors WHERE id = ?`, [doctor_id]);
    const storeObj = await get(`SELECT * FROM stores WHERE id = ?`, [store_id]);

    const finalConsultFee = consult_fee !== undefined ? Number(consult_fee) : (doctorObj ? doctorObj.consult_fee : 0);
    const finalDepositAmount = deposit_amount !== undefined ? Number(deposit_amount) : 0;
    if (![finalConsultFee, finalDepositAmount].every(value => Number.isSafeInteger(value) && value >= 0 && value <= 2147483647)) {
      throw businessError('诊费和定金必须为非负整数分', 400);
    }
    
    const initialStatus = (finalConsultFee + finalDepositAmount > 0) ? 'pending_payment' : 'pending';

    const result = await transaction(async conn => {
      const [[lockedSchedule]] = await conn.execute(
        `SELECT * FROM doctor_schedules WHERE id = ? AND doctor_id = ? AND store_id = ? AND date = ? AND period = ? AND status = 'available' FOR UPDATE`,
        [schedule_id, doctor_id, store_id, date, nextPeriod]
      );
      if (!lockedSchedule || !buildScheduleSlots(lockedSchedule, bookingInterval).includes(time)) {
        throw businessError('排班已变更，请刷新后重新选择时段', 409);
      }
      assertFutureAppointmentTime(date, time);
      appointment_no = await nextAppointmentNumber(conn, date);
      const [inserted] = await conn.execute(
        `INSERT INTO appointments (appointment_no, user_id, patient_id, store_id, doctor_id, schedule_id, appointment_date, appointment_time, type, status, symptom_desc, source, doctor_name, doctor_title, doctor_specialty, doctor_avatar, consult_fee, deposit_amount, store_name)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'walk_in', ?, ?, ?, ?, ?, ?, ?)`,
        [
          appointment_no,
          user_id,
          patient_id,
          store_id,
          doctor_id,
          schedule_id,
          date,
          time,
          appointmentType,
          initialStatus,
          symptom_desc || '',
          doctorObj ? doctorObj.name : '',
          doctorObj ? doctorObj.title : '',
          doctorObj ? doctorObj.specialty : '',
          doctorObj ? doctorObj.avatar_url : '',
          finalConsultFee,
          finalDepositAmount,
          storeObj ? storeObj.name : ''
        ]
      );
      await conn.execute(`UPDATE doctor_schedules SET booked_slots = booked_slots + 1 WHERE id = ?`, [schedule_id]);
      if (user_id) {
        await attachBoundBackendReferral(conn, inserted.insertId, user_id);
      }
      await notifyBusiness(conn, 'appointment', inserted.insertId, 'created');
      return { id: inserted.insertId };
    });

    if (initialStatus === 'pending') {
      triggerWecomAppointmentPaidNotification(result.id, { paymentLabel: '免支付预约成功' });
    }

    // Log admin action
    await logAdminAction(req.user.id, 'create_appointment', 'appointment', result.id, {
      appointment_no,
      patient_id,
      store_id,
      doctor_id,
      appointment_date: date,
      appointment_time: time
    });

    res.json({ code: 200, message: '新建预约成功', data: { appointment_no, id: result.id, status: initialStatus } });
  } catch (error) {
    console.error('Failed to create appointment:', error);
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '新建预约失败' });
  }
});



// ----------------------------------------
// 4. PATIENTS & CLINICAL FLOWS
// ----------------------------------------
app.get('/api/admin/patients', authenticateToken, async (req, res) => {
  const { search } = req.query;
  const page = req.query.page ? parseInt(req.query.page, 10) : null;
  const pageSize = req.query.pageSize ? parseInt(req.query.pageSize, 10) : 10;

  let whereClause = '';
  const params = [];

  const scope = patientReadScope(req.user, 'p');
  const searchText = typeof search === 'string' ? search.trim() : '';
  if (searchText) {
    const phoneClause = await buildPatientPhoneSearchClause(searchText, { scope });
    whereClause += ` AND (p.name LIKE ? OR ${phoneClause.sql})`;
    params.push(`%${searchText}%`, ...phoneClause.params);
  }

  whereClause += ` AND ${scope.sql}`;
  params.push(...scope.params);

  try {
    const appendPatientListDetails = async (list) => {
      if (!list.length) return [];

      const patientIds = list.map(item => item.id);
      const placeholders = patientIds.map(() => '?').join(',');
      const userIds = [...new Set(list.map(item => item.user_id).filter(Boolean))];
      const userPlaceholders = userIds.map(() => '?').join(',');

      const medicalScope = medicalReadScope(req.user, 'mr');
      const orderFilter = orderReadScope(req.user, 'o');
      const familyFilter = patientReadScope(req.user, 'family_p');
      const recordRows = await query(`
        SELECT mr.patient_id, mr.visit_date, mr.diagnosis, mr.prescription, d.name as doctor_name
        FROM medical_records mr
        LEFT JOIN doctors d ON mr.doctor_id = d.id
        WHERE mr.patient_id IN (${placeholders}) AND ${medicalScope.sql}
        ORDER BY mr.visit_date DESC, mr.id DESC
      `, [...patientIds,...medicalScope.params]);

      const recordsByPatient = recordRows.reduce((map, row) => {
        if (!map[row.patient_id]) map[row.patient_id] = [];
        if (map[row.patient_id].length < 5) {
          map[row.patient_id].push({
            date: formatDateOnly(row.visit_date),
            doctor: row.doctor_name || '',
            type: '诊疗',
            diagnosis: row.diagnosis || '',
            treatment: row.prescription || ''
          });
        }
        return map;
      }, {});

      const orderRows = await query(`
        SELECT p.id as patient_id, COALESCE(SUM(o.pay_amount), 0) as total_spent
        FROM patients p
        LEFT JOIN orders o ON o.user_id = p.user_id AND o.status IN ('paid', 'delivered', 'completed') AND ${orderFilter.sql}
        WHERE p.id IN (${placeholders})
        GROUP BY p.id
      `, [...orderFilter.params,...patientIds]);
      const spentByPatient = orderRows.reduce((map, row) => {
        map[row.patient_id] = Number(row.total_spent || 0);
        return map;
      }, {});

      const familyRows = userIds.length ? await query(`
        SELECT family_p.user_id, COUNT(*) as family_count
        FROM patients family_p
        WHERE family_p.user_id IN (${userPlaceholders}) AND ${familyFilter.sql}
        GROUP BY family_p.user_id
      `, [...userIds,...familyFilter.params]) : [];
      const familyCountByUser = familyRows.reduce((map, row) => {
        map[row.user_id] = Number(row.family_count || 0);
        return map;
      }, {});

      const essRows = patientIds.length ? await query(`
        SELECT id, patient_id, total_score, risk_level, created_at
        FROM ess_assessments
        WHERE patient_id IN (${placeholders})
        ORDER BY created_at DESC, id DESC
      `, patientIds) : [];
      const essByPatient = {};
      const essAbnormalByPatient = {};
      essRows.forEach(row => {
        if (row.patient_id && !essByPatient[row.patient_id]) essByPatient[row.patient_id] = row;
        if (row.risk_level && row.risk_level !== 'normal') essAbnormalByPatient[row.patient_id] = true;
      });

      const snoreRows = patientIds.length ? await query(`
        SELECT id, patient_id, apnea_events, risk_level, created_at
        FROM snore_assessments
        WHERE patient_id IN (${placeholders})
        ORDER BY created_at DESC, id DESC
      `, patientIds) : [];
      const snoreByPatient = {};
      const snoreAbnormalByPatient = {};
      snoreRows.forEach(row => {
        if (row.patient_id && !snoreByPatient[row.patient_id]) snoreByPatient[row.patient_id] = row;
        if (row.risk_level && !['normal', 'low'].includes(row.risk_level)) snoreAbnormalByPatient[row.patient_id] = true;
      });

      return list.map(item => {
        const records = recordsByPatient[item.id] || [];
        const ess = essByPatient[item.id] || null;
        const snore = snoreByPatient[item.id] || null;
        const medicalHistory = [item.medical_history, item.allergy_history]
          .filter(Boolean)
          .map(text => String(text).trim())
          .filter(Boolean);
        const tags = [];
        if (item.has_snore === 1) tags.push('有鼾症记录');

        return {
          ...item,
          patient_no: item.patient_no,
          avatar_url: publicAvatar(item.avatar_url || item.user_avatar || ''),
          phone: formatAdminPhone(item.phone, isExportRequest(req)),
          user_phone: formatAdminPhone(item.user_phone, isExportRequest(req)),
          total_spent: spentByPatient[item.id] || 0,
          last_visit: formatDateOnly(item.last_visit),
          resolved_source: item.patient_source || item.latest_source || (item.openid && item.openid.startsWith('manual_') ? 'walk_in' : 'mini_app'),
          status: item.last_visit ? 'active' : 'inactive',
          tags,
          family_count: Math.max(0, (familyCountByUser[item.user_id] || 0) - 1),
          ess_result: ess ? {
            id: ess.id,
            total_score: Number(ess.total_score || 0),
            risk_level: ess.risk_level,
            created_at: ess.created_at
          } : null,
          ess_has_abnormal: Boolean(essAbnormalByPatient[item.id]),
          snore_result: snore ? {
            id: snore.id,
            apnea_events: Number(snore.apnea_events || 0),
            risk_level: snore.risk_level,
            created_at: snore.created_at
          } : null,
          snore_has_abnormal: Boolean(snoreAbnormalByPatient[item.id]),
          medical_history_list: medicalHistory,
          recent_records: records
        };
      });
    };

    if (page) {
      const countSql = `
        SELECT COUNT(*) as total
        FROM patients p
        JOIN users u ON p.user_id = u.id
        WHERE 1=1 ${whereClause}
      `;
      const countRes = await get(countSql, params);
      const total = countRes ? countRes.total : 0;

      const offset = (page - 1) * pageSize;
      const dataSql = `
        SELECT p.*, p.source as patient_source, u.openid, u.nickname as user_nickname, u.avatar_url as user_avatar, u.phone as user_phone, COALESCE(ml.code, 'normal') AS member_level,
               (SELECT r.follower_id FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) as follower_id,
               (SELECT au.name FROM patient_crm_records r JOIN admin_users au ON au.id = r.follower_id WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) as follower_name,
               (SELECT stage FROM patient_crm_records WHERE patient_id = p.id ORDER BY id DESC LIMIT 1) as crm_stage,
               (SELECT COUNT(*) FROM appointments WHERE patient_id = p.id AND status NOT IN ('cancelled', 'no_show')) as visit_count,
               (SELECT MAX(appointment_date) FROM appointments WHERE patient_id = p.id AND status NOT IN ('cancelled', 'no_show')) as last_visit,
               (SELECT source FROM appointments WHERE patient_id = p.id ORDER BY appointment_date DESC, id DESC LIMIT 1) as latest_source
        FROM patients p
        JOIN users u ON p.user_id = u.id
        LEFT JOIN user_memberships um ON um.user_id = u.id
        LEFT JOIN member_levels ml ON ml.id = um.level_id
        WHERE 1=1 ${whereClause}
        ORDER BY p.id DESC
        LIMIT ${pageSize} OFFSET ${offset}
      `;
      const list = await query(dataSql, params);
      const maskedList = await appendPatientListDetails(list);

      res.json({
        code: 200,
        data: {
          list: maskedList,
          pagination: {
            total,
            page,
            pageSize,
            totalPages: Math.ceil(total / pageSize)
          }
        }
      });
    } else {
      const dataSql = `
        SELECT p.*, p.source as patient_source, u.openid, u.nickname as user_nickname, u.avatar_url as user_avatar, u.phone as user_phone, COALESCE(ml.code, 'normal') AS member_level,
               (SELECT r.follower_id FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) as follower_id,
               (SELECT au.name FROM patient_crm_records r JOIN admin_users au ON au.id = r.follower_id WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) as follower_name,
               (SELECT stage FROM patient_crm_records WHERE patient_id = p.id ORDER BY id DESC LIMIT 1) as crm_stage,
               (SELECT COUNT(*) FROM appointments WHERE patient_id = p.id AND status NOT IN ('cancelled', 'no_show')) as visit_count,
               (SELECT MAX(appointment_date) FROM appointments WHERE patient_id = p.id AND status NOT IN ('cancelled', 'no_show')) as last_visit,
               (SELECT source FROM appointments WHERE patient_id = p.id ORDER BY appointment_date DESC, id DESC LIMIT 1) as latest_source
        FROM patients p
        JOIN users u ON p.user_id = u.id
        LEFT JOIN user_memberships um ON um.user_id = u.id
        LEFT JOIN member_levels ml ON ml.id = um.level_id
        WHERE 1=1 ${whereClause}
        ORDER BY p.id DESC
      `;
      const list = await query(dataSql, params);
      const maskedList = await appendPatientListDetails(list);
      res.json({ code: 200, data: maskedList });
    }
  } catch (error) {
    console.error('Failed to query patients list:', error?.code, error?.sqlMessage || error?.message, error);
    res.status(500).json({ code: 500, message: '获取患者列表失败' });
  }
});

// GET /api/admin/admin-users (List of all backend accounts)
app.get('/api/admin/admin-users', authenticateToken, async (req, res) => {
  try {
    const users = await query(`SELECT id, username, name, phone FROM admin_users WHERE status = 'online' ORDER BY id ASC`);
    res.json({ code: 200, data: users });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取跟进人列表失败' });
  }
});

async function getActiveFollower(followerId) {
  if (!followerId) return null;
  return get(`SELECT id, name FROM admin_users WHERE id = ? AND status = 'online'`, [followerId]);
}

// GET /api/admin/patients/:id/crm-records (Get CRM follow-up logs)
app.get('/api/admin/patients/:id/crm-records', authenticateToken, async (req, res) => {
  const { id } = req.params;
  if (!await verifyPatientAccess(id, req.user)) return res.status(403).json({ code: 403, message: '无权访问该患者' });
  try {
    const scope=followupReadScope(req.user,'r');
    const records = await query(`
      SELECT r.*, au.name as follower_name
      FROM patient_crm_records r
      JOIN admin_users au ON r.follower_id = au.id
      WHERE r.patient_id = ? AND ${scope.sql}
      ORDER BY r.id DESC
    `, [id,...scope.params]);
    res.json({ code: 200, data: records });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取跟进记录失败' });
  }
});

// POST /api/admin/patients/:id/crm-records (Add a CRM follow-up log)
app.post('/api/admin/patients/:id/crm-records', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { content, stage, follower_id } = req.body;
  if (!await verifyPatientAccess(id, req.user)) return res.status(403).json({ code: 403, message: '无权修改该患者' });
  if (!content || !stage || !follower_id) {
    return res.status(400).json({ code: 400, message: '跟进人、跟进内容和阶段不能为空' });
  }
  try {
    if (!await getActiveFollower(follower_id)) {
      return res.status(400).json({ code: 400, message: '跟进人不存在或已停用' });
    }
    await run(
      'INSERT INTO patient_crm_records (patient_id, follower_id, content, stage) VALUES (?, ?, ?, ?)',
      [id, follower_id, content, stage]
    );
    await logAdminAction(req.user.id, 'create_crm_record', 'patient', id, { stage, contentSnippet: content.slice(0, 50) }, req.ip || null);
    res.json({ code: 200, message: '添加跟进记录成功' });
  } catch (error) {
    console.error(error);
    await logAdminAction(req.user.id, 'create_crm_record', 'patient', id, { stage }, req.ip || null, 'fail', error.message || '添加跟进记录失败');
    res.status(500).json({ code: 500, message: '添加跟进记录失败' });
  }
});

// Patient follow-up board (assigned & unassigned) without altering /api/admin/patients
app.get('/api/admin/patients/follow-up-board', authenticateToken, async (req, res) => {
  try {
    const scope = patientReadScope(req.user, 'p');
    const tab = req.query.tab === 'unassigned' ? 'unassigned' : 'assigned';
    const onlyMine = req.query.only_mine === '1' || req.query.only_mine === 'true';
    const followerIdFilter = req.query.follower_id ? Number(req.query.follower_id) : null;
    const keyword = String(req.query.keyword || '').trim();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(req.query.pageSize, 10) || 20));

    const latestFollowerIdExpr = `(SELECT r.follower_id FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1)`;
    const baseWhere = [`(${scope.sql})`];
    const baseParams = [...scope.params];

    if (keyword) {
      const hashes = phoneLookupHashes(keyword);
      const phoneClause = hashes.length
        ? ` OR p.phone_hash IN (${hashes.map(() => '?').join(',')}) OR u.phone_hash IN (${hashes.map(() => '?').join(',')})`
        : '';
      baseWhere.push(`(p.name LIKE ? OR p.patient_no LIKE ? OR u.nickname LIKE ?${phoneClause})`);
      baseParams.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, ...hashes, ...hashes);
    }

    const baseWhereSql = baseWhere.join(' AND ');
    const tabWhere = [...baseWhere];
    const tabParams = [...baseParams];

    if (tab === 'unassigned') {
      tabWhere.push(`${latestFollowerIdExpr} IS NULL`);
    } else {
      tabWhere.push(`${latestFollowerIdExpr} IS NOT NULL`);
      if (onlyMine) {
        tabWhere.push(`${latestFollowerIdExpr} = ?`);
        tabParams.push(Number(req.user.id) || 0);
      } else if (Number.isInteger(followerIdFilter) && followerIdFilter > 0) {
        tabWhere.push(`${latestFollowerIdExpr} = ?`);
        tabParams.push(followerIdFilter);
      }
    }

    const tabWhereSql = tabWhere.join(' AND ');
    const [statsRow, countRow, rows] = await Promise.all([
      get(
        `SELECT
           SUM(CASE WHEN ${latestFollowerIdExpr} IS NOT NULL THEN 1 ELSE 0 END) AS assigned_count,
           SUM(CASE WHEN ${latestFollowerIdExpr} IS NULL THEN 1 ELSE 0 END) AS unassigned_count,
           SUM(CASE WHEN ${latestFollowerIdExpr} = ? THEN 1 ELSE 0 END) AS my_assigned_count
         FROM patients p
         JOIN users u ON p.user_id = u.id
         WHERE ${baseWhereSql}`,
        [Number(req.user.id) || 0, ...baseParams]
      ),
      get(
        `SELECT COUNT(*) AS total
         FROM patients p
         JOIN users u ON p.user_id = u.id
         WHERE ${tabWhereSql}`,
        tabParams
      ),
      query(
        `SELECT p.id, p.user_id, p.name, p.patient_no, p.gender, p.age, p.phone, p.created_at,
                u.nickname AS user_nickname, u.avatar_url AS user_avatar, u.phone AS user_phone,
                ${latestFollowerIdExpr} AS follower_id,
                (SELECT au.name FROM patient_crm_records r JOIN admin_users au ON au.id = r.follower_id WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) AS follower_name,
                (SELECT r.stage FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) AS crm_stage,
                (SELECT r.content FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) AS last_follow_content,
                (SELECT r.created_at FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) AS last_follow_at,
                (SELECT COUNT(*) FROM follow_up_tasks ft WHERE ft.patient_id = p.id AND ft.status <> 'completed') AS pending_task_count
         FROM patients p
         JOIN users u ON p.user_id = u.id
         WHERE ${tabWhereSql}
         ORDER BY COALESCE((SELECT r.created_at FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1), p.created_at) DESC, p.id DESC
         LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
        tabParams
      )
    ]);

    const list = rows.map(item => ({
      ...item,
      phone: formatAdminPhone(item.phone) || formatAdminPhone(item.user_phone),
      user_phone: formatAdminPhone(item.user_phone),
      pending_task_count: Number(item.pending_task_count || 0),
    }));

    const total = Number(countRow?.total || 0);
    res.json({
      code: 200,
      data: {
        list,
        pagination: {
          total,
          page,
          pageSize,
          totalPages: Math.max(1, Math.ceil(total / pageSize)),
        },
        stats: {
          assignedCount: Number(statsRow?.assigned_count || 0),
          unassignedCount: Number(statsRow?.unassigned_count || 0),
          myAssignedCount: Number(statsRow?.my_assigned_count || 0),
        }
      }
    });
  } catch (error) {
    console.error('Get follow-up board failed:', error);
    res.status(500).json({ code: 500, message: '获取患者跟进列表失败' });
  }
});

app.post('/api/admin/patients/follow-up-assign', authenticateToken, async (req, res) => {
  const rawIds = Array.isArray(req.body?.patientIds) ? req.body.patientIds : [];
  const followerId = Number(req.body?.follower_id);
  const stage = String(req.body?.stage || '').trim().slice(0, 50) || '已分配跟进';
  const content = String(req.body?.content || '').trim().slice(0, 500) || '运营后台分配跟进人';

  const patientIds = [...new Set(rawIds.map(Number).filter(id => Number.isInteger(id) && id > 0))];
  if (!patientIds.length) {
    return res.status(400).json({ code: 400, message: '请至少选择一位患者' });
  }
  const follower = await getActiveFollower(followerId);
  if (!follower) {
    return res.status(400).json({ code: 400, message: '跟进人不存在或已停用' });
  }

  try {
    const scope = patientReadScope(req.user, 'p');
    const placeholders = patientIds.map(() => '?').join(',');
    const visible = await query(
      `SELECT p.id FROM patients p WHERE p.id IN (${placeholders}) AND (${scope.sql})`,
      [...patientIds, ...scope.params]
    );
    if (visible.length !== patientIds.length) {
      return res.status(403).json({ code: 403, message: '包含无权操作或不存在的患者' });
    }

    await transaction(async (conn) => {
      for (const patientId of patientIds) {
        await conn.execute(
          'INSERT INTO patient_crm_records (patient_id, follower_id, content, stage) VALUES (?, ?, ?, ?)',
          [patientId, follower.id, content, stage]
        );
      }
    });

    await logAdminAction(req.user.id, 'assign_patient_follower', 'patient', null, {
      patientIds,
      follower_id: follower.id,
      follower_name: follower.name,
    }).catch(() => {});

    res.json({
      code: 200,
      message: `已为 ${patientIds.length} 位患者分配跟进人「${follower.name}」`,
      data: { count: patientIds.length, follower_id: follower.id, follower_name: follower.name }
    });
  } catch (error) {
    console.error('Assign patient follower failed:', error);
    res.status(500).json({ code: 500, message: '分配跟进人失败' });
  }
});

app.get('/api/admin/patients/registration-stores', authenticateToken, async (req, res) => {
  const scope = storeInScope(req.user, 'id');
  const stores = await query(`SELECT id, name FROM stores WHERE ${scope.sql} ORDER BY id`, scope.params);
  res.json({ code: 200, data: stores });
});

app.post('/api/admin/patients', authenticateToken, async (req, res) => {
  const { name, phone, gender, age, level, source } = req.body;
  if (!name || !phone) {
    return res.status(400).json({ code: 400, message: '姓名和手机号为必填项' });
  }

  try {
    const allowedStores = req.user.store_ids || [];
    const registrationStoreId = Number(req.body.store_id || (allowedStores.length === 1 ? allowedStores[0] : 0));
    if (!Number.isSafeInteger(registrationStoreId) || registrationStoreId <= 0) throw businessError('请选择建档门店', 400);
    if (req.user.role !== 'super_admin' && !canAccessStore(req.user, registrationStoreId)) throw businessError('无权在该门店建档', 403);
    if (!await get('SELECT id FROM stores WHERE id = ?', [registrationStoreId])) throw businessError('建档门店不存在', 400);
    if (req.user.role === 'doctor' && (!req.user.doctor_id || !await assertDoctorStoreMapping(req.user.doctor_id, registrationStoreId))) {
      throw businessError('医生未绑定所选门店', 403);
    }
    const existing = await get(`SELECT id FROM users WHERE phone = ?`, [phone.trim()]);
    if (existing) {
      return res.status(400).json({ code: 400, message: '登记失败：该手机号已在系统中建档登记，请勿重复创建。' });
    }

    // 1. Create a user entry
    const openid = `manual_${Date.now()}_${Math.floor(Math.random() * 1000)}`;
    const genderVal = gender === '男' ? 1 : gender === '女' ? 2 : 0;
    
    // Map member level
    const levelMap = {
      '普通': 'normal',
      'VIP': 'silver',
      'SVIP': 'diamond'
    };
    const memberLevel = levelMap[level] || 'normal';
    const sourceMap = {
      '小程序': 'mini_app',
      '分销': 'distribution',
      '转介绍': 'referral',
      '门店': 'walk_in',
      '直播': 'live'
    };
    const patientSource = sourceMap[source] || 'walk_in';

    const resultData = await transaction(async (conn) => {
      const patientNo = await generateUniquePatientNo(async (candidate) => {
        const [rows] = await conn.execute(`SELECT id FROM patients WHERE patient_no = ? LIMIT 1`, [candidate]);
        return rows.length > 0;
      });
      const [userResult] = await conn.execute(
        `INSERT INTO users (openid, nickname, phone, gender) VALUES (?, ?, ?, ?)`,
        [openid, name, phone, genderVal]
      );

      const [patientResult] = await conn.execute(
        `INSERT INTO patients (patient_no, user_id, name, relation, gender, age, phone, card_no, source, has_snore) VALUES (?, ?, ?, 'self', ?, ?, ?, ?, ?, 0)`,
        [patientNo, userResult.insertId, name, genderVal, age || null, phone, patientNo, patientSource]
      );
      await conn.execute(`UPDATE users SET self_patient_id = ? WHERE id = ?`, [patientResult.insertId, userResult.insertId]);
      await conn.execute('INSERT INTO patient_store_registrations(patient_id, store_id, doctor_id, created_by) VALUES(?,?,?,?)',
        [patientResult.insertId, registrationStoreId, req.user.role === 'doctor' ? req.user.doctor_id : null, req.user.id]);
      await conn.execute(
        `INSERT INTO user_patient_links (user_id, patient_id, relation)
         VALUES (?, ?, 'self')
         ON DUPLICATE KEY UPDATE relation = 'self', updated_at = CURRENT_TIMESTAMP`,
        [userResult.insertId, patientResult.insertId]
      );
      await setUserMembership(userResult.insertId, memberLevel, conn, 'admin_create_patient');

      return {
        id: patientResult.insertId,
        patient_no: patientNo,
        name,
        phone,
        gender,
        age,
        level,
        source
      };
    });

    await logAdminAction(req.user.id, 'create_patient', 'patient', resultData.id, { name, phone: resultData.phone, source }, req.ip || null);
    res.json({
      code: 200,
      message: '手动建档成功',
      data: resultData
    });
  } catch (error) {
    console.error('Failed to create patient:', error);
    await logAdminAction(req.user.id, 'create_patient', 'patient', null, { name, phone, source }, req.ip || null, 'fail', error.message || '手动建档失败');
    if (error.message && error.message.includes('UNIQUE')) {
      res.status(400).json({ code: 400, message: '该手机号已在系统中建档' });
    } else {
      const code = error.statusCode || 500;
      res.status(code).json({ code, message: code < 500 ? error.message : '手动建档失败' });
    }
  }
});

app.put('/api/admin/patients/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { name, phone, gender, age, level, source, medical_history, allergy_history } = req.body || {};

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权修改该患者的信息' });
  }
  if (!name || !String(name).trim()) {
    return res.status(400).json({ code: 400, message: '患者姓名不能为空' });
  }

  try {
    const patient = await get(
      `SELECT p.*, u.id as user_id, u.phone as user_phone, COALESCE(ml.code, 'normal') AS member_level
       FROM patients p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN user_memberships um ON um.user_id = u.id
       LEFT JOIN member_levels ml ON ml.id = um.level_id
       WHERE p.id = ?`,
      [id]
    );
    if (!patient) {
      return res.status(404).json({ code: 404, message: '患者不存在' });
    }

    const cleanPhone = phone ? String(phone).trim() : null;
    if (cleanPhone) {
      const existing = await get(
        `SELECT id FROM users WHERE phone = ? AND id != ? LIMIT 1`,
        [cleanPhone, patient.user_id]
      );
      if (existing) {
        return res.status(400).json({ code: 400, message: '该手机号已被其他患者使用' });
      }
    }

    const genderVal = gender === '男' || gender === 1 ? 1 : gender === '女' || gender === 2 ? 2 : 0;
    const levelMap = {
      '普通': 'normal',
      'VIP': 'silver',
      'SVIP': 'diamond',
      normal: 'normal',
      silver: 'silver',
      gold: 'gold',
      diamond: 'diamond'
    };
    const memberLevel = levelMap[level] || patient.member_level || 'normal';

    await transaction(async (conn) => {
      const prevMedical = String(patient.medical_history || '').trim();
      const nextMedical = String(medical_history || '').trim();
      const prevAllergy = String(patient.allergy_history || '').trim();
      const nextAllergy = String(allergy_history || '').trim();
      await conn.execute(
        `UPDATE patients
         SET name = ?, gender = ?, age = ?, phone = ?, source = ?, medical_history = ?, allergy_history = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [
          String(name).trim(),
          genderVal,
          age !== undefined && age !== null && age !== '' ? Number(age) : null,
          cleanPhone,
          mapPatientSource(source),
          nextMedical || null,
          nextAllergy || null,
          id
        ]
      );
      if (prevMedical !== nextMedical || prevAllergy !== nextAllergy) {
        const [[op]] = await conn.execute('SELECT name, username FROM admin_users WHERE id = ? LIMIT 1', [req.user.id]);
        const operatorName = String(op?.name || op?.username || req.user.name || req.user.username || '管理员').trim();
        await conn.execute(
          `INSERT INTO patient_medical_history_logs
             (patient_id, prev_medical_history, new_medical_history, prev_allergy_history, new_allergy_history, operator_id, operator_name, remark)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, prevMedical, nextMedical, prevAllergy, nextAllergy, req.user.id || null, operatorName, '通过编辑患者资料更新']
        );
      }
      await conn.execute(
        `UPDATE users SET nickname = ?, phone = ?, gender = ? WHERE id = ?`,
        [String(name).trim(), cleanPhone, genderVal, patient.user_id]
      );
      await setUserMembership(patient.user_id, memberLevel, conn, 'admin_update_patient');
    });

    await logAdminAction(req.user.id, 'update_patient', 'patient', id, { name, phone: cleanPhone, source });
    res.json({ code: 200, message: '保存患者信息成功' });
  } catch (error) {
    console.error('Failed to update patient:', error);
    res.status(500).json({ code: 500, message: '保存患者信息失败' });
  }
});

app.get('/api/admin/patients/:id/medical-history-logs', authenticateToken, async (req, res) => {
  const { id } = req.params;
  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权查看该患者的病史修改记录' });
  }
  try {
    const logs = await query(
      `SELECT id, patient_id, prev_medical_history, new_medical_history, prev_allergy_history, new_allergy_history,
              operator_id, operator_name, remark, created_at
       FROM patient_medical_history_logs
       WHERE patient_id = ?
       ORDER BY created_at DESC, id DESC
       LIMIT 100`,
      [id]
    );
    res.json({ code: 200, data: logs });
  } catch (error) {
    console.error('Failed to load patient medical history logs:', error);
    res.status(500).json({ code: 500, message: '获取病史修改记录失败' });
  }
});

app.put('/api/admin/patients/:id/medical-history', authenticateToken, async (req, res) => {
  const { id } = req.params;
  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权修改该患者的病史档案' });
  }
  const nextMedical = String(req.body?.medical_history ?? '').trim();
  const nextAllergy = String(req.body?.allergy_history ?? '').trim();
  const remark = String(req.body?.remark ?? '').trim().slice(0, 255);

  try {
    const outcome = await transaction(async (conn) => {
      const [[patient]] = await conn.execute(
        'SELECT id, medical_history, allergy_history FROM patients WHERE id = ? FOR UPDATE',
        [id]
      );
      if (!patient) throw businessError('患者不存在', 404);
      const prevMedical = String(patient.medical_history || '').trim();
      const prevAllergy = String(patient.allergy_history || '').trim();
      if (prevMedical === nextMedical && prevAllergy === nextAllergy) {
        return { changed: false };
      }
      await conn.execute(
        `UPDATE patients
         SET medical_history = ?, allergy_history = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ?`,
        [nextMedical || null, nextAllergy || null, id]
      );
      const [[op]] = await conn.execute('SELECT name, username FROM admin_users WHERE id = ? LIMIT 1', [req.user.id]);
      const operatorName = String(op?.name || op?.username || req.user.name || req.user.username || '管理员').trim();
      await conn.execute(
        `INSERT INTO patient_medical_history_logs
           (patient_id, prev_medical_history, new_medical_history, prev_allergy_history, new_allergy_history, operator_id, operator_name, remark)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, prevMedical, nextMedical, prevAllergy, nextAllergy, req.user.id || null, operatorName, remark]
      );
      return { changed: true };
    });

    if (outcome.changed) {
      await logAdminAction(req.user.id, 'update_patient_medical_history', 'patient', id, {
        has_medical_history: !!nextMedical,
        has_allergy_history: !!nextAllergy,
        remark
      });
    }
    res.json({ code: 200, message: outcome.changed ? '病史档案已更新' : '内容未发生变化' });
  } catch (error) {
    console.error('Failed to update patient medical history:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '保存病史档案失败' });
  }
});


app.get('/api/admin/patients/:id/sleep-diagnostics', authenticateToken, async (req, res) => {
  const { id } = req.params;
  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权访问该患者的睡眠诊断数据' });
  }
  try {
    const patient = await get('SELECT user_id FROM patients WHERE id = ?', [id]);
    if (!patient) return res.status(404).json({ code: 404, message: '患者不存在' });

    const ess = await get(
      `SELECT * FROM ess_assessments
       WHERE patient_id = ? OR (patient_id IS NULL AND user_id = ?)
       ORDER BY created_at DESC LIMIT 1`,
      [id, patient.user_id]
    );
    const snore = await get(
      `SELECT * FROM snore_assessments
       WHERE patient_id = ? OR (patient_id IS NULL AND user_id = ?)
       ORDER BY created_at DESC LIMIT 1`,
      [id, patient.user_id]
    );
    const deviceScope=treatmentReadScope(req.user,'pd',true);
    const wearingStats = await get(
      `SELECT COUNT(wl.id) as total_days,
              COALESCE(AVG(wl.wear_duration), 0) as avg_duration,
              COALESCE(AVG(wl.comfort), 0) as avg_comfort,
              COALESCE(AVG(COALESCE(wl.pain_score,
                CASE
                  WHEN wl.comfort >= 5 THEN 0
                  WHEN wl.comfort = 4 THEN 2
                  WHEN wl.comfort = 3 THEN 4
                  WHEN wl.comfort = 2 THEN 6
                  WHEN wl.comfort = 1 THEN 8
                  ELSE 0
                END
              )), 0) as avg_pain_score,
              COALESCE(AVG(wl.ahi_index), 0) as avg_ahi
       FROM patient_devices pd
       LEFT JOIN wearing_logs wl ON wl.patient_device_id = pd.id AND wl.source = 'mini_program_checkin'
       WHERE pd.patient_id = ? AND ${deviceScope.sql}`,
      [id,...deviceScope.params]
    );

    res.json({
      code: 200,
      data: {
        ess: ess || null,
        snore: snore || null,
        wearing: wearingStats || null
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取患者睡眠诊断数据失败' });
  }
});

app.get('/api/admin/patients/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权访问该患者的信息' });
  }

  try {
    const patient = await get(
      `SELECT p.*, u.nickname as user_nickname, u.avatar_url as user_avatar, u.phone as user_phone, COALESCE(ml.code, 'normal') AS member_level,
              (SELECT r.follower_id FROM patient_crm_records r WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) as follower_id,
              (SELECT au.name FROM patient_crm_records r JOIN admin_users au ON au.id = r.follower_id WHERE r.patient_id = p.id ORDER BY r.id DESC LIMIT 1) as follower_name,
              (SELECT stage FROM patient_crm_records WHERE patient_id = p.id ORDER BY id DESC LIMIT 1) as crm_stage,
              COALESCE(
                (
                  SELECT COALESCE(NULLIF(bd.nickname, ''), NULLIF(bpa.login_name, ''), bd.invite_code)
                  FROM distributors bd
                  LEFT JOIN promoter_accounts bpa ON bpa.distributor_id = bd.id
                  WHERE bd.id = u.bound_promoter_id
                    AND (bd.source_type = 'backend' OR bd.user_id IS NULL)
                  LIMIT 1
                ),
                (
                  SELECT COALESCE(NULLIF(d.nickname, ''), NULLIF(pa.login_name, ''), d.invite_code)
                  FROM distribution_relationships dr
                  JOIN distributors d ON d.id = dr.parent_distributor_id
                  LEFT JOIN promoter_accounts pa ON pa.distributor_id = d.id
                  WHERE dr.child_user_id = p.user_id AND dr.level = 1
                    AND dr.parent_distributor_id IS NOT NULL
                    AND (d.source_type = 'backend' OR d.user_id IS NULL)
                  ORDER BY dr.created_at ASC
                  LIMIT 1
                )
              ) as referral_doctor_name,
              COALESCE(
                (
                  SELECT COALESCE(d.nickname, pu.nickname, pu.phone)
                  FROM distribution_relationships dr
                  JOIN users pu ON dr.parent_user_id = pu.id
                  LEFT JOIN distributors d ON d.user_id = pu.id
                  WHERE dr.child_user_id = p.user_id AND dr.level = 1 AND dr.parent_user_id IS NOT NULL
                  ORDER BY dr.created_at ASC
                  LIMIT 1
                ),
                (
                  SELECT COALESCE(NULLIF(bd.nickname, ''), NULLIF(bpa.login_name, ''), bd.invite_code)
                  FROM distributors bd
                  LEFT JOIN promoter_accounts bpa ON bpa.distributor_id = bd.id
                  WHERE bd.id = u.bound_promoter_id
                    AND (bd.source_type = 'backend' OR bd.user_id IS NULL)
                  LIMIT 1
                ),
                (
                  SELECT COALESCE(d.nickname, pu.nickname, pu.phone)
                  FROM distribution_relationships dr
                  LEFT JOIN users pu ON dr.parent_user_id = pu.id
                  LEFT JOIN distributors d ON d.user_id = pu.id OR d.id=dr.parent_distributor_id
                  WHERE dr.child_user_id = p.user_id AND dr.level=1
                  ORDER BY dr.created_at ASC
                  LIMIT 1
                )
              ) as referral_promoter_name,
              (
                SELECT COALESCE(d.nickname, pu.nickname, pu.phone)
                FROM distribution_relationships dr
                LEFT JOIN users pu ON dr.parent_user_id = pu.id
                LEFT JOIN distributors d ON d.user_id = pu.id OR d.id=dr.parent_distributor_id
                WHERE dr.child_user_id = p.user_id AND dr.level=1
                ORDER BY dr.created_at ASC
                LIMIT 1
              ) as referrer_name
       FROM patients p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN user_memberships um ON um.user_id = u.id
       LEFT JOIN member_levels ml ON ml.id = um.level_id
       WHERE p.id = ?`,
      [id]
    );

    if (!patient) {
      return res.status(404).json({ code: 404, message: '患者不存在' });
    }

    let appointmentsSql = `
       SELECT a.*, d.name as doctor_name, s.name as store_name
       FROM appointments a
       JOIN doctors d ON a.doctor_id = d.id
       JOIN stores s ON a.store_id = s.id
       WHERE a.patient_id = ?
    `;
    const appointmentsParams = [id];
    const appointmentScope = appointmentReadScope(req.user, 'a');
    appointmentsSql += ` AND ${appointmentScope.sql}`;
    appointmentsParams.push(...appointmentScope.params);
    appointmentsSql += ` ORDER BY a.appointment_date DESC, a.appointment_time DESC, a.id DESC`;

    const appointments = await query(appointmentsSql, appointmentsParams);

    const orderFilter = orderReadScope(req.user, 'o');
    const medicalFilter = medicalReadScope(req.user, 'r');
    const familyFilter = patientReadScope(req.user, 'p');
    const totalSpentRow = await get(
      `SELECT COALESCE(SUM(pay_amount), 0) as total_spent
       FROM orders o
       WHERE o.user_id = ? AND ${orderFilter.sql} AND o.status IN ('paid', 'processing', 'shipping', 'shipped', 'delivered', 'completed')`,
      [patient.user_id, ...orderFilter.params]
    );

    const latestMedicalRecord = await get(
      `SELECT r.*, d.name as doctor_name, d.title as doctor_title, d.specialty as doctor_specialty, s.name as store_name
       FROM medical_records r
       JOIN doctors d ON r.doctor_id = d.id
       JOIN stores s ON r.store_id = s.id
       WHERE r.patient_id = ? AND ${medicalFilter.sql}
       ORDER BY r.visit_date DESC, r.id DESC
       LIMIT 1`,
      [id, ...medicalFilter.params]
    );

    const treatmentFilter=treatmentReadScope(req.user,'t'), followupFilter=followupReadScope(req.user,'t');
    const activeTreatment = await get(
      `SELECT t.*, d.name as doctor_name
       FROM treatment_records t
       JOIN doctors d ON t.doctor_id = d.id
       WHERE t.patient_id = ? AND t.status = 'active' AND ${treatmentFilter.sql}
       ORDER BY t.start_date DESC, t.id DESC
       LIMIT 1`,
      [id,...treatmentFilter.params]
    );

    const nextFollowup = await get(
      `SELECT t.*, au.name as follower_name
       FROM follow_up_tasks t
       JOIN admin_users au ON t.follower_id = au.id
       WHERE t.patient_id = ? AND t.status != 'completed' AND ${followupFilter.sql}
       ORDER BY t.due_date ASC, t.id ASC
       LIMIT 1`,
      [id,...followupFilter.params]
    );

    patient.phone = formatAdminPhone(patient.phone);
    patient.user_phone = formatAdminPhone(patient.user_phone);
    if (patient.referrer_name && String(patient.referrer_name).startsWith('det:')) {
      patient.referrer_name = formatAdminPhone(patient.referrer_name);
    }
    if (patient.referral_promoter_name && String(patient.referral_promoter_name).startsWith('det:')) {
      patient.referral_promoter_name = formatAdminPhone(patient.referral_promoter_name);
    }

    // Fetch family members with their latest ESS and Snore results
    const familyMembers = await query(
      `SELECT p.id, p.name, p.relation, p.gender, p.age, p.phone, p.avatar_url FROM patients p WHERE p.user_id = ? AND ${familyFilter.sql}`,
      [patient.user_id, ...familyFilter.params]
    );
    const familyMembersWithDiagnostics = [];
    for (const member of familyMembers) {
      const ess = await get(
        `SELECT total_score, risk_level, created_at FROM ess_assessments WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1`,
        [member.id]
      );
      const snore = await get(
        `SELECT apnea_events, risk_level, created_at FROM snore_assessments WHERE patient_id = ? ORDER BY created_at DESC LIMIT 1`,
        [member.id]
      );
      familyMembersWithDiagnostics.push({
        id: member.id.toString(),
        name: member.name,
        relation: member.relation,
        gender: member.gender,
        age: member.age,
        avatar_url: publicAvatar(member.avatar_url || ''),
        phone: formatAdminPhone(member.phone),
        ess: ess || null,
        snore: snore || null
      });
    }

    res.json({
      code: 200,
      data: {
        ...patient,
        avatar_url: publicAvatar(patient.avatar_url || patient.user_avatar || ''),
        total_spent: Number(totalSpentRow?.total_spent || 0),
        latest_medical_record: latestMedicalRecord || null,
        active_treatment: activeTreatment || null,
        next_followup: nextFollowup || null,
        appointments,
        family_members: familyMembersWithDiagnostics
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取患者详情失败' });
  }
});

app.get('/api/admin/patients/:id/phone', authenticateToken, async (req, res) => {
  const { id } = req.params;

  if (!hasAdminPermission(req.user, ['patient:phone:view'])) {
    return res.status(403).json({ code: 403, message: '您没有权限执行手机号解密操作' });
  }

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权查看该门店患者的手机号' });
  }

  try {
    const patient = await get('SELECT name, phone FROM patients WHERE id = ?', [id]);
    if (!patient) {
      return res.status(404).json({ code: 404, message: '患者不存在' });
    }

    // Write audit log for high-risk data access
    await logAdminAction(
      req.user.id,
      'decrypt_phone',
      'patient',
      id,
      { name: patient.name, reason: '管理员在后台查看了解密后的手机号' }
    );

    res.json({ code: 200, data: { phone: formatAdminPhone(patient.phone, true) } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '解密患者手机号失败' });
  }
});

app.get('/api/admin/patients/:id/orders', authenticateToken, async (req, res) => {
  const { id } = req.params;
  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权访问该患者的订单记录' });
  }

  try {
    const patient = await get('SELECT user_id FROM patients WHERE id = ?', [id]);
    if (!patient) {
      return res.status(404).json({ code: 404, message: '患者不存在' });
    }

    const scope = orderReadScope(req.user, 'o');
    const list = await query(
      `SELECT o.*, u.nickname as buyer_nickname, u.phone as buyer_phone
       FROM orders o
       JOIN users u ON o.user_id = u.id
       WHERE o.user_id = ? AND ${scope.sql}
       ORDER BY o.created_at DESC`,
      [patient.user_id, ...scope.params]
    );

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

    for (const order of list) {
      order.buyer_phone = formatAdminPhone(order.buyer_phone);
      order.items = orderItemsMap[order.id] || [];
      try {
        order.shipping_address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address) : order.shipping_address;
      } catch (error) {
        // Keep original value if historical data is not JSON.
      }
    }

    res.json({ code: 200, data: list });
  } catch (error) {
    console.error('Failed to get patient orders:', error);
    res.status(500).json({ code: 500, message: '获取患者订单记录失败' });
  }
});

// Medical Records (病历)
app.get('/api/admin/patients/:id/medical-records', authenticateToken, async (req, res) => {
  const { id } = req.params;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权访问该患者的病历信息' });
  }

  try {
    let sql = `
       SELECT r.*, d.name as doctor_name, d.title as doctor_title, d.specialty as doctor_specialty, s.name as store_name
       FROM medical_records r
       JOIN doctors d ON r.doctor_id = d.id
       JOIN stores s ON r.store_id = s.id
       WHERE r.patient_id = ?
    `;
    const params = [id];
    if (req.query.appointment_id !== undefined) {
      const appointmentId = Number(req.query.appointment_id);
      if (!Number.isSafeInteger(appointmentId) || appointmentId <= 0) return res.status(400).json({code:400,message:'预约编号无效'});
      sql += ' AND r.appointment_id = ?';
      params.push(appointmentId);
    }
    const scope = medicalReadScope(req.user, 'r');
    if (scope) { sql += ` AND ${scope.sql}`; params.push(...scope.params); }
    sql += ` ORDER BY r.visit_date DESC`;

    const records = await query(sql, params);
    res.json({
      code: 200,
      data: records.map(record => ({
        ...record,
        attachments: safeJsonArray(record.attachments)
      }))
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取门诊病历失败' });
  }
});

app.put('/api/admin/patients/:id/medical-records/:recordId/attachments', authenticateToken, async (req, res) => {
  const { id, recordId } = req.params;
  const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权维护该患者的病历附件' });
  }

  try {
    const record = await get('SELECT id FROM medical_records WHERE id = ? AND patient_id = ?', [recordId, id]);
    if (!record) {
      return res.status(404).json({ code: 404, message: '病历记录不存在' });
    }

    for (const item of attachments) {
      const path = privateUploadPath(item?.url);
      if (!path || !await canReadPrivateUpload(path, req.user)) {
        return res.status(403).json({ code: 403, message: '附件不存在或无权使用该附件' });
      }
    }
    const normalized = attachments
      .filter(item => item && item.url)
      .map(item => ({
        name: String(item.name || '病历附件').slice(0, 120),
        url: privateUploadPath(item.url),
        path: privateUploadPath(item.url),
        size: Number(item.size || 0),
        mimeType: item.mimeType ? String(item.mimeType) : '',
        uploaded_at: item.uploaded_at || new Date().toISOString()
      }));

    await runAndNotify(
      `UPDATE medical_records SET attachments = ? WHERE id = ? AND patient_id = ?`,
      [JSON.stringify(normalized), recordId, id], 'medical', recordId, 'updated'
    );
    await logAdminAction(req.user.id, 'update_medical_record_attachments', 'medical_record', recordId, { patientId: id, count: normalized.length });
    res.json({ code: 200, message: '保存病历附件成功', data: normalized });
  } catch (error) {
    console.error('Failed to save medical record attachments:', error);
    res.status(500).json({ code: 500, message: '保存病历附件失败' });
  }
});

app.post('/api/admin/patients/:id/medical-records', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { doctor_id, store_id, appointment_id, visit_date, diagnosis, prescription, doctor_advice, note, medical_history, allergy_history } = req.body;

  if (!doctor_id || !store_id || !visit_date || !diagnosis) {
    return res.status(400).json({ code: 400, message: '必填信息缺失（医生、门店、就诊日期、诊断结果）' });
  }

  if (req.user.role !== 'super_admin' && !canAccessStore(req.user, store_id)) {
    return res.status(403).json({ code: 403, message: '您无权在该门店创建病历' });
  }
  if (req.user.role === 'doctor' && req.user.doctor_id && Number(req.user.doctor_id) !== Number(doctor_id)) {
    return res.status(403).json({ code: 403, message: '医生账号只能以本人身份创建病历' });
  }

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权为该患者添加病历' });
  }

  try {
    const recordId = await transaction(async (conn) => {
      if (appointment_id) {
        const [[appointment]] = await conn.execute('SELECT * FROM appointments WHERE id = ? FOR UPDATE', [appointment_id]);
        if (!appointment || Number(appointment.patient_id) !== Number(id)) throw businessError('预约与病历患者不一致', 400);
        await assertConsultationAllowed(conn, appointment, { doctor_id, store_id });
      }
      // 1. Insert record
      const [mrResult] = await conn.execute(
        `INSERT INTO medical_records (patient_id, doctor_id, store_id, appointment_id, visit_date, diagnosis, prescription, doctor_advice, note)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, doctor_id, store_id, appointment_id || null, visit_date, diagnosis, prescription || null, doctor_advice || null, note || null]
      );
      const newRecordId = mrResult.insertId;

      // Update patient's medical history and allergy history
      const [[prevPatientRow]] = await conn.execute('SELECT medical_history, allergy_history FROM patients WHERE id = ? FOR UPDATE', [id]);
      const prevMedical = String(prevPatientRow?.medical_history || '').trim();
      const nextMedical = String(medical_history || '').trim();
      const prevAllergy = String(prevPatientRow?.allergy_history || '').trim();
      const nextAllergy = String(allergy_history || '').trim();
      await conn.execute(
        `UPDATE patients SET medical_history = ?, allergy_history = ? WHERE id = ?`,
        [nextMedical || null, nextAllergy || null, id]
      );
      if (prevMedical !== nextMedical || prevAllergy !== nextAllergy) {
        const [[op]] = await conn.execute('SELECT name, username FROM admin_users WHERE id = ? LIMIT 1', [req.user.id]);
        const operatorName = String(op?.name || op?.username || req.user.name || req.user.username || '管理员').trim();
        await conn.execute(
          `INSERT INTO patient_medical_history_logs
             (patient_id, prev_medical_history, new_medical_history, prev_allergy_history, new_allergy_history, operator_id, operator_name, remark)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, prevMedical, nextMedical, prevAllergy, nextAllergy, req.user.id || null, operatorName, '通过门诊诊疗录入更新']
        );
      }

      // 2. If appointment_id is supplied, mark appointment as completed
      if (appointment_id) {
        await conn.execute(`UPDATE appointments SET status = 'completed', consultation_completed_at=COALESCE(consultation_completed_at,CURRENT_TIMESTAMP) WHERE id = ?`, [appointment_id]);
        const [[appointment]] = await conn.execute('SELECT * FROM appointments WHERE id=?', [appointment_id]);
        await notifyConsultationCompleted(conn, appointment, newRecordId);
      } else {
        await notifyBusiness(conn, 'medical', newRecordId, 'updated');
      }
      return newRecordId;
    });

    await logAdminAction(req.user.id, 'create_medical_record', 'medical_record', recordId, {
      patient_id: id,
      doctor_id,
      store_id,
      visit_date,
      diagnosis
    });

    res.json({ code: 200, message: '新增病历成功', data: { id: recordId } });
  } catch (error) {
    console.error('Failed to create medical record inside transaction:', error);
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '新增病历失败' });
  }
});

const getConsultationAppointment = async (id, user, medicalRecord, actionText) => {
  const appt = await get(`SELECT * FROM appointments WHERE id = ?`, [id]);
  if (!appt) {
    const error = new Error('预约不存在');
    error.statusCode = 404;
    throw error;
  }
  if (user.role !== 'super_admin' && !canAccessStore(user, appt.store_id)) {
    const error = new Error(`您无权${actionText}该门店预约`);
    error.statusCode = 403;
    throw error;
  }
  if (user.role === 'doctor' && user.doctor_id && Number(user.doctor_id) !== Number(appt.doctor_id)) {
    const error = new Error(`医生账号只能${actionText}自己的预约`);
    error.statusCode = 403;
    throw error;
  }
  if (!await verifyPatientAccess(appt.patient_id, user)) {
    const error = new Error('您无权操作该患者');
    error.statusCode = 403;
    throw error;
  }
  if (
    user.role === 'doctor' &&
    user.doctor_id &&
    medicalRecord.doctor_id &&
    Number(medicalRecord.doctor_id) !== Number(user.doctor_id)
  ) {
    const error = new Error(`医生账号只能以本人身份${actionText}诊疗`);
    error.statusCode = 403;
    throw error;
  }
  return appt;
};

const saveAppointmentMedicalRecord = async (conn, appt, medicalRecord, notifyUpdate = true, user = null) => {
  const visitDate = medicalRecord.visit_date || formatShanghaiDate();
  const doctorId = medicalRecord.doctor_id || appt.doctor_id;
  const storeId = medicalRecord.store_id || appt.store_id;
  const [existingRows] = await conn.execute(
    `SELECT id FROM medical_records WHERE appointment_id = ? ORDER BY id DESC LIMIT 1`,
    [appt.id]
  );

  let medicalRecordId = existingRows[0] ? existingRows[0].id : null;
  if (medicalRecordId) {
    await conn.execute(
      `UPDATE medical_records
       SET doctor_id = ?, store_id = ?, visit_date = ?, diagnosis = ?, prescription = ?, doctor_advice = ?, note = ?
       WHERE id = ?`,
      [
        doctorId,
        storeId,
        visitDate,
        medicalRecord.diagnosis,
        medicalRecord.prescription || null,
        medicalRecord.doctor_advice || null,
        medicalRecord.note || null,
        medicalRecordId
      ]
    );
  } else {
    const [mrResult] = await conn.execute(
      `INSERT INTO medical_records (patient_id, doctor_id, store_id, appointment_id, visit_date, diagnosis, prescription, doctor_advice, note)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        appt.patient_id,
        doctorId,
        storeId,
        appt.id,
        visitDate,
        medicalRecord.diagnosis,
        medicalRecord.prescription || null,
        medicalRecord.doctor_advice || null,
        medicalRecord.note || null
      ]
    );
    medicalRecordId = mrResult.insertId;
  }

  const [[prevPatientRow]] = await conn.execute('SELECT medical_history, allergy_history FROM patients WHERE id = ? FOR UPDATE', [appt.patient_id]);
  const prevMedical = String(prevPatientRow?.medical_history || '').trim();
  const prevAllergy = String(prevPatientRow?.allergy_history || '').trim();
  const nextMedical = medicalRecord.medical_history ? String(medicalRecord.medical_history).trim() : prevMedical;
  const nextAllergy = medicalRecord.allergy_history ? String(medicalRecord.allergy_history).trim() : prevAllergy;
  await conn.execute(
    `UPDATE patients SET medical_history = COALESCE(?, medical_history), allergy_history = COALESCE(?, allergy_history) WHERE id = ?`,
    [medicalRecord.medical_history || null, medicalRecord.allergy_history || null, appt.patient_id]
  );
  if (prevMedical !== nextMedical || prevAllergy !== nextAllergy) {
    const [[op]] = await conn.execute('SELECT name, username FROM admin_users WHERE id = ? LIMIT 1', [user?.id || 0]);
    const operatorName = String(op?.name || op?.username || user?.name || user?.username || '医生').trim();
    await conn.execute(
      `INSERT INTO patient_medical_history_logs
         (patient_id, prev_medical_history, new_medical_history, prev_allergy_history, new_allergy_history, operator_id, operator_name, remark)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [appt.patient_id, prevMedical, nextMedical, prevAllergy, nextAllergy, user?.id || null, operatorName, '通过接诊工作台诊疗录入更新']
    );
  }

  if (notifyUpdate) await notifyBusiness(conn, 'medical', medicalRecordId, 'updated');
  return {
    medicalRecordId,
    visitDate,
    doctorId,
    storeId
  };
};

app.post('/api/admin/appointments/:id/save-consultation', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { medical_record } = req.body;
  if (!medical_record || !medical_record.diagnosis) {
    return res.status(400).json({ code: 400, message: '诊断病历信息不能为空' });
  }

  try {
    const appt = await getConsultationAppointment(id, req.user, medical_record, '保存');
    const result = await transaction(async (conn) => {
      const { current } = await lockAppointmentChange(conn, appt);
      await assertConsultationAllowed(conn, current, medical_record, true);
      return saveAppointmentMedicalRecord(conn, current, medical_record, true, req.user);
    });

    await logAdminAction(req.user.id, 'save_consultation', 'appointment', id, result);
    res.json({ code: 200, message: '诊疗信息已保存', data: result });
  } catch (error) {
    console.error('Save consultation error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '保存诊疗信息失败' });
  }
});

app.post('/api/admin/appointments/:id/complete-consultation', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { medical_record, treatment, adjustment, follow_up } = req.body;
  if (treatment?.create) return res.status(400).json({code:400,message:'初次治疗建档请在交付管理完成试戴时办理'});
  if (!medical_record || !medical_record.diagnosis) {
    return res.status(400).json({ code: 400, message: '诊断病历信息不能为空' });
  }

  try {
    const appt = await getConsultationAppointment(id, req.user, medical_record, '完成');

    const result = await transaction(async (conn) => {
      const { current } = await lockAppointmentChange(conn, appt);
      await assertConsultationAllowed(conn, current, medical_record);
      // Match standalone treatment writers before any patient FK or device write.
      if (treatment || adjustment) {
        await conn.execute('SELECT id FROM patients WHERE id = ? FOR UPDATE', [current.patient_id]);
      }
      const { medicalRecordId, visitDate, doctorId } = await saveAppointmentMedicalRecord(conn, appt, medical_record, false, req.user);

      let treatmentId = treatment && treatment.treatment_id ? treatment.treatment_id : null;
      if (treatmentId && !treatment.create) {
        const [[existingTreatment]] = await conn.execute(`SELECT tr.id FROM treatment_records tr
          JOIN medical_records mr ON mr.id=tr.medical_record_id
          WHERE tr.id=? AND tr.patient_id=? AND mr.store_id=? FOR UPDATE`, [treatmentId, appt.patient_id, appt.store_id]);
        if (!existingTreatment) throw businessError('治疗档案与当前患者或门店不一致', 403);
      }

      if (adjustment && adjustment.create && treatmentId) {
        if (adjustment.operator_id && Number(adjustment.operator_id) !== Number(doctorId)) throw businessError('调整记录操作医生必须与接诊医生一致', 400);
        if (adjustment.adjusted_advancement === undefined || adjustment.adjusted_advancement === null || isNaN(adjustment.adjusted_advancement) || adjustment.adjusted_advancement < 0 || adjustment.adjusted_advancement > 15) {
          const err = new Error('单次设备调整量参数必须在 0 ~ 15 mm 之间');
          err.statusCode = 400;
          throw err;
        }
        const treatmentDeviceRows = await lockActiveTreatment(conn, treatmentId, appt.patient_id);
        await conn.execute(
          `INSERT INTO device_adjustments (patient_device_id, treatment_id, adjust_date, operator_id, adjusted_advancement, patient_feedback, instructions, medical_record_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            treatmentDeviceRows ? treatmentDeviceRows.patient_device_id : null,
            treatmentId,
            adjustment.adjust_date || visitDate,
            adjustment.operator_id || doctorId,
            adjustment.adjusted_advancement,
            adjustment.patient_feedback || null,
            adjustment.instructions || null,
            medicalRecordId
          ]
        );
        await conn.execute(
          `UPDATE treatment_records SET current_advancement = ?, next_adjust_date = ? WHERE id = ?`,
          [adjustment.adjusted_advancement, adjustment.next_adjust_date || null, treatmentId]
        );
        if (treatmentDeviceRows && treatmentDeviceRows.patient_device_id) {
          await conn.execute(
            `UPDATE patient_devices SET current_advancement = ?, next_adjust_date = ? WHERE id = ?`,
            [adjustment.adjusted_advancement, adjustment.next_adjust_date || null, treatmentDeviceRows.patient_device_id]
          );
        }
        await conn.execute(
          `INSERT INTO treatment_timelines (user_id, patient_id, treatment_id, event_date, event_title, event_desc, event_type, doctor_name, color, icon)
           VALUES (?, ?, ?, ?, '设备参数调整', ?, 'adjust', ?, '#F59E0B', 'adjust')`,
          [
            appt.user_id,
            appt.patient_id,
            treatmentId,
            adjustment.adjust_date || visitDate,
            `前伸量调整至 ${adjustment.adjusted_advancement}mm${adjustment.instructions ? `，${adjustment.instructions}` : ''}`,
            appt.doctor_name || ''
          ]
        );
      }

      if (follow_up && follow_up.create && follow_up.due_date) {
        const followerId = follow_up.follower_id || req.user.id;
        const [[followerRows]] = await conn.execute(`SELECT id FROM admin_users WHERE id = ? AND status = 'online'`, [followerId]);
        if (!followerRows) {
          const err = new Error('请选择有效的后台跟进人');
          err.statusCode = 400;
          throw err;
        }
        const [followupResult] = await conn.execute(
          `INSERT INTO follow_up_tasks (patient_id, follower_id, title, description, due_date, status)
           VALUES (?, ?, ?, ?, ?, 'pending')`,
          [
            appt.patient_id,
            followerId,
            follow_up.title,
            follow_up.description || '',
            follow_up.due_date
          ]
        );
        await notifyBusiness(conn, 'followup', followupResult.insertId, 'scheduled');
      }

      await conn.execute(`UPDATE appointments SET status = 'completed', consultation_completed_at=COALESCE(consultation_completed_at,CURRENT_TIMESTAMP), updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [appt.id]);
      await notifyConsultationCompleted(conn, current, medicalRecordId);

      if (treatmentId) await notifyBusiness(conn, 'treatment', treatmentId, 'updated');
      return { medicalRecordId, treatmentId };
    });

    await logAdminAction(req.user.id, 'complete_consultation', 'appointment', id, result);
    res.json({ code: 200, message: '接诊已完成', data: result });
  } catch (error) {
    console.error('Complete consultation error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '结束接诊失败' });
  }
});

app.post('/api/admin/appointments/:id/postpone', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const newPostponeCount = await transaction(async conn => {
      const [[snapshot]] = await conn.execute('SELECT doctor_id FROM appointments WHERE id = ?', [id]);
      if (!snapshot) throw businessError('预约记录不存在', 404);
      // Serialize queue numbering across appointments for the same doctor.
      await conn.execute('SELECT id FROM doctors WHERE id = ? FOR UPDATE', [snapshot.doctor_id]);
      const [[appt]] = await conn.execute('SELECT * FROM appointments WHERE id = ? FOR UPDATE', [id]);
      if (!appt) throw businessError('预约记录不存在', 404);
      if (Number(appt.doctor_id) !== Number(snapshot.doctor_id)) throw businessError('预约医生已变更，请刷新', 409);
      if (!canAccessStore(req.user, appt.store_id) ||
          (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(appt.doctor_id)))) {
        throw businessError('您无权顺延该预约', 403);
      }
      if (TERMINAL_STATUSES.has(appt.status) || appt.status === 'pending_payment') throw businessError('当前预约状态不能顺延', 409);
      const [[maxPostponeRes]] = await conn.execute(
        'SELECT MAX(postpone_count) as max_val FROM appointments WHERE doctor_id = ? AND appointment_date = ?',
        [appt.doctor_id, appt.appointment_date]
      );
      const count = Number(maxPostponeRes.max_val || 0) + 1;
      await conn.execute('UPDATE appointments SET postpone_count = ? WHERE id = ?', [count, id]);
      return count;
    });
    res.json({ code: 200, message: '顺延成功', data: { postpone_count: newPostponeCount } });
  } catch (error) {
    console.error('Failed to postpone appointment:', error);
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '顺延失败' });
  }
});

// Sleep Assessments (睡眠与鼾声评估详情)
app.get('/api/admin/assessments/ess/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const ess = await get('SELECT * FROM ess_assessments WHERE id = ?', [id]);
    if (!ess) return res.status(404).json({ code: 404, message: 'ESS评估记录不存在' });

    if (ess.patient_id) {
      if (!await verifyPatientAccess(ess.patient_id, req.user)) {
        return res.status(403).json({ code: 403, message: '您无权访问该评估记录' });
      }
    } else if (!await verifyUserAccess(ess.user_id, req.user)) {
      return res.status(403).json({ code: 403, message: '您无权访问该评估记录' });
    }

    res.json({ code: 200, data: ess });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取ESS评估详情失败' });
  }
});

app.get('/api/admin/assessments/snore/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const snore = await get('SELECT * FROM snore_assessments WHERE id = ?', [id]);
    if (!snore) return res.status(404).json({ code: 404, message: '鼾声评估记录不存在' });

    if (snore.patient_id) {
      if (!await verifyPatientAccess(snore.patient_id, req.user)) {
        return res.status(403).json({ code: 403, message: '您无权访问该评估记录' });
      }
    } else if (!await verifyUserAccess(snore.user_id, req.user)) {
      return res.status(403).json({ code: 403, message: '您无权访问该评估记录' });
    }

    res.json({ code: 200, data: snore });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取鼾声评估详情失败' });
  }
});

// Treatment Records (治疗建档 & 随访数据)
app.get('/api/admin/patients/:id/treatment', authenticateToken, async (req, res) => {
  const { id } = req.params;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权访问该患者的治疗建档信息' });
  }

  try {
    const scope=treatmentReadScope(req.user,'pd',true);
    const tr = await get(
      `SELECT pd.*,
              COALESCE(pd.bound_at, pd.created_at) AS start_date,
              d.name as doctor_name
       FROM patient_devices pd
       LEFT JOIN doctors d ON pd.bind_doctor_id = d.id
       WHERE pd.patient_id = ? AND pd.status = 'active' AND ${scope.sql} ORDER BY pd.id DESC LIMIT 1`,
      [id,...scope.params]
    );

    if (!tr) {
      return res.json({ code: 200, data: null });
    }

    // Fetch wearing logs
    const logs = await query(
      `SELECT * FROM wearing_logs WHERE patient_device_id = ? AND source = 'mini_program_checkin' ORDER BY date DESC LIMIT 30`,
      [tr.patient_device_id || tr.id]
    );

    // Fetch device adjustments
    const adjustments = await query(
      `SELECT a.*, COALESCE(a.operator_name_snapshot,d.name) as operator_name
       FROM device_adjustments a
       LEFT JOIN doctors d ON a.operator_id = d.id
       WHERE a.patient_device_id = ? 
       ORDER BY a.adjust_date DESC`,
      [tr.patient_device_id || tr.id]
    );

    res.json({
      code: 200,
      data: {
        ...tr,
        device: tr.device_product_id ? {
          id: String(tr.device_product_id),
          name: tr.device_name_snapshot || tr.device_model,
          image_url: tr.device_image_snapshot || '',
          price: Number(tr.device_price_snapshot || 0),
          description: tr.device_description_snapshot || ''
        } : null,
        logs,
        adjustments
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取阻鼾器治疗建档信息失败' });
  }
});

async function assertClinicalDoctor(conn, doctorId, user) {
  if (!Number.isSafeInteger(Number(doctorId)) || Number(doctorId) <= 0) throw businessError('请选择有效医生', 400);
  const [[doctor]] = await conn.execute('SELECT id, name FROM doctors WHERE id = ? AND status = 1', [doctorId]);
  if (!doctor) throw businessError('医生不存在或已停用', 400);
  if (user.role !== 'super_admin') {
    const [stores] = await conn.execute('SELECT store_id FROM doctor_store_mapping WHERE doctor_id = ?', [doctorId]);
    if (!stores.some(row => canAccessStore(user, row.store_id))) throw businessError('医生不属于您有权限的门店', 403);
  }
  return doctor;
}

function validateAdvancement(value) {
  // DECIMAL(4,2) storage constraint, not a clinical recommendation.
  if (value === null || value === '' || typeof value === 'boolean' || !Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 99.99) {
    throw businessError('前伸量必须为有效的非负数且不超过99.99', 400);
  }
}

async function lockActiveTreatment(conn, treatmentId, patientId) {
  const [[treatment]] = await conn.execute('SELECT * FROM treatment_records WHERE id = ? AND patient_id = ? FOR UPDATE', [treatmentId, patientId]);
  if (!treatment) throw businessError('该患者的治疗档案不存在', 404);
  if (treatment.status !== 'active') throw businessError('治疗档案已停用，请刷新', 409);
  if (treatment.patient_device_id) {
    const [[device]] = await conn.execute('SELECT patient_id, bind_treatment_record_id, status FROM patient_devices WHERE id = ? FOR UPDATE', [treatment.patient_device_id]);
    if (!device || Number(device.patient_id) !== Number(patientId) || Number(device.bind_treatment_record_id) !== Number(treatmentId) || device.status !== 'active') {
      throw businessError('设备与治疗档案不一致，请先核对', 409);
    }
  }
  return treatment;
}

app.post('/api/admin/patients/:id/treatment', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { doctor_id, device_product_id, initial_advancement, start_date } = req.body;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权为该患者进行治疗建档' });
  }
  if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(doctor_id))) {
    return res.status(403).json({ code: 403, message: '医生账号只能以本人身份治疗建档' });
  }
  if (!device_product_id) {
    return res.status(400).json({ code: 400, message: '请选择已上架的物理阻鼾器设备' });
  }

  try {
    validateAdvancement(initial_advancement);
    const treatmentId = await transaction(async conn => {
      // Every replacement and adjustment locks the patient before its clinical rows.
      const [[patient]] = await conn.execute(`SELECT id, user_id FROM patients WHERE id = ? FOR UPDATE`, [id]);
      if (!patient) {
        throw businessError('患者不存在', 404);
      }
      await assertClinicalDoctor(conn, doctor_id, req.user);
      const [[deviceProduct]] = await conn.execute(
        `SELECT id, name, image_url, price, description
         FROM products
         WHERE id = ? AND category = 'device' AND status IN ('on', 'admin_only') AND deleted_at IS NULL
         LIMIT 1`,
        [device_product_id]
      );
      if (!deviceProduct) {
        throw businessError('请选择已上架的物理阻鼾器设备', 400);
      }

      const treatmentStartDate = start_date || formatShanghaiDate();

      await conn.execute(`UPDATE treatment_records SET status = 'paused' WHERE patient_id = ? AND status = 'active'`, [id]);
      await conn.execute(`UPDATE patient_devices SET status = 'replaced' WHERE patient_id = ? AND status = 'active'`, [id]);

      const deviceSnapshot = buildTreatmentDeviceSnapshot(deviceProduct);
      const [result] = await conn.execute(
        `INSERT INTO treatment_records (
           patient_id, doctor_id, device_product_id,
           device_product_name, device_product_image_url, device_product_price, device_product_description,
           device_model, initial_advancement, current_advancement, start_date, status
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
        [
          id,
          doctor_id,
          deviceSnapshot.id,
          deviceSnapshot.name,
          deviceSnapshot.imageUrl,
          deviceSnapshot.price,
          deviceSnapshot.description,
          deviceSnapshot.name,
          initial_advancement,
          initial_advancement,
          treatmentStartDate
        ]
      );
      const [patientDeviceResult] = await conn.execute(
        `INSERT INTO patient_devices (
           patient_id, bind_treatment_record_id, bind_doctor_id, device_product_id,
           device_name_snapshot, device_image_snapshot, device_price_snapshot, device_description_snapshot,
           device_model, initial_advancement, current_advancement, bound_at, next_adjust_date, status
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'active')`,
        [
          id,
          result.insertId,
          doctor_id,
          deviceSnapshot.id,
          deviceSnapshot.name,
          deviceSnapshot.imageUrl,
          deviceSnapshot.price,
          deviceSnapshot.description,
          deviceSnapshot.name,
          initial_advancement,
          initial_advancement,
          treatmentStartDate
        ]
      );
      await conn.execute(`UPDATE treatment_records SET patient_device_id = ? WHERE id = ?`, [patientDeviceResult.insertId, result.insertId]);
      await conn.execute(
        `INSERT INTO treatment_timelines (user_id, patient_id, treatment_id, event_date, event_title, event_desc, event_type, doctor_name, color, icon)
         VALUES (?, ?, ?, ?, ?, ?, 'milestone', (SELECT name FROM doctors WHERE id = ?), '#3B6BF5', 'device')`,
        [
          patient.user_id,
          id,
          result.insertId,
          treatmentStartDate,
          '建立物理阻鼾治疗档案',
          `绑定设备：${deviceSnapshot.name}，初始前伸量 ${initial_advancement}mm`,
          doctor_id
        ]
      );

      await notifyBusiness(conn, 'treatment', result.insertId, 'updated');
      return result.insertId;
    });
    res.json({ code: 200, message: '治疗建档成功', data: { id: treatmentId } });
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '治疗建档失败' });
  }
});

// Device Adjustments (参数微调)
app.post('/api/admin/patients/:id/treatment/adjustments', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { treatment_id, adjust_date, operator_id, adjusted_advancement, patient_feedback, instructions, next_adjust_date } = req.body;

  if (!treatment_id || !adjust_date || !operator_id || adjusted_advancement === undefined) {
    return res.status(400).json({ code: 400, message: '参数微调必填项缺失' });
  }

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权为该患者添加微调记录' });
  }
  if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(operator_id))) {
    return res.status(403).json({ code: 403, message: '医生账号只能以本人身份添加微调记录' });
  }

  try {
    validateAdvancement(adjusted_advancement);
    const adjustmentId = await transaction(async conn => {
      const [[patient]] = await conn.execute('SELECT id, user_id FROM patients WHERE id = ? FOR UPDATE', [id]);
      if (!patient) throw businessError('患者不存在', 404);
      const device = await lockActiveTreatment(conn, treatment_id, id);
      const doctor = await assertClinicalDoctor(conn, operator_id, req.user);
      const [result] = await conn.execute(
        `INSERT INTO device_adjustments (patient_device_id, treatment_id, adjust_date, operator_id, adjusted_advancement, patient_feedback, instructions)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [device?.patient_device_id || null, treatment_id, adjust_date, operator_id, adjusted_advancement, patient_feedback || null, instructions || null]
      );

      await conn.execute(
        `UPDATE treatment_records
         SET current_advancement = ?, next_adjust_date = ?
         WHERE id = ?`,
        [adjusted_advancement, next_adjust_date || null, treatment_id]
      );
      if (device?.patient_device_id) {
        await conn.execute(
          `UPDATE patient_devices
           SET current_advancement = ?, next_adjust_date = ?
           WHERE id = ?`,
          [adjusted_advancement, next_adjust_date || null, device.patient_device_id]
        );
      }
      await conn.execute(
        `INSERT INTO treatment_timelines (user_id, patient_id, treatment_id, event_date, event_title, event_desc, event_type, doctor_name, color, icon)
         VALUES (?, ?, ?, ?, '设备参数调整', ?, 'adjust', ?, '#F59E0B', 'adjust')`,
        [
          patient.user_id,
          id,
          treatment_id,
          adjust_date,
          `前伸量调整至 ${adjusted_advancement}mm${instructions ? `，${instructions}` : ''}`,
          doctor.name
        ]
      );
      await notifyBusiness(conn, 'treatment', treatment_id, 'updated');
      return result.insertId;
    });

    await logAdminAction(req.user.id, 'create_device_adjustment', 'device_adjustment', adjustmentId, {
      treatment_id,
      operator_id,
      adjusted_advancement,
      adjust_date
    });

    res.json({ code: 200, message: '添加参数微调成功' });
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '添加参数微调失败' });
  }
});

// Follow Up Tasks (随访工作流)
app.get('/api/admin/patients/:id/follow-ups', authenticateToken, async (req, res) => {
  const { id } = req.params;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权访问该患者的随访记录' });
  }

  try {
    const scope=followupReadScope(req.user,'t');
    const tasks = await query(
      `SELECT t.*, au.name as follower_name
       FROM follow_up_tasks t
       JOIN admin_users au ON t.follower_id = au.id
       WHERE t.patient_id = ? AND ${scope.sql}
       ORDER BY t.due_date DESC`,
      [id,...scope.params]
    );

    const taskIds = tasks.map(t => t.id);
    let records = [];
    if (taskIds.length > 0) {
      const placeholders = taskIds.map(() => '?').join(',');
      records = await query(
        `SELECT r.*, au.name as follower_name
         FROM follow_up_records r
         JOIN admin_users au ON r.follower_id = au.id
         WHERE r.task_id IN (${placeholders})
         ORDER BY r.created_at DESC`,
        taskIds
      );
    }

    res.json({ code: 200, data: { tasks, records } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取随访记录失败' });
  }
});

app.post('/api/admin/patients/:id/follow-ups', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { follower_id, title, description, due_date } = req.body;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权为该患者创建随访任务' });
  }
  if (!title || !due_date || !follower_id) {
    return res.status(400).json({ code: 400, message: '跟进人、随访标题和计划日期不能为空' });
  }
  if (!await getActiveFollower(follower_id)) {
    return res.status(400).json({ code: 400, message: '跟进人不存在或已停用' });
  }

  try {
    const result = await runAndNotify(`INSERT INTO follow_up_tasks (patient_id, follower_id, title, description, due_date, status)
       VALUES (?, ?, ?, ?, ?, 'pending')`, [id, follower_id, title, description || null, due_date], 'followup',null,'scheduled');
    res.json({ code: 200, message: '创建随访任务成功', data: { id: result.id } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '创建随访任务失败' });
  }
});

app.post('/api/admin/patients/:id/follow-ups/records', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { task_id, contact_type, summary } = req.body;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权为该患者保存随访沟通记录' });
  }
  if (!contact_type || !summary) {
    return res.status(400).json({ code: 400, message: '联系方式和随访内容不能为空' });
  }

  try {
    await transaction(async conn => {
      const [[task]] = await conn.execute('SELECT * FROM follow_up_tasks WHERE id = ? AND patient_id = ? FOR UPDATE', [task_id, id]);
      if (!task) throw businessError('随访任务不存在', 404);
      if (task.status !== 'pending') throw businessError('该随访任务当前不能执行', 409);
      await conn.execute(
        `INSERT INTO follow_up_records (task_id, follower_id, contact_type, summary)
         VALUES (?, ?, ?, ?)`,
        [task_id, req.user.id, contact_type, summary]
      );
    
      // Complete the task
      await conn.execute(`UPDATE follow_up_tasks SET status = 'completed' WHERE id = ?`, [task_id]);
      await notifyFollowupCompleted(conn, task);
    });

    res.json({ code: 200, message: '记录随访内容并完成任务成功' });
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '保存随访沟通记录失败' });
  }
});

app.put('/api/admin/patients/:id/follow-ups/:taskId', authenticateToken, async (req, res) => {
  const { id, taskId } = req.params;
  const { due_date, status, description, title, follower_id } = req.body;

  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权修改该患者的随访任务' });
  }

  try {
    await transaction(async conn => {
      const [[task]] = await conn.execute('SELECT * FROM follow_up_tasks WHERE id = ? AND patient_id = ? FOR UPDATE', [taskId, id]);
      if (!task) throw businessError('随访任务不存在', 404);
      const nextStatus = status ?? task.status;
      if (!['pending', 'completed', 'cancelled'].includes(nextStatus)) throw businessError('无效的随访状态', 400);
      if (task.status !== 'pending' && nextStatus !== task.status) throw businessError('已结束随访不能修改状态', 409);
      if (task.status === 'pending' && nextStatus === 'completed') throw businessError('请填写随访沟通记录后完成任务', 409);
      const nextFollowerId = follower_id ?? task.follower_id;
      const [[follower]] = await conn.execute("SELECT id FROM admin_users WHERE id = ? AND status = 'online'", [nextFollowerId]);
      if (!follower) throw businessError('跟进人不存在或已停用', 400);
      await conn.execute(
        `UPDATE follow_up_tasks
         SET title = ?, description = ?, due_date = ?, status = ?, follower_id = ?
         WHERE id = ? AND patient_id = ?`,
        [
          title ?? task.title,
          description ?? task.description,
          due_date ?? task.due_date,
          nextStatus,
          nextFollowerId,
          taskId,
          id
        ]
      );
      if (task.status === 'pending' && (nextStatus !== task.status || (due_date && formatDate(due_date) !== formatDate(task.due_date)))) {
        await notifyBusiness(conn, 'followup', taskId, 'scheduled');
      }
    });
    await logAdminAction(req.user.id, 'update_follow_up', 'follow_up_task', taskId, { patientId: id, status, due_date });
    res.json({ code: 200, message: '更新随访任务成功' });
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '更新随访任务失败' });
  }
});

// ----------------------------------------
// 5. DOCTORS & SCHEDULES
// ----------------------------------------
async function getDoctorStoreRows(doctorIds) {
  if (!doctorIds.length) return {};
  const placeholders = doctorIds.map(() => '?').join(',');
  const rows = await query(
    `SELECT m.doctor_id, s.id as store_id, s.name as store_name
     FROM doctor_store_mapping m
     JOIN stores s ON m.store_id = s.id
     WHERE m.doctor_id IN (${placeholders})
     ORDER BY s.id ASC`,
    doctorIds
  );
  return rows.reduce((acc, row) => {
    if (!acc[row.doctor_id]) acc[row.doctor_id] = [];
    acc[row.doctor_id].push(row);
    return acc;
  }, {});
}

async function normalizeDoctorStoreIds(storeIds, user) {
  const ids = Array.isArray(storeIds)
    ? storeIds.map(id => Number(id)).filter(id => Number.isInteger(id) && id > 0)
    : [];
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length === 0) {
    throw new Error('请至少选择一个就诊门店');
  }
  if (user.role !== 'super_admin') {
    const accessible = assignedStoreIds(user);
    if (!uniqueIds.every(storeId => accessible.includes(storeId))) {
      throw new Error('您无权维护其他门店的医生');
    }
  }
  const placeholders = uniqueIds.map(() => '?').join(',');
  const stores = await query(`SELECT id FROM stores WHERE id IN (${placeholders})`, uniqueIds);
  if (stores.length !== uniqueIds.length) {
    throw new Error('选择的就诊门店不存在');
  }
  return uniqueIds;
}

async function assertDoctorStoreMapping(doctorId, storeId) {
  const mapping = await get(
    `SELECT id FROM doctor_store_mapping WHERE doctor_id = ? AND store_id = ? LIMIT 1`,
    [doctorId, storeId]
  );
  return Boolean(mapping);
}

app.get('/api/admin/doctors', authenticateToken, async (req, res) => {
  const { store_id } = req.query;
  try {
    let sql = `
      SELECT d.*, au.id as admin_user_id, au.username as admin_username, au.status as admin_status
      FROM doctors d
      LEFT JOIN admin_users au ON au.doctor_id = d.id
    `;
    const visible = doctorReadScope(req.user, 'd');
    const params = [...visible.params];
    const whereClauses = [visible.sql];
    if (store_id && store_id !== 'all') {
      whereClauses.push('d.id IN (SELECT doctor_id FROM doctor_store_mapping WHERE store_id=?)');
      params.push(store_id);
    }

    if (whereClauses.length > 0) {
      sql += ` WHERE ` + whereClauses.join(' AND ');
    }

    sql += ` ORDER BY d.id ASC`;
    const list = await query(sql, params);
    const storeMap = await getDoctorStoreRows(list.map(d => d.id));
    const formatted = [];
    for (const d of list) {
      let consultSql = `SELECT COUNT(*) as count FROM appointments WHERE doctor_id = ? AND status = 'completed'`;
      const consultParams = [d.id];
      {
        const scope = appointmentReadScope(req.user, 'appointments');
        consultSql += ` AND ${scope.sql}`;
        consultParams.push(...scope.params);
      }
      const consultRow = await get(consultSql, consultParams);
      const consultCount = consultRow ? consultRow.count : 0;
      
      let reviewSql = `
         SELECT COUNT(*) as count, AVG(rating) as avg_rating 
         FROM appointment_evaluations 
         WHERE doctor_id = ?
      `;
      const reviewParams = [d.id];
      {
        const scope = appointmentReadScope(req.user, 'appointments');
        reviewSql += ` AND appointment_id IN (SELECT id FROM appointments WHERE ${scope.sql})`;
        reviewParams.push(...scope.params);
      }
      const reviewRow = await get(reviewSql, reviewParams);
      const reviewCount = reviewRow ? reviewRow.count : 0;
      const goodReviewRow = await get(
        `${reviewSql.replace('COUNT(*) as count, AVG(rating) as avg_rating', 'COUNT(*) as count')} AND rating >= 4`,
        reviewParams
      );
      const goodReviewCount = goodReviewRow ? goodReviewRow.count : 0;
      let rating = null;
      if (reviewRow && reviewRow.avg_rating !== null) {
        rating = Math.round(Number(reviewRow.avg_rating) * 10) / 10;
      }
      const visibleStores = dataStoreScope(req.user, 'id');
      const storeRows = (storeMap[d.id] || []).filter(row => !visibleStores || dashboardScope(req.user).kind==='all' || dashboardScope(req.user).stores.includes(Number(row.store_id || row.id)));

      formatted.push({
        ...d,
        consult_count: consultCount,
        review_count: reviewCount,
        rating: rating,
        positive_rate: reviewCount > 0 ? Math.round((goodReviewCount / reviewCount) * 100) : null,
        store_ids: storeRows.map(row => row.store_id),
        store_names: storeRows.map(row => row.store_name)
      });
    }
    res.json({ code: 200, data: formatted });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取医生列表失败' });
  }
});

app.post('/api/admin/doctors', authenticateToken, async (req, res) => {
  const { name, title, specialty, hospital, intro, consult_fee, status, is_recommended, expertise, experience_years, experienceYears, avatar_url, store_ids } = req.body;
  if (!name || !title || !specialty) {
    return res.status(400).json({ code: 400, message: '必填信息缺失（姓名、职称、科室）' });
  }

  const expYears = experience_years !== undefined ? Number(experience_years) : (experienceYears !== undefined ? Number(experienceYears) : 0);
  const isRecommendedVal = is_recommended === undefined ? 1 : (is_recommended === 0 || is_recommended === false || is_recommended === '0' || is_recommended === 'false' ? 0 : 1);

  try {
    const normalizedStoreIds = await normalizeDoctorStoreIds(store_ids, req.user);
    const resultId = await transaction(async (conn) => {
      const [result] = await conn.execute(
        `INSERT INTO doctors (name, title, specialty, hospital, intro, consult_fee, status, is_recommended, avatar_url, expertise, experience_years)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, title, specialty, hospital || '', intro || '', consult_fee || 0, status !== undefined ? status : 1, isRecommendedVal, avatar_url || null, expertise ? JSON.stringify(expertise) : null, expYears]
      );
      for (const storeId of normalizedStoreIds) {
        await conn.execute(`INSERT INTO doctor_store_mapping (doctor_id, store_id) VALUES (?, ?)`, [result.insertId, storeId]);
      }
      return result.insertId;
    });
    await logAdminAction(req.user.id, 'create_doctor', 'doctor', resultId, { name, title, specialty }, req.ip || null);
    res.json({ code: 200, message: '添加医生成功', data: { id: resultId } });
  } catch (error) {
    await logAdminAction(req.user.id, 'create_doctor', 'doctor', null, { name, title, specialty }, req.ip || null, 'fail', error.message || '添加医生失败');
    res.status(400).json({ code: 400, message: error.message || '添加医生失败' });
  }
});

app.put('/api/admin/doctors/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { name, title, specialty, hospital, intro, consult_fee, status, is_recommended, expertise, experience_years, experienceYears, avatar_url, store_ids } = req.body;

  const expYears = experience_years !== undefined ? Number(experience_years) : (experienceYears !== undefined ? Number(experienceYears) : 0);
  const isRecommendedParam = is_recommended === undefined ? null : (is_recommended === 0 || is_recommended === false || is_recommended === '0' || is_recommended === 'false' ? 0 : 1);

  try {
    const normalizedStoreIds = await normalizeDoctorStoreIds(store_ids, req.user);
    await transaction(async (conn) => {
      const [[current]] = await conn.execute('SELECT status FROM doctors WHERE id=? FOR UPDATE', [id]);
      await conn.execute(
        `UPDATE doctors
         SET name = ?, title = ?, specialty = ?, hospital = ?, intro = ?, consult_fee = ?, status = ?, is_recommended = COALESCE(?, is_recommended), avatar_url = ?, expertise = ?, experience_years = ?
         WHERE id = ?`,
        [name, title, specialty, hospital || '', intro || '', consult_fee || 0, status !== undefined ? status : 1, isRecommendedParam, avatar_url || null, expertise ? JSON.stringify(expertise) : null, expYears, id]
      );
      await conn.execute(`DELETE FROM doctor_store_mapping WHERE doctor_id = ?`, [id]);
      for (const storeId of normalizedStoreIds) {
        await conn.execute(`INSERT INTO doctor_store_mapping (doctor_id, store_id) VALUES (?, ?)`, [id, storeId]);
      }
      if (current && Number(current.status) !== 0 && Number(status) === 0) await notifyAvailabilityImpact(conn, 'doctor', id);
    });
    await logAdminAction(req.user.id, 'update_doctor', 'doctor', id, { name, title, specialty, status }, req.ip || null);
    res.json({ code: 200, message: '编辑医生成功' });
  } catch (error) {
    await logAdminAction(req.user.id, 'update_doctor', 'doctor', id, { name, title, specialty, status }, req.ip || null, 'fail', error.message || '编辑医生失败');
    res.status(400).json({ code: 400, message: error.message || '编辑医生失败' });
  }
});

app.delete('/api/admin/doctors/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const doctor = await get(`SELECT * FROM doctors WHERE id = ?`, [id]);
    if (!doctor) {
      return res.status(404).json({ code: 404, message: '医生不存在' });
    }
    await transaction(async conn => {
      const [[current]] = await conn.execute('SELECT status FROM doctors WHERE id=? FOR UPDATE', [id]);
      if (Number(current?.status) === 0) return;
      await conn.execute('UPDATE doctors SET status=0 WHERE id=?', [id]);
      await notifyAvailabilityImpact(conn, 'doctor', id);
    });
    
    if (doctor) {
      await logAdminAction(req.user.id, 'disable_doctor', 'doctor', id, { name: doctor.name, title: doctor.title });
    }
    
    res.json({ code: 200, message: '医生已停用' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '停用医生失败' });
  }
});

// Schedules
for (const readPath of ['/api/admin/schedules', '/api/admin/appointments/options/schedules']) {
app.get(readPath, authenticateToken, async (req, res) => {
  const { date, doctor_id } = req.query; // Expecting YYYY-MM-DD, YYYY-MM or week dates
  try {
    let sql = `
      SELECT s.*, d.name as doctor_name, d.title as doctor_title, d.specialty as doctor_specialty, st.name as store_name
           , COALESCE(b.booked_count, 0) as booked_count
      FROM doctor_schedules s
      JOIN doctors d ON s.doctor_id = d.id
      JOIN stores st ON s.store_id = st.id
      LEFT JOIN (
        SELECT schedule_id, COUNT(*) as booked_count
        FROM appointments
        WHERE status NOT IN ('cancelled', 'no_show')
        GROUP BY schedule_id
      ) b ON b.schedule_id = s.id
      WHERE s.status = 'available'
    `;
    const params = [];
    if (date) {
      if (date.length === 7) {
        sql += ` AND s.date LIKE ?`;
        params.push(`${date}%`);
      } else {
        sql += ` AND s.date = ?`;
        params.push(date);
      }
    }
    if (doctor_id) {
      sql += ` AND s.doctor_id = ?`;
      params.push(doctor_id);
    }
    const scope = dashboardAppointmentScope(req.user, 's.store_id');
    sql += ` AND ${scope.sql}`;
    params.push(...scope.params);
    const list = await query(sql, params);
    const bookingInterval = await getBookingIntervalMinutes();
    const formattedList = list.map(item => {
      const total_slots = buildScheduleSlots(item, bookingInterval).length;
      return {
      ...item,
      total_slots,
      date: item.date instanceof Date ? 
        `${item.date.getFullYear()}-${String(item.date.getMonth() + 1).padStart(2, '0')}-${String(item.date.getDate()).padStart(2, '0')}` : 
        String(item.date).slice(0, 10),
      capacity: total_slots * Number(item.people_per_slot || 1),
      available_capacity: Math.max(0, total_slots * Number(item.people_per_slot || 1) - Number(item.booked_count || 0))
      };
    });
    const bookingHours = await get("SELECT key_value FROM system_settings WHERE key_name = 'booking_hours'");
    res.json({ code: 200, data: formattedList, bookingInterval, bookingHours: bookingHours?.key_value || '' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取排班列表失败' });
  }
});
}

for (const readPath of ['/api/admin/day-slots', '/api/admin/appointments/options/day-slots']) {
app.get(readPath, authenticateToken, async (req, res) => {
  const { doctor_id, store_id, date } = req.query;
  if (!doctor_id || !store_id || !date) {
    return res.status(400).json({ code: 400, message: 'doctor_id、store_id和date不能为空' });
  }

  try {
    const scope = dashboardScope(req.user);
    if ((scope.kind==='self' && Number(req.user.doctor_id)!==Number(doctor_id)) ||
        (scope.kind==='stores' && !scope.stores.includes(Number(store_id)))) {
      return res.status(403).json({code:403,message:'无权查看该排班时段'});
    }
    const bookingInterval = await getBookingIntervalMinutes();
    const rows = await query(
      `SELECT * FROM doctor_schedules
       WHERE doctor_id = ? AND store_id = ? AND date = ? AND status = 'available'
       ORDER BY start_time ASC`,
      [doctor_id, store_id, date]
    );

    const apptRes = await query(
      `SELECT appointment_time, COUNT(*) as count
       FROM appointments
       WHERE doctor_id = ? AND store_id = ? AND appointment_date = ? AND status IN ('pending_payment', 'pending', 'confirmed', 'checked_in', 'arrived')
       GROUP BY appointment_time`,
      [doctor_id, store_id, date]
    );
    const bookedMap = {};
    apptRes.forEach((item) => {
      bookedMap[item.appointment_time] = Number(item.count || 0);
    });

    const mergedSlots = mergeAdminDaySlots(
      rows.flatMap((row) => {
        const peoplePerSlot = Number(row.people_per_slot || 1);
        return buildScheduleSlots(row, bookingInterval).map((time) => {
          const bookedCount = Number(bookedMap[time] || 0);
          const remaining = Math.max(0, peoplePerSlot - bookedCount);
          return {
            time,
            schedule_id: row.id,
            period: row.period,
            status: remaining > 0 ? 'available' : 'full',
            booked: bookedCount,
            total: peoplePerSlot,
            label: remaining > 0 ? '可约' : '已满',
          };
        });
      })
    );

    res.json({ code: 200, data: mergedSlots });
  } catch (error) {
    console.error('获取后台当日时段失败:', error);
    res.status(500).json({ code: 500, message: '获取当日可预约时段失败' });
  }
});
}

async function lockScheduleDoctor(conn, doctorId) {
  // All three scheduling entrypoints serialize before reading mutable schedules.
  const [[doctor]] = await conn.execute('SELECT id FROM doctors WHERE id = ? FOR UPDATE', [doctorId]);
  if (!doctor) throw businessError('医生不存在', 400);
}

function assertScheduleStoreAccess(user, schedule) {
  if (!canAccessStore(user, schedule.store_id)) throw businessError('您无权修改原排班所属门店的数据', 403);
}

function validateScheduleInterval(value) {
  if (value == null) return;
  if (!Number.isInteger(value) || value < 1 || value > 240) {
    throw businessError('时段间隔需为1-240之间的整数分钟', 400);
  }
}

app.post('/api/admin/schedules', authenticateToken, async (req, res) => {
  const { doctor_id, store_id, date, period, start_time, end_time, total_slots, slot_interval_minutes, people_per_slot, is_rest } = req.body;
  if (!doctor_id || !date || !period) {
    return res.status(400).json({ code: 400, message: '排班参数不足' });
  }

  if (!is_rest && !store_id) {
    return res.status(400).json({ code: 400, message: '非休息排班必须选择门店' });
  }

  if (!is_rest && req.user.role !== 'super_admin' && !canAccessStore(req.user, store_id)) {
    return res.status(403).json({ code: 403, message: '您无权为其他门店排班' });
  }
  if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(doctor_id))) {
    return res.status(403).json({ code: 403, message: '医生账号只能维护自己的排班' });
  }
  if (!is_rest && !await assertDoctorStoreMapping(doctor_id, store_id)) {
    return res.status(400).json({ code: 400, message: '该医生未绑定所选门店，不能排班' });
  }

  try {
    const bookingInterval = await getBookingIntervalMinutes();
    validateScheduleInterval(slot_interval_minutes);
    await transaction(async conn => {
      await lockScheduleDoctor(conn, doctor_id);
      const [existingRows] = await conn.execute(
        `SELECT * FROM doctor_schedules WHERE doctor_id = ? AND date = ? AND period = ? AND status = 'available' ORDER BY id DESC FOR UPDATE`,
        [doctor_id, date, period]
      );
      for (const row of existingRows) assertScheduleStoreAccess(req.user, row);
      const existing = existingRows[0];

      if (is_rest) {
        if (existing) {
          await notifyScheduleImpact(conn, existing.id);
          await conn.execute(`UPDATE doctor_schedules SET status = 'archived' WHERE id = ?`, [existing.id]);
        }
        return;
      }

      const targetStartTime = start_time || (period === 'morning' ? '09:00:00' : '14:00:00');
      const targetEndTime = end_time || (period === 'morning' ? '12:00:00' : '18:00:00');

      const interval = slot_interval_minutes ?? existing?.slot_interval_minutes ?? null;
      const count = interval == null ? total_slots || 6 : buildScheduleSlots({
        start_time: targetStartTime, end_time: targetEndTime, slot_interval_minutes: interval
      }, bookingInterval).length;

      if (existing) {
        const [[booked]] = await conn.execute(
          `SELECT COUNT(*) as count FROM appointments WHERE schedule_id = ? AND status NOT IN ('cancelled', 'no_show')`,
          [existing.id]
        );
        const bookedCount = booked ? booked.count : 0;
        if (bookedCount > 0) {
          await notifyScheduleImpact(conn, existing.id, { store_id, start_time: targetStartTime, end_time: targetEndTime });
          await conn.execute(`UPDATE doctor_schedules SET status = 'archived' WHERE id = ?`, [existing.id]);
          await conn.execute(
            `INSERT INTO doctor_schedules (doctor_id, store_id, date, period, start_time, end_time, total_slots, slot_interval_minutes, people_per_slot, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')`,
            [doctor_id, store_id, date, period, targetStartTime, targetEndTime, count, interval, people_per_slot || 1]
          );
        } else {
          await conn.execute(
            `UPDATE doctor_schedules SET store_id = ?, start_time = ?, end_time = ?, total_slots = ?, slot_interval_minutes = ?, people_per_slot = ?, status = 'available' WHERE id = ?`,
            [store_id, targetStartTime, targetEndTime, count, interval, people_per_slot || 1, existing.id]
          );
        }
      } else {
        await conn.execute(
          `INSERT INTO doctor_schedules (doctor_id, store_id, date, period, start_time, end_time, total_slots, slot_interval_minutes, people_per_slot, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')`,
          [doctor_id, store_id, date, period, targetStartTime, targetEndTime, count, interval, people_per_slot || 1]
        );
      }
    });
    await logAdminAction(req.user.id, 'create_schedule', 'doctor', doctor_id, { date, period, is_rest: !!is_rest, store_id }, req.ip || null);
    res.json({ code: 200, message: is_rest ? '设置休息成功' : '设置排班成功' });
  } catch (error) {
    await logAdminAction(req.user.id, 'create_schedule', 'doctor', doctor_id, { date, period, is_rest: !!is_rest }, req.ip || null, 'fail', error.message || '设置排班失败');
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '设置排班失败' });
  }
});

app.post('/api/admin/schedules/batch', authenticateToken, async (req, res) => {
  const { doctor_id, list, restrict_store_id } = req.body;
  if (!doctor_id || !Array.isArray(list) || list.length === 0) {
    return res.status(400).json({ code: 400, message: '排班参数不足' });
  }
  if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(doctor_id))) {
    return res.status(403).json({ code: 403, message: '医生账号只能维护自己的排班' });
  }

  try {
    if (restrict_store_id != null && (!Number.isSafeInteger(Number(restrict_store_id)) ||
      Number(restrict_store_id) < 1 || list.some(item => !item?.is_rest && Number(item?.store_id) !== Number(restrict_store_id)))) {
      throw businessError('门店排班范围无效', 400);
    }
    const bookingInterval = await getBookingIntervalMinutes();
    list.forEach(item => validateScheduleInterval(item?.slot_interval_minutes));
    const keys = list.map(item => `${item?.date}_${item?.period}`);
    if (list.some(item => !/^\d{4}-\d{2}-\d{2}$/.test(item?.date) || !item.period) || new Set(keys).size !== keys.length) {
      throw businessError('排班日期与时段无效或重复', 400);
    }
    const dates = [...new Set(list.map(item => item.date))];
    const datePlaceholders = dates.map(() => '?').join(',');
    
    await transaction(async (conn) => {
      await lockScheduleDoctor(conn, doctor_id);
      // Check the actual existing stores, including rest and move operations.
      const [existingRows] = await conn.execute(
        `SELECT * FROM doctor_schedules WHERE doctor_id = ? AND date IN (${datePlaceholders}) AND status = 'available' ORDER BY id FOR UPDATE`,
        [doctor_id, ...dates]
      );
      
      const existingMap = {};
      existingRows.forEach(row => {
        const dateStr = row.date instanceof Date ? 
          `${row.date.getFullYear()}-${String(row.date.getMonth() + 1).padStart(2, '0')}-${String(row.date.getDate()).padStart(2, '0')}` : 
          String(row.date).slice(0, 10);
        const key = `${dateStr}_${row.period}`;
        if (keys.includes(key)) {
          assertScheduleStoreAccess(req.user, row);
          if (restrict_store_id != null && Number(row.store_id) !== Number(restrict_store_id)) {
            throw businessError('该医生在所选日期和时段已有其他门店排班', 409);
          }
        }
        existingMap[key] = row;
      });

      // Count existing bookings for all requested dates, including mixed-month batches.
      const [bookedRows] = await conn.execute(
        `SELECT schedule_id, COUNT(*) as count 
         FROM appointments 
         WHERE doctor_id = ? AND appointment_date IN (${datePlaceholders}) AND status NOT IN ('cancelled', 'no_show')
         GROUP BY schedule_id`,
        [doctor_id, ...dates]
      );
      
      const bookedMap = {};
      bookedRows.forEach(row => {
        bookedMap[row.schedule_id] = row.count;
      });

      const inserts = [];
      const updates = [];
      const archiveIds = [];

      // 3. Process differences in memory
      for (const item of list) {
        const { store_id, date, period, start_time, end_time, total_slots, people_per_slot, is_rest } = item;
        if (!date || !period) {
          throw new Error('排班日期与时段不能为空');
        }

        const key = `${date}_${period}`;
        const existing = existingMap[key];

        if (is_rest) {
          if (existing) {
            await notifyScheduleImpact(conn, existing.id);
            archiveIds.push(existing.id);
          }
        } else {
          if (!store_id) {
            throw new Error('非休息排班必须选择门店');
          }
          const [[canScheduleStore]] = await conn.execute(
            `SELECT id FROM doctor_store_mapping WHERE doctor_id = ? AND store_id = ? LIMIT 1`,
            [doctor_id, store_id]
          );
          if (!canScheduleStore) {
            throw new Error(`${date} ${period === 'morning' ? '上午' : '下午'}：该医生未绑定所选门店，不能排班`);
          }

          if (req.user.role !== 'super_admin' && !canAccessStore(req.user, store_id)) {
            throw businessError('您无权为其他门店排班', 403);
          }

          const targetStartTime = start_time || (period === 'morning' ? '09:00:00' : '14:00:00');
          const targetEndTime = end_time || (period === 'morning' ? '12:00:00' : '18:00:00');
          const interval = item.slot_interval_minutes ?? existing?.slot_interval_minutes ?? null;
          const targetTotalSlots = interval == null ? total_slots || 6 : buildScheduleSlots({
            start_time: targetStartTime, end_time: targetEndTime, slot_interval_minutes: interval
          }, bookingInterval).length;
          const targetPeoplePerSlot = people_per_slot || 1;

          if (existing) {
            // Check if values have actually changed
            const existingStartTime = String(existing.start_time).slice(0, 8);
            const existingEndTime = String(existing.end_time).slice(0, 8);
            const hasChanged = 
              Number(existing.store_id) !== Number(store_id) ||
              existingStartTime !== targetStartTime ||
              existingEndTime !== targetEndTime ||
              (existing.slot_interval_minutes ?? null) !== interval ||
              Number(existing.total_slots) !== Number(targetTotalSlots) ||
              Number(existing.people_per_slot) !== Number(targetPeoplePerSlot);

            if (hasChanged) {
              const bookedCount = bookedMap[existing.id] || 0;
              if (bookedCount > 0) {
                await notifyScheduleImpact(conn, existing.id, { store_id, start_time: targetStartTime, end_time: targetEndTime });
                archiveIds.push(existing.id);
                inserts.push([
                  doctor_id,
                  store_id,
                  date,
                  period,
                  targetStartTime,
                  targetEndTime,
                  targetTotalSlots,
                  interval,
                  targetPeoplePerSlot,
                  'available'
                ]);
              } else {
                updates.push({
                  id: existing.id,
                  store_id,
                  start_time: targetStartTime,
                  end_time: targetEndTime,
                  total_slots: targetTotalSlots,
                  slot_interval_minutes: interval,
                  people_per_slot: targetPeoplePerSlot
                });
              }
            }
          } else {
            inserts.push([
              doctor_id,
              store_id,
              date,
              period,
              targetStartTime,
              targetEndTime,
              targetTotalSlots,
              interval,
              targetPeoplePerSlot,
              'available'
            ]);
          }
        }
      }

      if (archiveIds.length > 0) {
        const uniqueArchiveIds = Array.from(new Set(archiveIds));
        const placeholders = uniqueArchiveIds.map(() => '?').join(',');
        await conn.execute(
          `UPDATE doctor_schedules SET status = 'archived' WHERE id IN (${placeholders})`,
          uniqueArchiveIds
        );
      }

      if (inserts.length > 0) {
        const placeholders = inserts.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(',');
        const flatValues = inserts.reduce((acc, val) => acc.concat(val), []);
        await conn.execute(
          `INSERT INTO doctor_schedules (doctor_id, store_id, date, period, start_time, end_time, total_slots, slot_interval_minutes, people_per_slot, status)
           VALUES ${placeholders}`,
          flatValues
        );
      }

      for (const val of updates) {
        await conn.execute(
          `UPDATE doctor_schedules SET store_id = ?, start_time = ?, end_time = ?, total_slots = ?, slot_interval_minutes = ?, people_per_slot = ?, status = 'available' WHERE id = ?`,
          [val.store_id, val.start_time, val.end_time, val.total_slots, val.slot_interval_minutes, val.people_per_slot, val.id]
        );
      }
    });

    await logAdminAction(req.user.id, 'batch_create_schedule', 'doctor', doctor_id, { count: list.length, dates: list.map(x => x.date) }, req.ip || null);
    res.json({ code: 200, message: '批量保存排班成功' });
  } catch (error) {
    console.error('Batch schedule save error:', error);
    await logAdminAction(req.user.id, 'batch_create_schedule', 'doctor', doctor_id, { count: list ? list.length : 0 }, req.ip || null, 'fail', error.message || '批量保存排班失败');
    const code = error.statusCode || 400;
    res.status(code).json({ code, message: error.message || '批量保存排班失败' });
  }
});

app.post('/api/admin/schedules/copy-last-month', authenticateToken, async (req, res) => {
  const { doctor_id, year, month } = req.body;
  if (!doctor_id || !year || !month) {
    return res.status(400).json({ code: 400, message: '医生和目标月份为必填项' });
  }
  if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(doctor_id))) {
    return res.status(403).json({ code: 403, message: '医生账号只能复制自己的排班' });
  }

  const targetMonth = String(month).padStart(2, '0');
  const targetPrefix = `${year}-${targetMonth}`;
  const previousDate = new Date(Number(year), Number(month) - 2, 1);
  const previousYear = previousDate.getFullYear();
  const previousMonth = String(previousDate.getMonth() + 1).padStart(2, '0');
  const previousPrefix = `${previousYear}-${previousMonth}`;

  try {
    const copied = await transaction(async (conn) => {
      await lockScheduleDoctor(conn, doctor_id);
      const [sourceRows] = await conn.execute(
        `SELECT * FROM doctor_schedules WHERE doctor_id = ? AND date LIKE ? AND status = 'available' ORDER BY date ASC`,
        [doctor_id, `${previousPrefix}%`]
      );
      if (sourceRows.length === 0) {
        throw new Error('上月没有可复制的排班');
      }

      const [existingRows] = await conn.execute(
        `SELECT * FROM doctor_schedules
         WHERE doctor_id = ? AND date LIKE ? AND status = 'available' ORDER BY id FOR UPDATE`,
        [doctor_id, `${targetPrefix}%`]
      );
      const existingMap = {};
      existingRows.forEach(row => {
        const dateStr = row.date instanceof Date
          ? `${row.date.getFullYear()}-${String(row.date.getMonth() + 1).padStart(2, '0')}-${String(row.date.getDate()).padStart(2, '0')}`
          : String(row.date).slice(0, 10);
        existingMap[`${dateStr}_${row.period}`] = row;
      });

      let count = 0;
      for (const row of sourceRows) {
        const sourceDate = row.date instanceof Date
          ? `${row.date.getFullYear()}-${String(row.date.getMonth() + 1).padStart(2, '0')}-${String(row.date.getDate()).padStart(2, '0')}`
          : String(row.date).slice(0, 10);
        const day = sourceDate.slice(8, 10);
        const targetDate = `${targetPrefix}-${day}`;
        if (targetDate.slice(0, 7) !== targetPrefix) continue;

        if (req.user.role !== 'super_admin' && !canAccessStore(req.user, row.store_id)) {
          continue;
        }

        const existing = existingMap[`${targetDate}_${row.period}`];
        if (existing) {
          for (const target of existingRows.filter(target => String(target.date instanceof Date ? formatShanghaiDate(target.date) : target.date).slice(0, 10) === targetDate && target.period === row.period)) {
            assertScheduleStoreAccess(req.user, target);
          }
          const [[booked]] = await conn.execute("SELECT COUNT(*) as count FROM appointments WHERE schedule_id = ? AND status NOT IN ('cancelled', 'no_show')", [existing.id]);
          if (Number(booked.count || 0) > 0) {
            await notifyScheduleImpact(conn, existing.id, { store_id: row.store_id, start_time: row.start_time, end_time: row.end_time });
            await conn.execute(`UPDATE doctor_schedules SET status = 'archived' WHERE id = ?`, [existing.id]);
            await conn.execute(
              `INSERT INTO doctor_schedules (doctor_id, store_id, date, period, start_time, end_time, total_slots, slot_interval_minutes, people_per_slot, status)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')`,
              [doctor_id, row.store_id, targetDate, row.period, row.start_time, row.end_time, row.total_slots, row.slot_interval_minutes ?? null, row.people_per_slot]
            );
          } else {
            await conn.execute(
              `UPDATE doctor_schedules
               SET store_id = ?, start_time = ?, end_time = ?, total_slots = ?, slot_interval_minutes = ?, people_per_slot = ?, status = 'available'
               WHERE id = ?`,
              [row.store_id, row.start_time, row.end_time, row.total_slots, row.slot_interval_minutes ?? null, row.people_per_slot, existing.id]
            );
          }
        } else {
          await conn.execute(
            `INSERT INTO doctor_schedules (doctor_id, store_id, date, period, start_time, end_time, total_slots, slot_interval_minutes, people_per_slot, status)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'available')`,
            [doctor_id, row.store_id, targetDate, row.period, row.start_time, row.end_time, row.total_slots, row.slot_interval_minutes ?? null, row.people_per_slot]
          );
        }
        count += 1;
      }
      return count;
    });
    await logAdminAction(req.user.id, 'copy_last_month_schedule', 'doctor', doctor_id, { targetPrefix, copied });
    res.json({ code: 200, message: `已复制 ${copied} 条上月排班`, data: { copied } });
  } catch (error) {
    const code = error.statusCode || 400;
    res.status(code).json({ code, message: error.message || '复制上月排班失败' });
  }
});

// ----------------------------------------
// 6. STORES
// ----------------------------------------
app.get('/api/admin/stores', authenticateToken, async (req, res) => {
  try {
    let sql = `SELECT * FROM stores`;
    const params = [];
    const visible = storeReadScope(req.user, 'stores.id');
    sql += ` WHERE ${visible.sql}`;
    params.push(...visible.params);
    sql += ` ORDER BY id ASC`;
    const list = await query(sql, params);
    
    const storeIds = list.map(s => s.id);
    let allFeatures = [];
    let allHours = [];
    let allDocCounts = [];
    let allDeviceCounts = [];
    let allBookingCounts = [];
    let allRevenueStats = [];
    let allManagers = [];

    if (storeIds.length > 0) {
      const visits=appointmentReadScope(req.user,'appointments'), revenue=appointmentReadScope(req.user,'a'), doctors=doctorReadScope(req.user,'d'), medical=medicalReadScope(req.user,'m');
      const placeholders = storeIds.map(() => '?').join(',');
      const currentMonth = formatShanghaiDate().slice(0, 7);

      allFeatures = await query(`SELECT store_id, feature FROM store_features WHERE store_id IN (${placeholders})`, storeIds);
      allHours = await query(`SELECT store_id, open_time, close_time FROM store_hours WHERE store_id IN (${placeholders})`, storeIds);
      allDocCounts = await query(`SELECT store_id, COUNT(DISTINCT doctor_id) as count FROM doctor_store_mapping JOIN doctors d ON d.id=doctor_id WHERE store_id IN (${placeholders}) AND ${doctors.sql} GROUP BY store_id`, [...storeIds,...doctors.params]);

      allDeviceCounts = await query(`
        SELECT m.store_id, COUNT(DISTINCT t.id) as count 
        FROM treatment_records t
        JOIN medical_records m ON t.medical_record_id = m.id
        WHERE m.store_id IN (${placeholders}) AND ${medical.sql}
        GROUP BY m.store_id
      `, [...storeIds,...medical.params]);
      allBookingCounts = await query(
          `SELECT store_id, COUNT(*) as count
           FROM appointments
           WHERE store_id IN (${placeholders}) AND ${visits.sql}
             AND appointment_date LIKE ?
             AND status NOT IN ('cancelled', 'no_show')
           GROUP BY store_id`,
          [...storeIds, ...visits.params, `${currentMonth}%`]
        );
      allRevenueStats = await query(`
	        SELECT a.store_id, SUM(a.consult_fee + a.deposit_amount) as total
	        FROM appointments a
	        WHERE a.store_id IN (${placeholders}) AND ${revenue.sql}
            AND a.appointment_date LIKE ?
            AND a.status IN ('completed', 'arrived', 'settled')
	        GROUP BY a.store_id
	      `, [...storeIds, ...revenue.params, `${currentMonth}%`]);
      
      allManagers = await query(`
        SELECT aus.store_id, au.name
        FROM admin_user_stores aus
        JOIN admin_users au ON au.id = aus.admin_user_id
        WHERE aus.store_id IN (${placeholders})
          AND au.role_id = (SELECT id FROM roles WHERE code = 'store_mgr')
      `, storeIds);
    }

    const featuresMap = {};
    allFeatures.forEach(f => {
      if (!featuresMap[f.store_id]) featuresMap[f.store_id] = [];
      featuresMap[f.store_id].push(f.feature);
    });

    const hoursMap = {};
    allHours.forEach(h => {
      if (!hoursMap[h.store_id]) hoursMap[h.store_id] = [];
      hoursMap[h.store_id].push(h);
    });

    const docCountsMap = {};
    allDocCounts.forEach(d => {
      docCountsMap[d.store_id] = d.count;
    });

    const deviceCountsMap = {};
    allDeviceCounts.forEach(d => {
      deviceCountsMap[d.store_id] = d.count;
    });

    const bookingCountsMap = {};
    allBookingCounts.forEach(b => {
      bookingCountsMap[b.store_id] = b.count;
    });

    const revenueMap = {};
    allRevenueStats.forEach(r => {
      revenueMap[r.store_id] = r.total;
    });

    const managersMap = {};
    allManagers.forEach(m => {
      managersMap[m.store_id] = m.name;
    });

    for (const store of list) {
      store.features = featuresMap[store.id] || [];

      const hours = hoursMap[store.id] || [];
      if (hours.length > 0) {
        store.hours = hours.map(h => ({
          openTime: h.open_time.slice(0, 5),
          closeTime: h.close_time.slice(0, 5)
        }));
      } else {
        const formatT = (t) => t ? t.slice(0, 5) : '09:00';
        store.hours = [{
          openTime: formatT(store.open_time),
          closeTime: formatT(store.close_time)
        }];
      }
      store.isOpen = checkStoreIsOpen(store.status, store.hours, store.open_time, store.close_time);

      store.doctors = docCountsMap[store.id] || 0;

	      store.devices = deviceCountsMap[store.id] || 0;

      store.monthBookings = bookingCountsMap[store.id] || 0;

	      const revenueAmount = Number(revenueMap[store.id] || 0);
	      store.monthRevenue = `¥${(revenueAmount / 100).toFixed(2)}`;
        store.monthRevenueAmount = revenueAmount;

	      store.manager = managersMap[store.id] || '';
	    }
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取门店列表失败' });
  }
	});

const outOfChina = (lat, lng) => lng < 72.004 || lng > 137.8347 || lat < 0.8293 || lat > 55.8271;
const transformLat = (x, y) => {
  let ret = -100.0 + 2.0 * x + 3.0 * y + 0.2 * y * y + 0.1 * x * y + 0.2 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(y * Math.PI) + 40.0 * Math.sin((y / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((160.0 * Math.sin((y / 12.0) * Math.PI) + 320 * Math.sin((y * Math.PI) / 30.0)) * 2.0) / 3.0;
  return ret;
};
const transformLng = (x, y) => {
  let ret = 300.0 + x + 2.0 * y + 0.1 * x * x + 0.1 * x * y + 0.1 * Math.sqrt(Math.abs(x));
  ret += ((20.0 * Math.sin(6.0 * x * Math.PI) + 20.0 * Math.sin(2.0 * x * Math.PI)) * 2.0) / 3.0;
  ret += ((20.0 * Math.sin(x * Math.PI) + 40.0 * Math.sin((x / 3.0) * Math.PI)) * 2.0) / 3.0;
  ret += ((150.0 * Math.sin((x / 12.0) * Math.PI) + 300.0 * Math.sin((x / 30.0) * Math.PI)) * 2.0) / 3.0;
  return ret;
};
function wgs84ToGcj02(lat, lng) {
  if (outOfChina(lat, lng)) return { latitude: Number(lat.toFixed(6)), longitude: Number(lng.toFixed(6)) };
  const a = 6378245.0;
  const ee = 0.00669342162296594323;
  let dLat = transformLat(lng - 105.0, lat - 35.0);
  let dLng = transformLng(lng - 105.0, lat - 35.0);
  const radLat = (lat / 180.0) * Math.PI;
  let magic = Math.sin(radLat);
  magic = 1 - ee * magic * magic;
  const sqrtMagic = Math.sqrt(magic);
  dLat = (dLat * 180.0) / (((a * (1 - ee)) / (magic * sqrtMagic)) * Math.PI);
  dLng = (dLng * 180.0) / ((a / sqrtMagic) * Math.cos(radLat) * Math.PI);
  return {
    latitude: Number((lat + dLat).toFixed(6)),
    longitude: Number((lng + dLng).toFixed(6))
  };
}

app.get('/api/admin/stores/geocode', authenticateToken, async (req, res) => {
  const keyword = String(req.query.keyword || '').trim();
  const city = String(req.query.city || '').trim();
  if (!keyword) return res.json({ code: 200, data: [] });

  const baseQ = city && !keyword.includes(city.replace(/市$/, '')) ? `${city}${keyword}` : keyword;
  const candidates = [baseQ];
  const noRoom = baseQ.replace(/(\d+|[A-Za-z0-9]+)(号|栋|座|楼|层|室|单元).*$/, '').trim();
  if (noRoom && noRoom !== baseQ) candidates.push(noRoom);
  const roadMatch = baseQ.match(/^.*?(路|街|大道|巷)/);
  if (roadMatch && roadMatch[0] && !candidates.includes(roadMatch[0])) {
    candidates.push(roadMatch[0]);
  }
  if (city && !candidates.includes(city)) candidates.push(city);

  const tencentKey = String(process.env.TENCENT_MAP_KEY || '').trim();
  if (tencentKey) {
    try {
      const params = new URLSearchParams({
        keyword,
        key: tencentKey,
        page_size: '10',
        ...(city ? { region: city } : {})
      });
      const resp = await fetch(`https://apis.map.qq.com/ws/place/v1/suggestion?${params.toString()}`, {
        signal: AbortSignal.timeout(5000)
      });
      const json = await resp.json();
      if (json?.status === 0 && Array.isArray(json.data) && json.data.length > 0) {
        return res.json({
          code: 200,
          data: json.data.map(item => ({
            title: item.title || item.address || keyword,
            address: item.address || item.title || '',
            city: item.city || '',
            district: item.district || '',
            latitude: Number(item.location?.lat || 0).toFixed(6),
            longitude: Number(item.location?.lng || 0).toFixed(6)
          })).filter(item => Number(item.latitude) && Number(item.longitude))
        });
      }
    } catch (err) {
      console.warn('Tencent geocode failed:', err?.message || err);
    }
  }

  const amapKey = String(process.env.AMAP_KEY || '').trim();
  if (amapKey) {
    try {
      const params = new URLSearchParams({
        keywords: keyword,
        key: amapKey,
        offset: '10',
        ...(city ? { city } : {})
      });
      const resp = await fetch(`https://restapi.amap.com/v3/place/text?${params.toString()}`, {
        signal: AbortSignal.timeout(5000)
      });
      const json = await resp.json();
      if (json?.status === '1' && Array.isArray(json.pois) && json.pois.length > 0) {
        return res.json({
          code: 200,
          data: json.pois.map(item => {
            const [lngStr, latStr] = String(item.location || '').split(',');
            return {
              title: item.name || keyword,
              address: `${item.pname || ''}${item.cityname || ''}${item.adname || ''}${item.address || ''}`,
              city: item.cityname || '',
              district: item.adname || '',
              latitude: Number(latStr || 0).toFixed(6),
              longitude: Number(lngStr || 0).toFixed(6)
            };
          }).filter(item => Number(item.latitude) && Number(item.longitude))
        });
      }
    } catch (err) {
      console.warn('Amap geocode failed:', err?.message || err);
    }
  }

  // Provider 3: ArcGIS World Geocoding (accessible in mainland China without API key)
  try {
    for (const candidate of candidates) {
      const url = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?SingleLine=${encodeURIComponent(candidate)}&countryCode=CHN&maxLocations=10&outFields=City,Subregion,Region&f=json`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(6000) });
      const json = await resp.json();
      const hits = Array.isArray(json?.candidates) ? json.candidates : [];
      if (hits.length > 0) {
        const list = hits.map(item => {
          const gcj = wgs84ToGcj02(Number(item.location?.y || 0), Number(item.location?.x || 0));
          const attrs = item.attributes || {};
          return {
            title: String(item.address || keyword).split(',').pop()?.trim() || keyword,
            address: String(item.address || ''),
            city: String(attrs.City || attrs.Region || ''),
            district: String(attrs.Subregion || ''),
            latitude: String(gcj.latitude),
            longitude: String(gcj.longitude)
          };
        }).filter(item => Number(item.latitude) && Number(item.longitude));
        if (list.length > 0) return res.json({ code: 200, data: list });
      }
    }
  } catch (err) {
    console.warn('ArcGIS geocode failed:', err?.message || err);
  }

  // Provider 4: OpenStreetMap Nominatim fallback
  try {
    for (const candidate of candidates) {
      const url = `https://nominatim.openstreetmap.org/search?format=json&addressdetails=1&limit=10&countrycodes=cn&accept-language=zh-CN&q=${encodeURIComponent(candidate)}`;
      const resp = await fetch(url, {
        headers: { 'User-Agent': 'HanjingClinicAdmin/1.0' },
        signal: AbortSignal.timeout(5000)
      });
      const rows = await resp.json();
      if (Array.isArray(rows) && rows.length > 0) {
        const list = rows.map(item => {
          const gcj = wgs84ToGcj02(parseFloat(item.lat), parseFloat(item.lon));
          const addr = item.address || {};
          return {
            title: item.name || String(item.display_name || '').split(',')[0].trim() || keyword,
            address: String(item.display_name || '').split(',').map(s => s.trim()).reverse().join(''),
            city: addr.city || addr.state || '',
            district: addr.county || addr.district || addr.suburb || '',
            latitude: String(gcj.latitude),
            longitude: String(gcj.longitude)
          };
        }).filter(item => item.latitude && item.longitude);
        if (list.length > 0) return res.json({ code: 200, data: list });
      }
    }
  } catch (err) {
    console.warn('Nominatim geocode failed:', err?.message || err);
  }

  res.json({ code: 200, data: [] });
});

app.get('/api/admin/stores/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;

  try {
    const scope = storeReadScope(req.user, 'stores.id');
    const store = await get(`SELECT * FROM stores WHERE id = ? AND ${scope.sql}`, [id,...scope.params]);
    if (!store) {
      return res.status(404).json({ code: 404, message: '门店不存在' });
    }
    const features = await query(`SELECT feature FROM store_features WHERE store_id = ? ORDER BY id ASC`, [id]);
    const hours = await query(`SELECT open_time, close_time FROM store_hours WHERE store_id = ? ORDER BY id ASC`, [id]);
    const manager = await get(
      `SELECT au.id, au.name, au.username FROM admin_users au JOIN admin_user_stores aus ON aus.admin_user_id=au.id
       WHERE aus.store_id = ? AND role_id = (SELECT id FROM roles WHERE code = 'store_mgr')
       ORDER BY au.id ASC LIMIT 1`,
      [id]
    );
    store.features = features.map(item => item.feature);
    store.hours = hours.length
      ? hours.map(h => ({ openTime: h.open_time.slice(0, 5), closeTime: h.close_time.slice(0, 5) }))
      : [{ openTime: String(store.open_time || '09:00').slice(0, 5), closeTime: String(store.close_time || '18:00').slice(0, 5) }];
    store.manager = manager ? manager.name : '';
    store.manager_user_id = manager ? manager.id : null;
    res.json({ code: 200, data: store });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取门店详情失败' });
  }
});

app.post('/api/admin/stores', authenticateToken, async (req, res) => {
  const { name, code, address, city, district, phone, latitude, longitude, cover_url, image_urls, open_time, close_time, status, features, hours } = req.body;
  if (!name || !code || !address) {
    return res.status(400).json({ code: 400, message: '门店名称、编号、地址为必填项' });
  }

  try {
    let mainOpen = open_time || '09:00:00';
    let mainClose = close_time || '18:00:00';
    if (hours && hours.length > 0) {
      mainOpen = hours[0].openTime + ':00';
      mainClose = hours[0].closeTime + ':00';
    }

	    const result = await run(
	      `INSERT INTO stores (name, code, address, city, district, latitude, longitude, phone, cover_url, image_urls, open_time, close_time, status)
	       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
	      [name, code, address, city || '', district || '', latitude || null, longitude || null, phone || '', cover_url || null, image_urls ? JSON.stringify(image_urls) : null, mainOpen, mainClose, status || 'open']
	    );

    if (features && Array.isArray(features)) {
      for (const feature of features) {
        await run(`INSERT INTO store_features (store_id, feature) VALUES (?, ?)`, [result.id, feature]);
      }
    }

    if (hours && Array.isArray(hours)) {
      for (const h of hours) {
        if (h.openTime && h.closeTime) {
          await run(`INSERT INTO store_hours (store_id, open_time, close_time) VALUES (?, ?, ?)`, [result.id, h.openTime, h.closeTime]);
        }
      }
    } else {
      await run(`INSERT INTO store_hours (store_id, open_time, close_time) VALUES (?, ?, ?)`, [result.id, '09:00', '18:00']);
    }

    await logAdminAction(req.user.id, 'create_store', 'store', result.id, { name, code, address, status: status || 'open' }, req.ip || null);
    res.json({ code: 200, message: '添加门店成功', data: { id: result.id } });
  } catch (error) {
    await logAdminAction(req.user.id, 'create_store', 'store', null, { name, code, address }, req.ip || null, 'fail', error.message || '添加门店失败');
    res.status(500).json({ code: 500, message: '添加门店失败' });
  }
});

app.put('/api/admin/stores/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  if (req.user.role !== 'super_admin' && !canAccessStore(req.user, id)) {
    return res.status(403).json({ code: 403, message: '您无权修改其他门店的信息' });
  }
  const { name, code, address, city, district, latitude, longitude, phone, cover_url, image_urls, status, features, hours } = req.body;
  if (!name || !address) {
    return res.status(400).json({ code: 400, message: '门店名称、地址为必填项' });
  }

  try {
    let mainOpen = '09:00:00';
    let mainClose = '18:00:00';
    if (hours && hours.length > 0) {
      mainOpen = hours[0].openTime + ':00';
      mainClose = hours[0].closeTime + ':00';
    }

	    await transaction(async conn => {
      const [[current]] = await conn.execute('SELECT status FROM stores WHERE id=? FOR UPDATE', [id]);
      await conn.execute(
	      `UPDATE stores SET name = ?, code = COALESCE(?, code), address = ?, city = ?, district = ?, latitude = ?, longitude = ?, phone = ?, cover_url = ?, image_urls = ?, status = ?, open_time = ?, close_time = ? WHERE id = ?`,
	      [name, code || null, address, city || '', district || '', latitude || null, longitude || null, phone || null, cover_url || null, image_urls ? JSON.stringify(image_urls) : null, status || current?.status || 'open', mainOpen, mainClose, id]
	    );

    if (features && Array.isArray(features)) {
      await conn.execute(`DELETE FROM store_features WHERE store_id = ?`, [id]);
      for (const feature of features) {
        await conn.execute(`INSERT INTO store_features (store_id, feature) VALUES (?, ?)`, [id, feature]);
      }
    }

    if (hours && Array.isArray(hours)) {
      await conn.execute(`DELETE FROM store_hours WHERE store_id = ?`, [id]);
      for (const h of hours) {
        if (h.openTime && h.closeTime) {
          await conn.execute(`INSERT INTO store_hours (store_id, open_time, close_time) VALUES (?, ?, ?)`, [id, h.openTime, h.closeTime]);
        }
      }
    }

      if (current && current.status !== 'closed' && status === 'closed') await notifyAvailabilityImpact(conn, 'store', id);
    });

    await logAdminAction(req.user.id, 'update_store', 'store', id, { name, address, phone, status });

    res.json({ code: 200, message: '编辑门店成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '编辑门店失败' });
  }
	});

app.delete('/api/admin/stores/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const store = await get(`SELECT id, name FROM stores WHERE id = ?`, [id]);
    if (!store) {
      return res.status(404).json({ code: 404, message: '门店不存在' });
    }
    await transaction(async conn => {
      const [[current]] = await conn.execute('SELECT status FROM stores WHERE id=? FOR UPDATE', [id]);
      if (current?.status === 'closed') return;
      await conn.execute("UPDATE stores SET status='closed' WHERE id=?", [id]);
      await notifyAvailabilityImpact(conn, 'store', id);
    });
    await logAdminAction(req.user.id, 'disable_store', 'store', id, { name: store.name });
    res.json({ code: 200, message: '门店已停用' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '停用门店失败' });
  }
});

// ----------------------------------------
// 7. DEVICE FULFILLMENT WORKFLOW
// ----------------------------------------
async function getActiveAdminAccount(id) {
  return get(`SELECT id, name FROM admin_users WHERE id = ? AND status = 'online'`, [id]);
}

async function getFulfillmentCaseForAccess(caseId, user) {
  const scope = fulfillmentAccessScope(user);
  const row = await get(
    `SELECT c.*, p.user_id, p.name AS patient_name
     FROM fulfillment_cases c JOIN patients p ON p.id = c.patient_id
      WHERE c.id = ? AND ${scope.sql}`,
    [caseId, ...scope.params]
  );
  if (!row) return null;
  return row;
}

async function addFulfillmentEvent(caseId, actorId, eventType, detail = null) {
  await run(
    `INSERT INTO fulfillment_events (fulfillment_case_id, actor_id, event_type, detail) VALUES (?, ?, ?, ?)`,
    [caseId, actorId, eventType, detail ? JSON.stringify(detail) : null]
  );
}

app.get(['/api/admin/fulfillment/technicians','/api/admin/after-sales/options/technicians'], authenticateToken, async (req, res) => {
  const rows = await query(`SELECT id, name FROM admin_users WHERE status='online' ORDER BY id`);
  res.json({ code: 200, data: rows });
});

app.get('/api/admin/fulfillment/cases', authenticateToken, async (req, res) => {
  try {
    const scope = fulfillmentAccessScope(req.user);
    const pagination = readPagination(req.query);
    const search = String(req.query.search || '').trim().slice(0, 100);
    if (search) {
      scope.sql += ' AND (p.name LIKE ? OR p.patient_no LIKE ? OR o.order_no LIKE ?)';
      scope.params.push('%'+search+'%', '%'+search+'%', '%'+search+'%');
    }
    const count = await get(`SELECT COUNT(*) AS total FROM fulfillment_cases c
      JOIN patients p ON p.id=c.patient_id JOIN orders o ON o.id=c.order_id WHERE ${scope.sql}`, scope.params);
    const cases = await query(
      `SELECT c.*, p.name AS patient_name, p.patient_no, p.phone AS patient_phone, p.gender AS patient_gender, o.order_no, o.pay_amount, o.status AS order_status,
              o.pay_at, o.pay_method, o.refund_at,
              s.name AS store_name, tech.name AS technician_name,
              (SELECT mold_no FROM fulfillment_molds WHERE fulfillment_case_id = c.id ORDER BY id DESC LIMIT 1) AS mold_no,
              (SELECT tracking_no FROM fulfillment_mold_shipments WHERE fulfillment_case_id = c.id ORDER BY id DESC LIMIT 1) AS mold_tracking_no,
              (SELECT device_serial_no FROM fulfillment_device_receipts WHERE fulfillment_case_id = c.id ORDER BY id DESC LIMIT 1) AS device_serial_no,
              (SELECT b.id FROM fulfillment_factory_items i JOIN fulfillment_factory_batches b ON b.id=i.batch_id WHERE i.fulfillment_case_id=c.id AND b.status!='cancelled' AND i.status!='retake' ORDER BY i.id DESC LIMIT 1) AS factory_batch_id,
              (SELECT b.batch_no FROM fulfillment_factory_items i JOIN fulfillment_factory_batches b ON b.id=i.batch_id WHERE i.fulfillment_case_id=c.id AND b.status!='cancelled' AND i.status!='retake' ORDER BY i.id DESC LIMIT 1) AS factory_batch_no,
              (SELECT COUNT(*) FROM after_sales_tickets WHERE fulfillment_case_id = c.id AND status NOT IN ('resolved', 'closed')) AS open_after_sales_count
       FROM fulfillment_cases c
       JOIN patients p ON p.id = c.patient_id
       JOIN orders o ON o.id = c.order_id
       LEFT JOIN stores s ON s.id = c.store_id
       LEFT JOIN admin_users tech ON tech.id = c.technician_id
       WHERE ${scope.sql}
       ORDER BY c.updated_at DESC, c.id DESC LIMIT ${pagination.pageSize} OFFSET ${pagination.offset}`,
      scope.params
    );
    for (const item of cases) {
      item.patient_phone = formatAdminPhone(item.patient_phone);
      const record = await resolveFulfillmentMedicalRecord(item);
      item.prescription = record?.prescription || null;
      item.devices = record ? await query(`SELECT device_product_name, device_model, patient_device_id, initial_advancement
        FROM treatment_records WHERE patient_id=? AND (medical_record_id=? OR id IN
        (SELECT treatment_id FROM device_adjustments WHERE medical_record_id=?)) ORDER BY id`, [item.patient_id, record.id, record.id]) : [];
      const deviceItems = await query(`SELECT oi.product_name,oi.quantity FROM order_items oi JOIN products p ON p.id=oi.product_id
        WHERE oi.order_id=? AND COALESCE(oi.product_category_snapshot,p.category)='device' ORDER BY oi.id`, [item.order_id]);
      item.device_product_names = deviceItems.map(x => `${x.product_name} ×${x.quantity}`).join('；');
    }
    res.json({ code: 200, data: cases, pagination: { page: pagination.page, pageSize: pagination.pageSize, total: Number(count.total) } });
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '获取履约单失败' });
  }
});

app.get('/api/admin/fulfillment/cases/:id/events', authenticateToken, async (req, res) => {
  const fulfillmentCase = await getFulfillmentCaseForAccess(req.params.id, req.user);
  if (!fulfillmentCase) return res.status(404).json({ code: 404, message: '履约单不存在或无权访问' });
  const events = await query(
    `SELECT e.*, au.name AS actor_name FROM fulfillment_events e
     JOIN admin_users au ON au.id = e.actor_id
     WHERE e.fulfillment_case_id = ? ORDER BY e.id DESC`,
    [fulfillmentCase.id]
  );
  res.json({ code: 200, data: events });
});

app.get('/api/admin/fulfillment/cases/:id/detail', authenticateToken, async (req, res) => {
  const fulfillmentCase = await getFulfillmentCaseForAccess(req.params.id, req.user);
  if (!fulfillmentCase) return res.status(404).json({ code: 404, message: '履约单不存在或无权访问' });
  try {
    const historyScope = medicalReadScope(req.user,'m');
    const followup=followupReadScope(req.user,'t');
    const [patient, items, clinical, historyRecords, followUps, payment] = await Promise.all([
      get(`SELECT id, name, patient_no, gender, age, phone, medical_history, allergy_history FROM patients WHERE id = ?`, [fulfillmentCase.patient_id]),
      query(`SELECT oi.product_id, oi.product_name, oi.product_image, oi.price, oi.quantity, COALESCE(oi.product_category_snapshot,p.category) AS category FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id WHERE oi.order_id = ? ORDER BY oi.id ASC`, [fulfillmentCase.order_id]),
      readFulfillmentClinical(fulfillmentCase),
      query(`SELECT m.*,d.name AS doctor_name,s.name AS store_name FROM medical_records m
        LEFT JOIN doctors d ON d.id=m.doctor_id LEFT JOIN stores s ON s.id=m.store_id
        WHERE m.patient_id=? AND ${historyScope.sql} ORDER BY m.visit_date DESC,m.id DESC`, [fulfillmentCase.patient_id, ...historyScope.params]),
      query(`SELECT title,description,due_date,status FROM follow_up_tasks t WHERE patient_id=? AND ${followup.sql} ORDER BY due_date DESC,id DESC`, [fulfillmentCase.patient_id,...followup.params]),
      get('SELECT id AS order_id,order_no,status AS order_status,pay_amount,pay_at,pay_method,refund_at FROM orders WHERE id=?', [fulfillmentCase.order_id])
    ]);
    if (patient) patient.phone = formatAdminPhone(patient.phone);
    res.json({ code: 200, data: { fulfillment_case: fulfillmentCase, patient, items, ...clinical, history_records: historyRecords, follow_ups: followUps, payment } });
  } catch (error) { res.status(500).json({ code: 500, message: '获取履约资料失败' }); }
});

app.post('/api/admin/fulfillment/cases', authenticateToken, async (req, res) => {
  const { order_id, patient_id, store_id, technician_id, expected_fitting_date, note } = req.body;
  if (!order_id || !patient_id) return res.status(400).json({ code: 400, message: '收费订单和患者不能为空' });
  if (!await verifyPatientAccess(patient_id, req.user)) return res.status(403).json({ code: 403, message: '您无权为该患者建立履约单' });
  try {
    if (technician_id && !await getActiveAdminAccount(technician_id)) return res.status(400).json({ code: 400, message: '技师账号不存在或已停用' });
    const created = await transaction(async conn => {
      const fail = (message, statusCode) => { throw Object.assign(new Error(message), { statusCode }); };
      const scope = orderScope(req.user);
      const [[order]] = await conn.execute(`SELECT o.* FROM orders o WHERE o.id=? AND ${scope.sql} FOR UPDATE`, [order_id, ...scope.params]);
      if (!order) fail('订单不存在或无权访问', 404);
      if (!PAID_ORDER_STATUSES.includes(order.status)) fail('只能为已支付订单建立履约单', 409);
      const [[device]] = await conn.execute(`SELECT oi.id FROM order_items oi LEFT JOIN products p ON p.id=oi.product_id
        WHERE oi.order_id=? AND COALESCE(oi.product_category_snapshot,p.category)='device' LIMIT 1`,[order.id]);
      if (!device) fail('订单不包含设备商品，无需建立交付单',400);
      const [[patient]] = await conn.execute('SELECT id,user_id FROM patients WHERE id=?', [patient_id]);
      if (!patient || Number(patient.user_id) !== Number(order.user_id)) fail('患者必须属于该订单账户', 400);
      const [[existing]] = await conn.execute('SELECT id FROM fulfillment_cases WHERE order_id=?', [order_id]);
      if (existing) fail('该订单已建立履约单', 409);
      const [[appointment]] = order.appointment_id ? await conn.execute('SELECT store_id,patient_id FROM appointments WHERE id=?', [order.appointment_id]) : [[]];
      const address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address || '{}') : order.shipping_address;
      const context = typeof order.cashier_context === 'string' ? JSON.parse(order.cashier_context || '{}') : order.cashier_context;
      const orderPatientId = appointment?.patient_id || context?.patient_id;
      if (orderPatientId && Number(orderPatientId) !== Number(patient_id)) fail('患者与收费订单不一致', 400);
      const resolvedStore = Number(appointment?.store_id || address?.storeId || store_id);
      if (!Number.isSafeInteger(resolvedStore) || resolvedStore <= 0 || !canAccessStore(req.user, resolvedStore)) fail('请选择有权限的交付门店', 403);
      if (store_id && Number(store_id) !== resolvedStore) fail('交付门店必须与收费门店一致', 400);
      const [insert] = await conn.execute(`INSERT INTO fulfillment_cases (order_id,patient_id,store_id,technician_id,expected_fitting_date,note,status,created_by)
        VALUES (?,?,?,?,?,?,?,?)`, [order_id,patient_id,resolvedStore,technician_id || null,expected_fitting_date || null,note || null,technician_id ? 'assigned' : 'pending_assignment',req.user.id]);
      await conn.execute(`INSERT INTO fulfillment_events(fulfillment_case_id,actor_id,event_type,detail) VALUES(?,?,'case_created',?)`,
        [insert.insertId,req.user.id,JSON.stringify({order_id,patient_id,technician_id:technician_id || null})]);
      return { id: insert.insertId };
    });
    res.json({ code: 200, message: technician_id ? '履约单已建立并分配技师' : '履约单已建立，等待分配技师', data: { id: created.id } });
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '建立履约单失败' });
  }
});

app.post('/api/admin/fulfillment/cases/:id/assign', authenticateToken, async (req, res) => {
  const fulfillmentCase = await getFulfillmentCaseForAccess(req.params.id, req.user);
  const { technician_id, expected_fitting_date } = req.body;
  if (!fulfillmentCase) return res.status(404).json({ code: 404, message: '履约单不存在或无权访问' });
  if (!await getActiveAdminAccount(technician_id)) return res.status(400).json({ code: 400, message: '技师账号不存在或已停用' });
  if (!['pending_assignment', 'assigned'].includes(fulfillmentCase.status)) return res.status(409).json({code:409,message:'取模完成后不可通过重新分配倒退流程'});
  await transaction(async conn => {
    const locked = await lockFulfillmentCase(conn, fulfillmentCase.id);
    const [assigned] = await conn.execute(`UPDATE fulfillment_cases SET technician_id = ?, expected_fitting_date = COALESCE(?, expected_fitting_date), status = 'assigned' WHERE id = ? AND status IN ('pending_assignment','assigned')`, [technician_id, expected_fitting_date || null, fulfillmentCase.id]);
    if (!assigned.affectedRows) throw Object.assign(new Error('交付单状态已变化，请刷新'), {statusCode:409});
    await notifyFittingDateChange(conn, locked, expected_fitting_date || locked.expected_fitting_date);
    await conn.execute(`INSERT INTO fulfillment_events(fulfillment_case_id,actor_id,event_type,detail) VALUES(?,?,'technician_assigned',?)`, [fulfillmentCase.id,req.user.id,JSON.stringify({technician_id,expected_fitting_date:expected_fitting_date || null})]);
  });
  res.json({ code: 200, message: '已分配技师' });
});


app.post('/api/admin/fulfillment/cases/:id/notify-fitting', authenticateToken, async (req, res) => {
  const fulfillmentCase = await getFulfillmentCaseForAccess(req.params.id, req.user);
  if (!fulfillmentCase) return res.status(404).json({ code: 404, message: '履约单不存在或无权访问' });
  if (fulfillmentCase.status !== 'device_received') return res.status(400).json({ code: 400, message: '请先完成器械验收' });
  await transaction(async conn => {
    await lockFulfillmentCase(conn, fulfillmentCase.id);
    const [changed] = await conn.execute(`UPDATE fulfillment_cases SET status = 'ready_for_fitting' WHERE id = ? AND status = 'device_received'`, [fulfillmentCase.id]);
    if (!changed.affectedRows) throw Object.assign(new Error('交付状态已变化，请刷新'), {statusCode:409});
    await writeNotification(conn, {userId:fulfillmentCase.user_id, title:"阻鼾器已到店", content:"您的定制阻鼾器已到店，请预约到店完成首次佩戴。", type:"treatment", businessType:"fulfillment", businessId:fulfillmentCase.id});
    await conn.execute(`INSERT INTO fulfillment_events(fulfillment_case_id,actor_id,event_type) VALUES(?,?,'fitting_notified')`,[fulfillmentCase.id,req.user.id]);
  });
  res.json({ code: 200, message: '首次佩戴通知已发送' });
});

app.post('/api/admin/fulfillment/cases/:id/fitting', authenticateToken, async (req, res) => {
  try {
    const c = await getFulfillmentCaseForAccess(req.params.id, req.user);
    if (!c) return res.status(404).json({code:404,message:'履约单不存在或无权访问'});
    const data = await transaction(conn => completeFittingTreatment(conn, c.id, req.body, req.user.id));
    res.json({code:200,message:'已确认试戴，复查安排已进入售后工作台',data});
  } catch (error) {
    const status=error.statusCode || 500;
    res.status(status).json({code:status,message:status<500?error.message:'保存试戴交付失败'});
  }
});

app.get('/api/admin/after-sales-tickets', authenticateToken, async (req, res) => {
  try {
    const scope = patientScope(req.user);
    const caseScope = fulfillmentAccessScope(req.user);
    scope.sql += ` AND (t.fulfillment_case_id IS NULL OR (${caseScope.sql}))`;
    scope.params.push(...caseScope.params);
    if(dashboardScope(req.user).kind==='self') {
      scope.sql=`((${scope.sql}) OR t.created_by=? OR t.assigned_technician_id=?)`;
      scope.params.push(req.user.id,req.user.id);
    }
    const tickets = await query(
      `SELECT t.*, DATE_FORMAT(t.next_service_date,'%Y-%m-%d') AS next_service_date, p.name AS patient_name, c.id AS fulfillment_case_no, tech.name AS technician_name, pd.current_advancement, pd.device_name_snapshot, pd.status AS device_status
       FROM after_sales_tickets t JOIN patients p ON p.id = t.patient_id
       LEFT JOIN fulfillment_cases c ON c.id = t.fulfillment_case_id
       LEFT JOIN admin_users tech ON tech.id = t.assigned_technician_id
       LEFT JOIN patient_devices pd ON pd.id=t.patient_device_id AND pd.patient_id=t.patient_id
       WHERE ${scope.sql} ORDER BY t.updated_at DESC, t.id DESC`,
      scope.params
    );
    res.json({ code: 200, data: tickets });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取售后工单失败' });
  }
});

app.post('/api/admin/after-sales-tickets', authenticateToken, async (req, res) => {
  const { fulfillment_case_id, patient_id, patient_device_id, assigned_technician_id, issue_type, description } = req.body;
  if (!issue_type || !description) return res.status(400).json({ code: 400, message: '问题类型和问题描述不能为空' });
  let ticketPatientId = patient_id;
  if (fulfillment_case_id) {
    const fulfillmentCase = await getFulfillmentCaseForAccess(fulfillment_case_id, req.user);
    if (!fulfillmentCase) return res.status(404).json({ code: 404, message: '履约单不存在或无权访问' });
    if (patient_id && Number(patient_id) !== Number(fulfillmentCase.patient_id)) return res.status(400).json({ code: 400, message: '患者与履约单不一致' });
    ticketPatientId = fulfillmentCase.patient_id;
  }
  if (!ticketPatientId) return res.status(400).json({ code: 400, message: '请选择履约单或患者' });
  if (!await verifyPatientAccess(ticketPatientId, req.user)) return res.status(403).json({ code: 403, message: '您无权为该患者创建售后工单' });
  if (assigned_technician_id && !await getActiveAdminAccount(assigned_technician_id)) return res.status(400).json({ code: 400, message: '技师账号不存在或已停用' });
  const created = await runAndNotify(`INSERT INTO after_sales_tickets (fulfillment_case_id, patient_id, patient_device_id, assigned_technician_id, created_by, issue_type, description, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [fulfillment_case_id || null, ticketPatientId, patient_device_id || null, assigned_technician_id || null, req.user.id, issue_type, description, assigned_technician_id ? 'assigned' : 'pending'], 'after_sale',null,'status');
  if (fulfillment_case_id) await addFulfillmentEvent(fulfillment_case_id, req.user.id, 'after_sales_created', { ticket_id: created.id, issue_type });
  res.json({ code: 200, message: '售后工单已创建', data: { id: created.id } });
});

app.put('/api/admin/after-sales-tickets/:id', authenticateToken, async (req, res) => {
  const ticket = await get(`SELECT t.* FROM after_sales_tickets t WHERE t.id = ?`, [req.params.id]);
  if (!ticket) return res.status(404).json({ code: 404, message: '售后工单不存在或无权访问' });
  const ownAfterSales = dashboardScope(req.user).kind === 'self' && [ticket.created_by,ticket.assigned_technician_id].some(id => Number(id) === Number(req.user.id));
  if (!ownAfterSales && !await verifyPatientAccess(ticket.patient_id, req.user)) return res.status(404).json({ code: 404, message: '售后工单不存在或无权访问' });
  if (!ownAfterSales && ticket.fulfillment_case_id && !await getFulfillmentCaseForAccess(ticket.fulfillment_case_id, req.user)) return res.status(404).json({ code: 404, message: '售后工单不存在或无权访问' });
  try {
    const { assigned_technician_id, status, resolution, close_reason, expected_status, expected_technician_id } = req.body;
    const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }); };
    const transitions = {
      pending: ['assigned', 'closed'],
      assigned: ['assigned', 'processing', 'closed'],
      processing: ['assigned', 'resolved', 'closed'],
      resolved: ['closed'],
      closed: []
    };
    const result = await transaction(async conn => {
      await conn.execute('SELECT id FROM patients WHERE id=? FOR UPDATE', [ticket.patient_id]);
      const [[current]] = await conn.execute('SELECT * FROM after_sales_tickets WHERE id=? FOR UPDATE', [ticket.id]);
      if (!current) fail('售后工单不存在', 404);
      if (ownAfterSales && ![current.created_by,current.assigned_technician_id].some(id => Number(id) === Number(req.user.id))) fail('工单负责人已变化，请刷新', 409);
      if (current.status !== expected_status || expected_technician_id === undefined ||
          Number(current.assigned_technician_id || 0) !== Number(expected_technician_id || 0)) {
        fail('工单状态或负责人已变化，请刷新后重试', 409);
      }
      if (!transitions[current.status]?.includes(status)) fail('当前状态不允许此操作', 409);
      let adjustmentResult = {};
      let technicianId = current.assigned_technician_id;
      let nextResolution = current.resolution;
      if (status === 'assigned') {
        technicianId = Number(assigned_technician_id);
        if (!Number.isSafeInteger(technicianId) || technicianId <= 0) fail('请选择处理技师');
        if (Number(current.assigned_technician_id) === technicianId) fail('请选择不同的处理技师');
        const [[technician]] = await conn.execute("SELECT id FROM admin_users WHERE id=? AND status='online' FOR UPDATE", [technicianId]);
        if (!technician) fail('技师账号不存在或已停用');
      } else if (assigned_technician_id !== undefined && Number(assigned_technician_id) !== Number(technicianId)) {
        fail('请通过转派操作变更负责人');
      }
      if (status === 'processing') {
        const [[technician]] = await conn.execute("SELECT id FROM admin_users WHERE id=? AND status='online' FOR UPDATE", [technicianId || 0]);
        if (!technician) fail('请先分配在用技师');
      }
      if (status === 'resolved') {
        if (typeof resolution !== 'string' || !resolution.trim() || resolution.trim().length > 5000) fail('请填写处理结果，最多5000字');
        nextResolution = resolution.trim();
        if (current.issue_type === '微调复查') adjustmentResult = await completeAfterSalesAdjustment(conn, current, req.body, req.user.id);
      }
      if (status === 'closed') {
        const reason = typeof close_reason === 'string' ? close_reason.trim() : '';
        if (reason.length > 1000 || (current.status !== 'resolved' && !reason)) fail('提前关闭必须填写原因，最多1000字');
        if (reason) nextResolution = [current.resolution, `关闭说明：${reason}`].filter(Boolean).join('\n');
      }
      await conn.execute(`UPDATE after_sales_tickets SET assigned_technician_id=?,status=?,resolution=?,
        resolved_at=CASE WHEN ?='resolved' THEN CURRENT_TIMESTAMP ELSE resolved_at END WHERE id=?`,
      [technicianId, status, nextResolution, status, ticket.id]);
      if (current.follow_up_task_id) {
        if (status === 'resolved' || status === 'closed') await conn.execute("UPDATE follow_up_tasks SET status='completed' WHERE id=? AND patient_id=?",[current.follow_up_task_id,current.patient_id]);
        else if (status === 'assigned') await conn.execute('UPDATE follow_up_tasks SET follower_id=? WHERE id=? AND patient_id=?',[technicianId,current.follow_up_task_id,current.patient_id]);
      }
      if (current.fulfillment_case_id) {
        await conn.execute('INSERT INTO fulfillment_events(fulfillment_case_id,actor_id,event_type,detail) VALUES(?,?,?,?)',
          [current.fulfillment_case_id, req.user.id, 'after_sales_updated', JSON.stringify({
            ticket_id: ticket.id, from_status: current.status, status,
            from_technician_id: current.assigned_technician_id, assigned_technician_id: technicianId
          })]);
      }
      await notifyBusiness(conn, 'after_sale', ticket.id, 'status');
      return { status, assigned_technician_id: technicianId, ...adjustmentResult };
    });
    await logAdminAction(req.user.id, 'update_after_sales_ticket', 'after_sales_ticket', ticket.id, result);
    res.json({ code: 200, message: '售后工单已更新', data: result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '更新售后工单失败' });
  }
});

// ----------------------------------------
// 8. MALL ORDERS
// ----------------------------------------
app.get('/api/admin/orders/cashier-stores', authenticateToken, async (req, res) => {
  const scope = storeInScope(req.user, 'id');
  const stores = await query(`SELECT id,name FROM stores WHERE ${scope.sql} ORDER BY id`, scope.params);
  res.json({ code: 200, data: stores });
});

app.get('/api/admin/orders', authenticateToken, async (req, res) => {
  try {
    let sql = `
      SELECT o.*, u.nickname as buyer_nickname, u.phone as buyer_phone
      FROM orders o
      JOIN users u ON o.user_id = u.id
    `;
    const params = [];
    const scope = orderScope(req.user);
    sql += ` WHERE ${scope.sql}`;
    params.push(...scope.params);
    sql += ` ORDER BY o.created_at DESC LIMIT 100`;
    const list = await query(sql, params);

    const orderIds = list.map(o => o.id);
    let allOrderItems = [];
    let allCommissions = [];
    if (orderIds.length > 0) {
      const placeholders = orderIds.map(() => '?').join(',');
      allOrderItems = await query(`SELECT * FROM order_items WHERE order_id IN (${placeholders})`, orderIds);
      allCommissions = await query(
        `SELECT do.*, d.nickname as promoter_name
         FROM distribution_orders do
         JOIN distributors d ON do.distributor_id = d.id
         WHERE do.order_id IN (${placeholders})
         ORDER BY do.commission_level ASC, do.id ASC`,
        orderIds
      );
    }

    const orderItemsMap = {};
    allOrderItems.forEach(item => {
      if (!orderItemsMap[item.order_id]) orderItemsMap[item.order_id] = [];
      orderItemsMap[item.order_id].push(item);
    });

    const commissionsMap = {};
    allCommissions.forEach(commission => {
      if (!commissionsMap[commission.order_id]) commissionsMap[commission.order_id] = [];
      commissionsMap[commission.order_id].push(commission);
    });

    for (const order of list) {
      let items = orderItemsMap[order.id] || [];
      if (items.length === 0) {
        if (order.type === 'appointment_deposit' || order.type === 'appointment') {
          items = [{
            product_id: 8,
            product_name: '就诊预约定金',
            product_image: '/static/product/screening.png',
            price: order.pay_amount,
            quantity: 1
          }];
        } else {
          items = [{
            product_id: 1,
            product_name: '医疗商品服务',
            product_image: '/static/product/hj-mad-03.png',
            price: order.pay_amount,
            quantity: 1
          }];
        }
      }
      order.buyer_phone = formatAdminPhone(order.buyer_phone);
      order.items = items;
      order.commissions = commissionsMap[order.id] || [];
      order.commission_total = order.commissions.reduce((sum, commission) => {
        if (commission.status === 'refunded') return sum;
        return sum + Number(commission.commission_amount || 0);
      }, 0);
      try {
        order.shipping_address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address) : order.shipping_address;
      } catch (e) {
        // Keep value
      }
    }

    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取订单列表失败' });
  }
});

app.get('/api/admin/orders/refunds', authenticateToken, async (req, res) => {
  try {
    const scope=orderReadScope(req.user,'o');
    const list = await query(
      `SELECT o.*, u.nickname as buyer_nickname, u.phone as buyer_phone,
              GROUP_CONCAT(oi.product_name SEPARATOR '、') as product_names,
              (SELECT COALESCE(SUM(d.commission_amount), 0) FROM distribution_orders d WHERE d.order_id = o.id) as refund_commission_total
       FROM orders o
       JOIN users u ON o.user_id = u.id
       LEFT JOIN order_items oi ON oi.order_id = o.id
       WHERE ${scope.sql} AND (o.status IN ('refund_pending', 'refunding', 'refunded')
          OR JSON_EXTRACT(o.shipping_address, '$.refund_rejected_at') IS NOT NULL)
       GROUP BY o.id
       ORDER BY o.updated_at DESC, o.created_at DESC`,scope.params
    );
    res.json({
      code: 200,
      data: list.map(order => {
        let addr = {};
        try {
          addr = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address || '{}') : (order.shipping_address || {});
        } catch (error) {}
        return {
          id: order.id,
          refundNo: order.wechat_refund_no || `申请-${order.id}`,
          orderNo: order.order_no,
          patient: addr.receiver || order.buyer_nickname || formatAdminPhone(order.buyer_phone) || '患者',
          product: order.product_names || '订单商品',
          amount: order.pay_amount,
          commissionTotal: Number(order.refund_commission_total || 0),
          reason: addr.refund_reason || '用户申请退款',
          applyTime: addr.refund_applied_at || order.updated_at || order.created_at,
          payMethod: order.pay_method,
          status: order.status === 'refunded' ? 'approved' : order.wechat_refund_no ? 'processing' : ['refund_pending', 'refunding'].includes(order.status) ? 'pending' : 'rejected'
        };
      })
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取退款列表失败' });
  }
});

app.get('/api/admin/orders/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    let sql = `
      SELECT o.*, u.nickname as user_name, u.phone as user_phone, u.avatar_url as user_avatar
      FROM orders o
      JOIN users u ON o.user_id = u.id
      WHERE o.id = ?
    `;
    const params = [id];
    const scope = orderScope(req.user);
    sql += ` AND ${scope.sql}`;
    params.push(...scope.params);
    const order = await get(sql, params);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    order.user_phone = formatAdminPhone(order.user_phone);
    const items = await query('SELECT * FROM order_items WHERE order_id = ?', [id]);
    const commissions = await query(
      `SELECT do.*, d.nickname as promoter_name
       FROM distribution_orders do
       JOIN distributors d ON do.distributor_id = d.id
       WHERE do.order_id = ?
       ORDER BY do.commission_level ASC, do.id ASC`,
      [id]
    );
    order.items = items;
    order.commissions = commissions;
    order.commission_total = commissions.reduce((sum, commission) => {
      if (commission.status === 'refunded') return sum;
      return sum + Number(commission.commission_amount || 0);
    }, 0);
    try {
      order.shipping_address = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address || '{}') : order.shipping_address;
    } catch (error) {}
    try {
      order.invoice_info = typeof order.invoice_info === 'string' ? JSON.parse(order.invoice_info || 'null') : order.invoice_info;
    } catch (error) {}
    res.json({ code: 200, data: order });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取订单详情失败' });
  }
});

app.post('/api/admin/orders/:id/ship', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    let checkSql = `SELECT o.* FROM orders o WHERE o.id = ?`;
    const checkParams = [id];
    const scope = orderScope(req.user);
    checkSql += ` AND ${scope.sql}`;
    checkParams.push(...scope.params);
    const order = await get(checkSql, checkParams);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    if (order.type !== 'online' || order.status !== 'shipping') {
      return res.status(400).json({ code: 400, message: '只有快递待发货订单可以确认发货' });
    }

    const carrier = (req.body.express_company || req.body.carrier || '').trim();
    const trackingNo = (req.body.tracking_number || req.body.trackingNo || '').trim();
    
    if (!carrier || !trackingNo) {
      return res.status(400).json({ code: 400, message: '快递公司和运单号不能为空' });
    }
    if (!/^[A-Za-z0-9-]{6,30}$/.test(trackingNo)) {
      return res.status(400).json({ code: 400, message: '运单号格式不正确，应为6-30位字母、数字或横杠' });
    }

    let addr = {};
    try {
      addr = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address || '{}') : (order.shipping_address || {});
    } catch (error) {}
    addr.express_company = carrier;
    addr.tracking_number = trackingNo;

    const shipped = await runAndNotify(`UPDATE orders SET status = 'shipped', shipping_address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'shipping'`, [JSON.stringify(addr), id], 'order',id,'shipped');
    if (shipped.changes !== 1) return res.status(409).json({ code: 409, message: '订单状态已变更，请刷新后再操作' });
    res.json({ code: 200, message: '发货成功' });
    setImmediate(() => (async () => {
      const item = await get('SELECT product_name FROM order_items WHERE order_id = ? ORDER BY id LIMIT 1', [id])
        .catch(error => {
          console.warn('[Wechat Subscribe] Order item lookup failed:', id, error.message || error);
          return null;
        });
      await sendWechatSubscribeMessage({
        userId: order.user_id,
        event: 'order_shipped',
        businessId: `order_shipped:${id}`,
        page: `pages/order/detail?id=${id}`,
        payload: {
          orderNo: order.order_no,
          status: '已发货',
          productName: item?.product_name || '商城商品',
          amount: `¥${(Number(order.pay_amount || 0) / 100).toFixed(2)}`,
          remark: `${carrier} ${trackingNo}`,
          carrier, trackingNo, shippedAt: formatShanghaiDateTime(new Date())
        }
      });
    })().catch(error => console.warn('[Wechat Subscribe] Order shipped notification failed:', error.message || error)));
    await logAdminAction(req.user.id, 'ship_order', 'order', id, { carrier, trackingNo }, req.ip || null)
      .catch(error => console.warn('[Order Shipment] Audit log failed:', id, error.message || error));
  } catch (error) {
    await logAdminAction(req.user.id, 'ship_order', 'order', id, { express_company: req.body.express_company, tracking_number: req.body.tracking_number }, req.ip || null, 'fail', error.message || '发货失败');
    res.status(500).json({ code: 500, message: '操作失败' });
  }
});

// GET order express tracking steps
app.get('/api/admin/orders/:id/tracking', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    let checkSql = `SELECT o.* FROM orders o WHERE o.id = ?`;
    const checkParams = [id];
    const scope = orderScope(req.user);
    checkSql += ` AND ${scope.sql}`;
    checkParams.push(...scope.params);
    const order = await get(checkSql, checkParams);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });

    let addr = {};
    try {
      addr = typeof order.shipping_address === 'string' ? JSON.parse(order.shipping_address || '{}') : (order.shipping_address || {});
    } catch (error) {}

    const carrier = addr.express_company || '';
    const trackingNo = addr.tracking_number || '';

    if (!carrier || !trackingNo) {
      return res.json({ code: 200, data: { carrier: '', trackingNo: '', steps: [] } });
    }

    res.json({
      code: 200,
      data: { carrier, trackingNo, steps: [], available: false, message: '尚未接入物流轨迹服务，请凭真实运单号向承运商查询' }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取物流信息失败' });
  }
});

// Do not fabricate tax invoices without a registered invoicing provider.
app.post('/api/admin/orders/:id/invoice', authenticateToken, (req, res) => {
  res.status(503).json({ code: 503, message: '尚未接入真实开票服务，无法在线开具发票' });
});

// Notify patient for offline self-pickup order arrival
app.post('/api/admin/orders/:id/notify', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    let checkSql = `
      SELECT o.*, u.nickname, u.phone 
      FROM orders o 
      JOIN users u ON o.user_id = u.id 
      WHERE o.id = ?
    `;
    const checkParams = [id];
    const scope = orderScope(req.user);
    checkSql += ` AND ${scope.sql}`;
    checkParams.push(...scope.params);
    const order = await get(checkSql, checkParams);
    if (!order) {
      return res.status(404).json({ code: 404, message: '订单不存在' });
    }
    if (order.type !== 'offline' || order.status !== 'processing') {
      return res.status(400).json({ code: 400, message: '只有自提待到货订单可以发送到货通知' });
    }

    const addr = await transaction(async (conn) => {
      const [[current]] = await conn.execute('SELECT status,type,shipping_address FROM orders WHERE id=? FOR UPDATE', [id]);
      if (!current || current.type !== 'offline' || current.status !== 'processing') {
        throw Object.assign(new Error('订单状态已变化，不能发送到货通知'), { statusCode: 409 });
      }
      const addr = typeof current.shipping_address === 'string' ? JSON.parse(current.shipping_address || '{}') : (current.shipping_address || {});
      if (addr.storeId) { const [[pickupStore]] = await conn.execute('SELECT name,address FROM stores WHERE id=?', [addr.storeId]); if (pickupStore) { addr.storeName = pickupStore.name; addr.detailAddress = pickupStore.address; } }
      addr.status = '已到店（待自提）';
      await conn.execute('UPDATE orders SET shipping_address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [JSON.stringify(addr), id]);
      await writeNotification(conn, {userId:order.user_id, title:"商品已到店", content:`您的订单 ${order.order_no} 商品已到店，请到${addr.storeName || '订单所选门店'}自提。${addr.detailAddress ? '地址：'+addr.detailAddress+'。' : ''}`, type:"order", businessType:"order", businessId:order.id});
      return addr;
    });
    await logAdminAction(req.user.id, 'notify_order_arrival', 'order', id, { orderNo: order.order_no });
    res.json({ code: 200, message: '到店状态及站内通知已登记' });
  } catch (error) {
    console.error(error);
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '推送通知失败' });
  }
});

// Complete offline pick-up order
app.post('/api/admin/orders/:id/complete', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    let checkSql = `SELECT o.* FROM orders o WHERE o.id = ?`;
    const checkParams = [id];
    const scope = orderScope(req.user);
    checkSql += ` AND ${scope.sql}`;
    checkParams.push(...scope.params);
    const order = await get(checkSql, checkParams);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    if (order.type !== 'offline' || !['paid', 'processing'].includes(order.status)) {
      return res.status(400).json({ code: 400, message: '只有待取货或自提待到货订单可以提货核销' });
    }

    await transaction(async (conn) => {
      const [completed] = await conn.execute(`UPDATE orders SET status = 'completed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('paid','processing')`, [id]);
      if (completed.affectedRows !== 1) throw Object.assign(new Error('订单状态已变更，请刷新后再操作'), { statusCode: 409 });
      await writeNotification(conn, {userId:order.user_id, title:"订单已完成", content:`您的订单 ${order.order_no} 已完成。`, type:"order", businessType:"order", businessId:order.id});

      const sysSetting = await get(`SELECT key_value FROM system_settings WHERE key_name = 'distribution_settle_days'`);
      const settleDays = parseInt(sysSetting?.key_value, 10);
      const days = Number.isInteger(settleDays) && settleDays >= 0 ? settleDays : 7;
      await conn.execute(
        `UPDATE distribution_orders SET lock_until = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL ? DAY) WHERE order_id = ?`,
        [days, id]
      );
    });
    await logAdminAction(req.user.id, 'complete_order', 'order', id, { orderNo: order.order_no });
    res.json({ code: 200, message: '订单交易成功完成' });
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '操作失败' });
  }
});


app.post('/api/admin/orders/:id/offline-refund', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const result = await registerOfflineRefund(req.params.id, req.user.id, req.body);
    res.json({ code: 200, message: result.message, data: result });
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code < 500 ? error.message : '退款登记失败，未确认入账，请核对后重试' });
  }
});

app.post('/api/admin/orders/:id/refund-sync', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const result = await syncRefund(req.params.id, req.user.id);
    await logAdminAction(req.user.id, 'sync_refund', 'order', req.params.id, { status: result.status });
    res.json({ code: 200, message: result.message, data: result });
  } catch (error) {
    res.status(error.statusCode || 502).json({ code: error.statusCode || 502, message: error.message || '退款查询失败' });
  }
});

app.put('/api/admin/orders/:id/refund', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  const { id } = req.params;
  const approve = req.body.approve ?? (req.body.status === 'approved' ? true : req.body.status === 'rejected' ? false : undefined);
  if (typeof approve !== 'boolean') return res.status(400).json({ code: 400, message: '审核结果必须为布尔值' });
  try {
    const result = await reviewRefund(id, approve, req.user.id);
    await logAdminAction(req.user.id, approve ? 'approve_refund' : 'reject_refund', 'order', id, { status: result.status });
    res.json({ code: 200, message: result.message, data: result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '退款审核失败' });
  }
});

// ----------------------------------------
// 8. DISTRIBUTION (推广与提现)
// ----------------------------------------
app.get('/api/admin/distribution/promoters', authenticateToken, async (req,res) => {
  const list=await readScopedPromoters(req.user);
  res.json({code:200,data:list.map(row=>({...row,user_phone:decryptPII(row.user_phone)||''}))});
});

app.get('/api/admin/distribution/promoters/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const [promoter]=await readScopedPromoters(req.user,id);
    if(!promoter)return res.status(404).json({code:404,message:'推广员不存在或无权访问'});
    const parentScope=promoterReadScope(req.user,'d');
    const parent=await get(`SELECT d.nickname FROM distributors d JOIN distribution_relationships dr
      ON d.user_id=dr.parent_user_id OR d.id=dr.parent_distributor_id
      WHERE dr.child_user_id=? AND dr.level=1 AND ${parentScope.sql}`,[promoter.user_id,...parentScope.params]);
    res.json({
      code: 200,
      data: {
        id: promoter.id,
        name: promoter.nickname,
        avatar_url: promoter.avatar_url,
        level: promoter.level,
        code: promoter.invite_code,
        loginName: promoter.login_name || '',
        sourceType: promoter.source_type || 'mini_app',
        phone: decryptPII(promoter.user_phone)||'',
        regDate: promoter.created_at,
        status: promoter.status,
        parentName: parent?.nickname || '无（自主加入）',
        firstLevelDownline: promoter.invitees_l1_count,
        secondLevelDownline: promoter.invitees_l2_count,
        totalOrders: promoter.total_orders,
        totalAmount: promoter.total_amount,
        totalCommission: promoter.total_commission,
        availableCommission: promoter.available_commission,
        withdrawnAmount: promoter.withdrawn_amount
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取推广员详情失败' });
  }
});

function resolveDistributionOrderRate(row) {
  try {
    const snap = typeof row.calculation_snapshot === 'string'
      ? JSON.parse(row.calculation_snapshot)
      : row.calculation_snapshot;
    if (Array.isArray(snap)) {
      const positiveRates = [...new Set(
        snap.map(item => Number(item?.rate || 0)).filter(rate => Number.isFinite(rate) && rate > 0)
      )];
      if (positiveRates.length === 1) {
        return positiveRates[0];
      }
    }
  } catch {}
  const orderAmount = Number(row.order_amount || 0);
  const commissionAmount = Number(row.commission_amount || 0);
  if (orderAmount <= 0 || commissionAmount <= 0) return 0;
  return Number(((commissionAmount / orderAmount) * 100).toFixed(2));
}

app.get('/api/admin/distribution/promoters/:id/commissions', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const scope=commissionReadScope(req.user,'do');
    if(!(await readScopedPromoters(req.user,id)).length)return res.status(404).json({code:404,message:'推广员不存在或无权访问'});
    const list = await query(
      `SELECT do.*, MAX(o.order_no) as order_no, MAX(do.buyer_name) as patient_name,
              GROUP_CONCAT(DISTINCT pr.name SEPARATOR '、') as product_names
       FROM distribution_orders do
       LEFT JOIN orders o ON do.order_id = o.id
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN products pr ON oi.product_id = pr.id
       WHERE do.distributor_id = ? AND ${scope.sql}
       GROUP BY do.id
       ORDER BY do.created_at DESC`,
      [id,...scope.params]
    );
    res.json({
      code: 200,
      data: list.map(row => ({
        ...row,
        commission_rate: row.commission_rate ?? resolveDistributionOrderRate(row)
      }))
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取佣金流水失败' });
  }
});

app.get('/api/admin/distribution/promoters/:id/team', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const [promoter]=await readScopedPromoters(req.user,id);
    const scope=relationReadScope(req.user,'dr');
    if (!promoter) return res.status(404).json({ code: 404, message: '推广员不存在' });

    const l1 = promoter.source_type === 'backend'
      ? await query(
          `SELECT u.id as user_id, u.nickname as name, u.phone, NULL as level, NULL as distributor_id, u.created_at
           FROM users u
           WHERE u.bound_promoter_id = ?
              OR EXISTS (SELECT 1 FROM distribution_relationships dr WHERE dr.child_user_id = u.id AND dr.parent_distributor_id = ? AND dr.level = 1 AND ${scope.sql})
           ORDER BY u.id DESC`,
          [id, id, ...scope.params]
        )
      : await query(
          `SELECT dr.child_user_id as user_id, COALESCE(d.nickname, u.nickname) as name, u.phone, d.level, d.id as distributor_id, dr.created_at
           FROM distribution_relationships dr
           JOIN users u ON dr.child_user_id = u.id
           LEFT JOIN distributors d ON u.id = d.user_id
           WHERE (dr.parent_user_id = ? OR dr.parent_distributor_id=?) AND dr.level = 1 AND ${scope.sql}`,
          [promoter.user_id,id,...scope.params]
        );

    const l2 = await query(
      `SELECT dr.child_user_id as user_id, COALESCE(d.nickname, u.nickname) as name, u.phone, d.level, d.id as distributor_id, dr.created_at
       FROM distribution_relationships dr
       JOIN users u ON dr.child_user_id = u.id
       LEFT JOIN distributors d ON u.id = d.user_id
       WHERE (dr.parent_user_id = ? OR dr.parent_distributor_id=?) AND dr.level = 2 AND ${scope.sql}`,
      [promoter.user_id,id,...scope.params]
    );

    res.json({
      code: 200,
      data: {
        level1: l1.map(item => ({
          userId: item.user_id,
          name: item.name,
          phone: formatAdminPhone(item.phone),
          level: item.level || 'customer',
          distributorId: item.distributor_id,
          joinDate: item.created_at
        })),
        level2: l2.map(item => ({
          userId: item.user_id,
          name: item.name,
          phone: formatAdminPhone(item.phone),
          level: item.level || 'customer',
          distributorId: item.distributor_id,
          joinDate: item.created_at
        }))
      }
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取团队关系失败' });
  }
});

app.put('/api/admin/distribution/promoters/:id/status', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { status } = req.body;
  if (!['active','disabled','inactive'].includes(status)) return res.status(400).json({code:400,message:'推广员状态无效'});
  try {
    await transaction(async conn => {
      await conn.execute('UPDATE distributors SET status = ? WHERE id = ?', [status, id]);
      await notifyBusiness(conn, 'promoter', id, 'status', {reason:typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0,500) : ''});
      await conn.execute('UPDATE promoter_accounts SET token_version=token_version+1 WHERE distributor_id=?', [id]);
    });
    res.json({ code: 200, message: '状态修改成功' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '修改状态失败' });
  }
});

app.get('/api/admin/distribution/overview', authenticateToken, async (req,res) => {
  if (req.query.range !== undefined) {
    if (!['today','week','month'].includes(req.query.range)) return res.status(400).json({code:400,message:'统计范围不正确'});
    try {
      const trends = await readDistributionTrends(req.user, req.query.range);
      return res.json({code:200,data:{periodLabel:trends.periodLabel,
        totalCommission:trends.totalCommission.current, activePromoters:trends.activePromoters.current,
        promotedOrders:trends.promotedOrders.current, invitedUsers:trends.invitedUsers.current, trends}});
    } catch (error) {
      return res.status(500).json({code:500,message:'获取分销统计失败'});
    }
  }
  const promoters=await readScopedPromoters(req.user),scope=commissionReadScope(req.user,'dc'),relation=relationReadScope(req.user,'dr');
  const orders=await get(`SELECT COUNT(DISTINCT dc.order_id) AS promoted_orders,COALESCE(SUM(commission_amount),0) AS generated_commission,COALESCE(SUM(order_amount),0) AS promoted_amount FROM distribution_orders dc WHERE status<>'refunded' AND ${scope.sql}`,scope.params);
  const relations=await get(`SELECT COUNT(*) AS invited_users FROM distribution_relationships dr WHERE ${relation.sql}`,relation.params);
  res.json({code:200,data:{totalCommission:promoters.reduce((sum,p)=>sum+Number(p.total_commission),0),promotersCount:promoters.length,
    activePromoters:promoters.filter(p=>p.status==='active' && Number(p.invitees_l1_count)>0).length,
    promotedOrders:Number(orders.promoted_orders),generatedCommission:Number(orders.generated_commission),promotedAmount:Number(orders.promoted_amount),invitedUsers:Number(relations.invited_users),trends:await readDistributionTrends(req.user)}});
});

app.get('/api/admin/distribution/commissions', authenticateToken, async (req, res) => {
  try {
    const scope=commissionReadScope(req.user,'do');
    const list = await query(
      `SELECT do.*, d.nickname as promoter_name,
              MAX(o.order_no) as order_no,
              MAX(do.buyer_name) as patient_name,
              GROUP_CONCAT(DISTINCT pr.name SEPARATOR '、') as product_names
       FROM distribution_orders do
       JOIN distributors d ON do.distributor_id = d.id
       LEFT JOIN orders o ON do.order_id = o.id
       LEFT JOIN order_items oi ON oi.order_id = o.id
       LEFT JOIN products pr ON oi.product_id = pr.id
       WHERE ${scope.sql}
       GROUP BY do.id
       ORDER BY do.created_at DESC
       LIMIT 20`,scope.params
    );
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取佣金流水失败' });
  }
});

// Workflow selectors expose only the fields needed by the owning menu.
app.get('/api/admin/products/options/categories', authenticateToken, async (req,res) => {
  res.json({code:200,data:await query('SELECT id,code,name FROM product_categories ORDER BY sort_order,id')});
});
app.get('/api/admin/content/options/categories', authenticateToken, async (req,res) => {
  res.json({code:200,data:await query('SELECT id,name FROM article_categories ORDER BY sort_order,id')});
});
app.get('/api/admin/members/options/doctors', authenticateToken, async (req,res) => {
  res.json({code:200,data:await query('SELECT d.id,d.name,d.title,u.id AS admin_user_id FROM doctors d LEFT JOIN admin_users u ON u.doctor_id=d.id ORDER BY d.id')});
});
app.get('/api/admin/after-sales/options/cases', authenticateToken, async (req,res) => {
  const scope=fulfillmentAccessScope(req.user), pagination=readPagination(req.query);
  const search=String(req.query.search||'').trim().slice(0,100);
  if(search) { scope.sql+=' AND (p.name LIKE ? OR o.order_no LIKE ?)'; scope.params.push('%'+search+'%','%'+search+'%'); }
  const from=' FROM fulfillment_cases c JOIN patients p ON p.id=c.patient_id JOIN orders o ON o.id=c.order_id WHERE '+scope.sql;
  const count=await get('SELECT COUNT(*) AS total'+from,scope.params);
  const data=await query('SELECT c.id,p.name AS patient_name,o.order_no'+from+` ORDER BY c.id DESC LIMIT ${pagination.pageSize} OFFSET ${pagination.offset}`,scope.params);
  res.json({code:200,data,pagination:{page:pagination.page,pageSize:pagination.pageSize,total:Number(count.total)}});
});

app.get('/api/admin/products', authenticateToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT p.id, p.name, p.category, pc.name AS category_name, p.image_url, p.price, p.description, p.stock, p.sales_count,
              p.is_distribution, p.commission_rate, p.commission_rate_level1, p.commission_rate_level2,
              p.backend_referral_enabled, p.backend_rate_x, p.backend_rate_y,
              p.status, p.deleted_at, p.created_at, p.original_price, p.gallery_urls
       FROM products p
       LEFT JOIN product_categories pc ON pc.code = p.category
       WHERE p.deleted_at IS NULL
       ORDER BY p.id DESC`
    );
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取商品列表失败' });
  }
});

app.get('/api/admin/product-categories', authenticateToken, async (req, res) => {
  try {
    const list = await query('SELECT * FROM product_categories ORDER BY sort_order ASC, id ASC');
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取商品分类失败' });
  }
});

function buildProductCategoryCode(name = '') {
  const normalized = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return normalized || 'category';
}

app.post('/api/admin/product-categories', authenticateToken, async (req, res) => {
  const name = String(req.body.name || '').trim();
  const sortOrder = Number(req.body.sort_order || 0);
  if (!name) {
    return res.status(400).json({ code: 400, message: '分类名称不能为空' });
  }
  try {
    let code = String(req.body.code || '').trim().toLowerCase();
    if (!code) {
      const baseCode = buildProductCategoryCode(name);
      code = baseCode;
      let suffix = 2;
      while (await get('SELECT id FROM product_categories WHERE code = ?', [code])) {
        code = `${baseCode}-${suffix}`;
        suffix += 1;
      }
    } else {
      const exists = await get('SELECT id FROM product_categories WHERE code = ?', [code]);
      if (exists) {
        return res.status(400).json({ code: 400, message: '分类标识已存在' });
      }
    }
    const result = await run(
      'INSERT INTO product_categories (code, name, sort_order) VALUES (?, ?, ?)',
      [code, name, sortOrder]
    );
    res.json({ code: 200, message: '添加商品分类成功', data: { id: result.id } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '添加商品分类失败' });
  }
});

app.put('/api/admin/product-categories/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const category = await get('SELECT * FROM product_categories WHERE id = ?', [id]);
    if (!category) {
      return res.status(404).json({ code: 404, message: '商品分类不存在' });
    }
    const nextName = req.body.name !== undefined ? String(req.body.name || '').trim() : category.name;
    const nextSortOrder = req.body.sort_order !== undefined ? Number(req.body.sort_order || 0) : Number(category.sort_order || 0);
    if (!nextName) {
      return res.status(400).json({ code: 400, message: '分类名称不能为空' });
    }
    await run('UPDATE product_categories SET name = ?, sort_order = ? WHERE id = ?', [nextName, nextSortOrder, id]);
    res.json({ code: 200, message: '更新商品分类成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '更新商品分类失败' });
  }
});

app.delete('/api/admin/product-categories/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const category = await get('SELECT * FROM product_categories WHERE id = ?', [id]);
    if (!category) {
      return res.status(404).json({ code: 404, message: '商品分类不存在' });
    }
    const productUsage = await get('SELECT COUNT(*) AS count FROM products WHERE category = ? AND deleted_at IS NULL', [category.code]);
    if (productUsage && Number(productUsage.count || 0) > 0) {
      return res.status(400).json({ code: 400, message: '该分类下仍有关联商品，无法删除' });
    }
    await run('DELETE FROM product_categories WHERE id = ?', [id]);
    res.json({ code: 200, message: '删除商品分类成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除商品分类失败' });
  }
});

app.post('/api/admin/products', authenticateToken, async (req, res) => {
  const validation = validateProduct({ stock: 0, ...req.body });
  if (validation) return res.status(400).json({ code: 400, message: validation });
  const {
    name, description, price, commission_rate, commission_rate_level1, commission_rate_level2,
    status, category, image_url, stock, is_distribution, original_price, gallery_urls
  } = req.body;
  if (!name || !price) {
    return res.status(400).json({ code: 400, message: '商品名称和价格为必填项' });
  }
  try {
    const normalizedCategory = String(category || 'service').trim().toLowerCase() === 'product'
      ? 'accessory'
      : String(category || 'service').trim().toLowerCase();
    const categoryExists = await get('SELECT id FROM product_categories WHERE code = ?', [normalizedCategory]);
    if (!categoryExists) {
      return res.status(400).json({ code: 400, message: '商品分类不存在' });
    }
    let galleryUrlsVal = '[]';
    if (gallery_urls !== undefined && gallery_urls !== null) {
      galleryUrlsVal = typeof gallery_urls === 'string' ? gallery_urls : JSON.stringify(gallery_urls);
    }
    const level1Rate = Number(commission_rate_level1 !== undefined ? commission_rate_level1 : commission_rate || 0);
    const level2Rate = Number(commission_rate_level2 || 0);
    const result = await run(
      `INSERT INTO products (name, category, image_url, price, description, stock, is_distribution, commission_rate, commission_rate_level1, commission_rate_level2, status, original_price, gallery_urls,backend_referral_enabled,backend_rate_x,backend_rate_y)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        normalizedCategory,
        image_url || '/static/products/default.png',
        Number(price),
        description || '',
        Number(stock || 0),
        is_distribution ? 1 : 0,
        level1Rate,
        level1Rate,
        level2Rate,
        ['on', 'admin_only', 'off'].includes(status) ? status : 'off',
        original_price ? Number(original_price) : null,
        galleryUrlsVal,
        req.body.backend_referral_enabled?1:0, Number(req.body.backend_rate_x||0), Number(req.body.backend_rate_y||0)
      ]
    );
    await logAdminAction(req.user.id, 'create_product', 'product', result.id, { name, is_distribution: !!is_distribution });
    res.json({ code: 200, message: '添加商品成功', data: { id: result.id } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '添加商品失败' });
  }
});

app.get('/api/admin/products/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const product = await get(`SELECT * FROM products WHERE id = ? AND deleted_at IS NULL`, [id]);
    if (!product) {
      return res.status(404).json({ code: 404, message: '商品不存在' });
    }
    res.json({ code: 200, data: product });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取商品详情失败' });
  }
});

app.put('/api/admin/products/batch-status', authenticateToken, async (req, res) => {
  const { ids, status } = req.body || {};
  const validStatuses = ['on', 'admin_only', 'off'];
  const normalizedIds = Array.isArray(ids)
    ? Array.from(new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)))
    : [];
  if (normalizedIds.length === 0) {
    return res.status(400).json({ code: 400, message: '请选择要修改的商品' });
  }
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ code: 400, message: '商品状态不合法' });
  }
  try {
    const placeholders = normalizedIds.map(() => '?').join(',');
    const result = await run(
      `UPDATE products SET status = ? WHERE id IN (${placeholders}) AND deleted_at IS NULL`,
      [status, ...normalizedIds]
    );
    res.json({ code: 200, message: '批量更新商品状态成功', data: { updatedCount: Number(result.changes || 0) } });
  } catch (error) {
    console.error('Batch update product status error:', error);
    res.status(500).json({ code: 500, message: '批量更新商品状态失败' });
  }
});

app.put('/api/admin/products/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    await transaction(async conn => {
      const [[product]] = await conn.execute('SELECT * FROM products WHERE id=? AND deleted_at IS NULL FOR UPDATE', [id]);
      if (!product) throw businessError('商品不存在', 404);
      const validation = validateProduct({ ...product, ...req.body,
        commission_rate_level1: req.body.commission_rate_level1 ?? req.body.commission_rate ?? product.commission_rate_level1 });
      if (validation) throw businessError(validation, 400);
      await conn.execute('UPDATE products SET backend_referral_enabled=?,backend_rate_x=?,backend_rate_y=? WHERE id=?',[req.body.backend_referral_enabled===undefined?product.backend_referral_enabled:(req.body.backend_referral_enabled?1:0),Number(req.body.backend_rate_x??product.backend_rate_x),Number(req.body.backend_rate_y??product.backend_rate_y),id]);
      if (req.body.stock !== undefined) {
        const expected = req.body.expected_stock;
        if (typeof expected !== 'number' || !Number.isSafeInteger(expected) || expected < 0) {
          throw businessError('修改库存前请重新加载商品库存', 400);
        }
        if (expected !== Number(product.stock)) throw businessError('库存已变动，请刷新并核对后重新修改', 409);
      }
      let nextCategory = product.category;
      if (req.body.category !== undefined) {
        nextCategory = String(req.body.category || '').trim().toLowerCase() || product.category;
        if (nextCategory === 'product') {
          nextCategory = 'accessory';
        }
        const [[categoryExists]] = await conn.execute('SELECT id FROM product_categories WHERE code = ?', [nextCategory]);
        if (!categoryExists) {
          throw businessError('商品分类不存在', 400);
        }
      }
      let galleryUrlsVal = product.gallery_urls;
      if (req.body.gallery_urls !== undefined) {
        galleryUrlsVal = req.body.gallery_urls === null ? '[]' : (typeof req.body.gallery_urls === 'string' ? req.body.gallery_urls : JSON.stringify(req.body.gallery_urls));
      } else if (galleryUrlsVal && typeof galleryUrlsVal !== 'string') {
        galleryUrlsVal = JSON.stringify(galleryUrlsVal);
      }
      if (!galleryUrlsVal) {
        galleryUrlsVal = '[]';
      }

      await conn.execute(
        `UPDATE products
         SET name = ?, category = ?, image_url = ?, price = ?, description = ?, stock = ?,
             is_distribution = ?, commission_rate = ?, commission_rate_level1 = ?, commission_rate_level2 = ?,
             status = ?, original_price = ?, gallery_urls = ?
         WHERE id = ?`,
        [
          req.body.name ?? product.name,
          nextCategory,
          req.body.image_url ?? product.image_url,
          req.body.price !== undefined ? Number(req.body.price) : product.price,
          req.body.description ?? product.description,
          req.body.stock !== undefined ? Number(req.body.stock) : product.stock,
          req.body.is_distribution !== undefined ? (req.body.is_distribution ? 1 : 0) : product.is_distribution,
          req.body.commission_rate_level1 !== undefined
            ? Number(req.body.commission_rate_level1)
            : (req.body.commission_rate !== undefined ? Number(req.body.commission_rate) : product.commission_rate),
          req.body.commission_rate_level1 !== undefined
            ? Number(req.body.commission_rate_level1)
            : (req.body.commission_rate !== undefined ? Number(req.body.commission_rate) : Number(product.commission_rate_level1 ?? product.commission_rate ?? 0)),
          req.body.commission_rate_level2 !== undefined
            ? Number(req.body.commission_rate_level2)
            : Number(product.commission_rate_level2 || 0),
          req.body.status ?? product.status,
          req.body.original_price !== undefined ? (req.body.original_price ? Number(req.body.original_price) : null) : product.original_price,
          galleryUrlsVal,
          id
        ]
      );
    });
    await logAdminAction(req.user.id, 'update_product', 'product', id, {
      status: req.body.status,
      is_distribution: req.body.is_distribution
    });
    res.json({ code: 200, message: '保存商品成功' });
  } catch (error) {
    const status = error.statusCode || 500;
    res.status(status).json({ code: status, message: status < 500 ? error.message : '保存商品失败' });
  }
});

app.delete('/api/admin/products/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const product = await get(`SELECT * FROM products WHERE id = ? AND deleted_at IS NULL`, [id]);
    if (!product) {
      return res.status(404).json({ code: 404, message: '商品不存在或已删除' });
    }

    await run(
      `UPDATE products
       SET deleted_at = CURRENT_TIMESTAMP,
           status = 'off',
           is_distribution = 0
       WHERE id = ? AND deleted_at IS NULL`,
      [id]
    );
    await logAdminAction(req.user.id, 'delete_product', 'product', id, { name: product.name });
    res.json({ code: 200, message: '商品已删除' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除商品失败' });
  }
});

app.get('/api/admin/distribution/products', authenticateToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT id, name, category, image_url, price, description, stock, sales_count,
              is_distribution, commission_rate, commission_rate_level1, commission_rate_level2, status, created_at
       FROM products
       WHERE is_distribution = 1 AND status = 'on' AND deleted_at IS NULL
       ORDER BY id DESC`
    );
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取推广商品失败' });
  }
});

app.get('/api/admin/distribution/withdraws', authenticateToken, async (req, res) => {
  try {
    const scope=withdrawalReadScope(req.user,'w');
    const list = await query(
      `SELECT w.*, t.state AS wechat_payout_state, t.out_bill_no AS wechat_out_bill_no,
              t.last_error AS wechat_last_error, COALESCE(d.nickname,u.nickname) AS nickname, COALESCE(d.contact_phone,u.phone) AS phone, d.nickname as promoter_name
       FROM withdraw_records w
       LEFT JOIN wechat_withdraw_transfers t ON t.withdraw_id=w.id
       LEFT JOIN users u ON w.user_id = u.id
       LEFT JOIN distributors d ON d.id=w.distributor_id OR (w.distributor_id IS NULL AND u.id = d.user_id)
       WHERE ${scope.sql} ORDER BY w.created_at DESC`,scope.params
    );
    res.json({
      code: 200,
      data: list.map(item => ({
        ...item,
        phone: decryptPII(item.phone),
        account_info: JSON.stringify(publicWithdrawAccount(item.account_info)),
        status: withdrawStatus(item.status)
      }))
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取提现审批列表失败' });
  }
});

function requireWithdrawalAdmin(req, res) {
  if (!hasAdminPermission(req.user, requiredAdminPermissions(req.method, req.route?.path, req.permissionContext || req))) {
    res.status(403).json({ code: 403, message: '没有此操作的权限' });
    return false;
  }
  return true;
}

app.put('/api/admin/distribution/withdraws/:id/status', authenticateToken, async (req, res) => {
  if (!requireWithdrawalAdmin(req, res)) return;
  const approve = req.body.approve ?? (req.body.status === 'approved' ? true : req.body.status === 'rejected' ? false : null);
  if (typeof approve !== 'boolean') return res.status(400).json({ code: 400, message: '审核状态无效' });
  const remark = String(req.body.remark || '').trim().slice(0, 500);
  if (!approve && !remark) return res.status(400).json({ code: 400, message: '请填写驳回原因' });
  try {
    const { reviewWithdrawal } = await import('../distribution-ledger.js');
    const record = await reviewWithdrawal(req.params.id, approve, remark, {
      canPay: hasAdminPermission(req.user, ['withdraw:paid']),
      scope: withdrawalReadScope(req.user, 'w')
    });
    const approvalMessage = record.wechatPayout ? '审核通过，等待微信零钱自动打款' : '审核通过，等待实际打款';
    res.json({ code: 200, message: approve ? approvalMessage : '已驳回并退回余额' });
    setImmediate(() => sendWechatSubscribeMessage({
      userId: record.user_id,
      event: 'withdraw_result',
      businessId: `withdraw_result:${req.params.id}:${approve ? 'approved' : 'rejected'}`,
      page: 'pages/distribution/withdraw-records/index',
      payload: {
        amount: `¥${(Number(record.amount || 0) / 100).toFixed(2)}`,
        status: approve ? '审核通过' : '已驳回',
        time: record.created_at ? formatShanghaiDateTime(new Date(record.created_at)) : '',
        remark: remark || (approve ? approvalMessage : '金额已退回余额')
      }
    }));
    await logAdminAction(req.user.id, approve ? 'approve_withdraw' : 'reject_withdraw', 'withdraw', req.params.id, { remark })
      .catch(error => console.warn('[Withdrawal Review] Audit log failed:', req.params.id, error.message || error));
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code === 500 ? '处理失败' : error.message });
  }
});

app.get('/api/admin/distribution/withdraws/:id/account', authenticateToken, async (req, res) => {
  if (!requireWithdrawalAdmin(req, res)) return;
  try {
    const scope=withdrawalReadScope(req.user,'w');
    const row = await get(`SELECT account_info FROM withdraw_records w WHERE id=? AND status='approved' AND ${scope.sql}`,[req.params.id,...scope.params]);
    if (!row) return res.status(404).json({ code: 404, message: '未找到待打款记录' });
    const account = JSON.parse(row.account_info);
    if (!account.accountNoEncrypted) return res.status(409).json({ code: 409, message: '历史记录未保存完整收款账号，请重新核实' });
    await logAdminAction(req.user.id, 'view_withdraw_account', 'withdraw', req.params.id, {});
    res.json({ code: 200, data: { bankName: account.bankName, accountName: account.accountName, accountNo: decryptPII(account.accountNoEncrypted) } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取收款账号失败' });
  }
});

app.put('/api/admin/distribution/withdraws/:id/paid', authenticateToken, async (req, res) => {
  if (!requireWithdrawalAdmin(req, res)) return;
  try {
    const { confirmWithdrawalPaid } = await import('../distribution-ledger.js');
    const record = await confirmWithdrawalPaid(req.params.id, req.body.reference);
    res.json({ code: 200, message: '已登记实际银行转账' });
    setImmediate(() => sendWechatSubscribeMessage({
      userId: record.user_id,
      event: 'withdraw_paid',
      businessId: `withdraw_paid:${req.params.id}`,
      page: 'pages/distribution/withdraw-records/index',
      payload: {
        amount: `¥${(Number(record.actual_amount || 0) / 100).toFixed(2)}`,
        status: '已到账',
        time: record.created_at ? formatShanghaiDateTime(new Date(record.created_at)) : '',
        remark: `转账流水：${String(req.body.reference || '').trim()}`
      }
    }));
    await logAdminAction(req.user.id, 'record_withdraw_payment', 'withdraw', req.params.id, { reference: req.body.reference })
      .catch(error => console.warn('[Withdrawal Payout] Audit log failed:', req.params.id, error.message || error));
  } catch (error) {
    const code = error.code === 'ER_DUP_ENTRY' ? 409 : error.statusCode || 500;
    res.status(code).json({ code, message: error.code === 'ER_DUP_ENTRY' ? '该转账流水号已使用' : code === 500 ? '登记失败' : error.message });
  }
});

app.get('/api/admin/distribution/withdraws/manual/candidates', authenticateToken, async (req, res) => {
  if (!requireWithdrawalAdmin(req, res)) return;
  try {
    await settleCommissions(null, null);
    const promoters = await readScopedPromoters(req.user);
    const candidates = promoters
      .filter(d => d.complete_wallet && d.status === 'active' && Number(d.available_commission || 0) > 0)
      .map(d => ({
        id: String(d.id),
        nickname: d.nickname || '推广员',
        source_type: d.source_type || 'mini_program',
        phone: formatAdminPhone(d.user_phone) || '',
        level: d.level || '',
        available_commission: Number(d.available_commission || 0),
        total_commission: Number(d.total_commission || 0),
        withdrawn_amount: Number(d.withdrawn_amount || 0)
      }));
    res.json({ code: 200, data: candidates });
  } catch (error) {
    console.error('Load manual withdraw candidates failed:', error);
    res.status(500).json({ code: 500, message: '获取可提现推广员列表失败' });
  }
});

app.post('/api/admin/distribution/withdraws/manual', authenticateToken, async (req, res) => {
  if (!requireWithdrawalAdmin(req, res)) return;
  const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
  const mode = req.body?.mode === 'paid' ? 'paid' : 'pending';
  const remark = String(req.body?.remark || '').trim().slice(0, 500) || (mode === 'paid' ? '官方手动提现（直接通过并打款）' : '官方手动提现（待审核）');

  if (!rawItems.length) {
    return res.status(400).json({ code: 400, message: '请至少选择一位推广员' });
  }
  if (mode === 'paid' && !hasAdminPermission(req.user, ['withdraw:paid'])) {
    return res.status(403).json({ code: 403, message: '直接通过并打款需要打款权限' });
  }

  const seenIds = new Set();
  const normalizedItems = [];
  for (const item of rawItems) {
    const distributorId = Number(item?.distributorId);
    const amount = Number(item?.amount);
    if (!Number.isInteger(distributorId) || distributorId <= 0) {
      return res.status(400).json({ code: 400, message: '推广员参数无效' });
    }
    if (seenIds.has(distributorId)) {
      return res.status(400).json({ code: 400, message: '存在重复选择的推广员' });
    }
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      return res.status(400).json({ code: 400, message: '提现金额必须大于 0' });
    }
    seenIds.add(distributorId);
    normalizedItems.push({ distributorId, amount });
  }

  try {
    await settleCommissions(null, null);
    const walletScope = wholeWalletScope(req.user, 'd');
    const summary = await transaction(async (conn) => {
      const createdIds = [];
      let totalAmount = 0;
      const batchStamp = Date.now();
      for (const { distributorId, amount } of normalizedItems) {
        const [[distributor]] = await conn.execute(
          `SELECT * FROM distributors d WHERE d.id = ? AND ${walletScope.sql} FOR UPDATE`,
          [distributorId, ...walletScope.params]
        );
        if (!distributor) {
          throw businessError(`推广员 #${distributorId} 不存在或无权操作`, 404);
        }
        const ledger = await readCommissionLedger(conn, distributor.id, distributor.user_id || null);
        if (
          Number(distributor.total_commission) !== ledger.total ||
          Number(distributor.available_commission) !== ledger.available ||
          Number(distributor.withdrawn_amount) !== ledger.withdrawn
        ) {
          throw businessError(`推广员「${distributor.nickname || distributor.id}」佣金账务待核对，暂不可手动提现`, 409);
        }
        if (amount > ledger.available) {
          throw businessError(`推广员「${distributor.nickname || distributor.id}」可提现余额不足`, 400);
        }

        const accountInfo = JSON.stringify({
          method: 'manual',
          methodLabel: '官方手动提现',
          label: '官方手动提现',
          operatorId: req.user.id,
          remark
        });

        let insertResult;
        if (mode === 'paid') {
          const payoutRef = `MANUAL_${batchStamp}_${distributor.id}`;
          [insertResult] = await conn.execute(
            `INSERT INTO withdraw_records (user_id, distributor_id, amount, fee, actual_amount, status, account_info, remark, payout_reference, reviewed_at, completed_at)
             VALUES (?, ?, ?, 0, ?, 'paid', ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
            [distributor.user_id || null, distributor.id, amount, amount, accountInfo, remark, payoutRef]
          );
          await conn.execute(
            'UPDATE distributors SET available_commission = available_commission - ?, withdrawn_amount = withdrawn_amount + ? WHERE id = ?',
            [amount, amount, distributor.id]
          );
        } else {
          [insertResult] = await conn.execute(
            `INSERT INTO withdraw_records (user_id, distributor_id, amount, fee, actual_amount, status, account_info, remark)
             VALUES (?, ?, ?, 0, ?, 'pending', ?, ?)`,
            [distributor.user_id || null, distributor.id, amount, amount, accountInfo, remark]
          );
          await conn.execute(
            'UPDATE distributors SET available_commission = available_commission - ? WHERE id = ?',
            [amount, distributor.id]
          );
        }
        createdIds.push(insertResult.insertId);
        totalAmount += amount;
      }
      return { count: createdIds.length, totalAmount, mode, recordIds: createdIds };
    });

    await logAdminAction(req.user.id, 'manual_batch_withdraw', 'withdraw', null, summary)
      .catch(error => console.warn('[Manual Batch Withdraw] Audit log failed:', error.message || error));

    res.json({
      code: 200,
      message: mode === 'paid'
        ? `已完成 ${summary.count} 位推广员的手动提现并直接通过打款`
        : `已为 ${summary.count} 位推广员提交手动提现（待审核）`,
      data: summary
    });
  } catch (error) {
    const code = error.statusCode || 500;
    res.status(code).json({ code, message: code === 500 ? '手动提现失败' : error.message });
  }
});

// Leaderboard
app.get('/api/admin/distribution/leaderboard', authenticateToken, async (req,res) => {
  const list=(await readScopedPromoters(req.user)).sort((a,b)=>b.total_commission-a.total_commission || Number(a.id)-Number(b.id)).slice(0,5)
    .map(d=>({id:d.id,nickname:d.nickname,avatar_url:d.avatar_url,level:d.level,total_commission:d.total_commission,total_orders:Number(d.total_orders || 0),invites:Number(d.invitees_l1_count)+Number(d.invitees_l2_count)}));
  res.json({code:200,data:list});
});

// ----------------------------------------
// 9. CONTENT MANAGEMENT
// ----------------------------------------
app.post('/api/admin/uploads/images', authenticateToken, async (req, res) => {
  const { fileName, mimeType, fileData, context } = req.body || {};
  const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp'];
  if (!fileData || !mimeType || !allowedMimeTypes.includes(mimeType)) {
    return res.status(400).json({ code: 400, message: '仅支持 JPG、PNG、WEBP 图片' });
  }

  try {
    const buffer = Buffer.from(String(fileData).replace(/^data:image\/\w+;base64,/, ''), 'base64');
    if (!buffer.length || buffer.length > 2 * 1024 * 1024) {
      return res.status(400).json({ code: 400, message: '图片大小不能超过 2MB' });
    }

    const extByMime = {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp'
    };
    const safeContext = String(context || 'common').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'common';
    const safeBaseName = path.basename(fileName || 'image').replace(/[^a-z0-9._-]/gi, '_');
    const ext = extByMime[mimeType] || path.extname(safeBaseName) || '.jpg';
    const uploadDir = path.resolve('./uploads/admin/images', safeContext);
    fs.mkdirSync(uploadDir, { recursive: true });
    const storedName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    const storedPath = path.join(uploadDir, storedName);
    fs.writeFileSync(storedPath, buffer);

    const urlPath = `/uploads/admin/images/${safeContext}/${storedName}`;
    res.json({
      code: 200,
      message: '上传成功',
      data: {
        url: `${buildRequestOrigin(req)}${urlPath}`,
        path: urlPath,
        name: safeBaseName,
        size: buffer.length
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '上传图片失败' });
  }
});

app.post('/api/admin/uploads/files', authenticateToken, async (req, res) => {
  const { fileName, mimeType, fileData, context } = req.body || {};
  const allowedMimeTypes = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];
  if (!fileData || !mimeType || !allowedMimeTypes.includes(mimeType)) {
    return res.status(400).json({ code: 400, message: '仅支持 JPG、PNG、WEBP、PDF 文件' });
  }

  try {
    const buffer = Buffer.from(String(fileData).replace(/^data:[^;]+;base64,/, ''), 'base64');
    if (!buffer.length || buffer.length > 10 * 1024 * 1024) {
      return res.status(400).json({ code: 400, message: '附件大小不能超过 10MB' });
    }

    const extByMime = {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
      'application/pdf': '.pdf'
    };
    const safeContext = String(context || 'common').replace(/[^a-z0-9_-]/gi, '').toLowerCase() || 'common';
    const safeBaseName = path.basename(fileName || 'file').replace(/[^a-z0-9._-]/gi, '_');
    const ext = extByMime[mimeType] || path.extname(safeBaseName) || '.dat';
    const uploadDir = path.resolve('./uploads/admin/files', safeContext);
    fs.mkdirSync(uploadDir, { recursive: true });
    const storedName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}${ext}`;
    const storedPath = path.join(uploadDir, storedName);
    fs.writeFileSync(storedPath, buffer);

    const urlPath = `/uploads/admin/files/${safeContext}/${storedName}`;
    await registerPrivateUpload(urlPath, req.user);
    res.json({
      code: 200,
      message: '上传成功',
      data: {
        url: `${buildRequestOrigin(req)}${urlPath}`,
        path: urlPath,
        name: safeBaseName,
        size: buffer.length,
        mimeType
      }
    });
  } catch (error) {
    console.error('Upload file failed:', error);
    res.status(500).json({ code: 500, message: '上传附件失败' });
  }
});

// Banners (小程序首页轮播)
app.get('/api/admin/content/banners', authenticateToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT id, title, preview_text, preview_color, link_url, validity, status, sort_order, created_at, updated_at
       FROM content_banners
       ORDER BY sort_order ASC, id ASC`
    );
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取轮播图失败' });
  }
});

app.post('/api/admin/content/banners', authenticateToken, async (req, res) => {
  const { title, preview_text, preview_color, link_url, validity, status, sort_order } = req.body;
  if (!title || !preview_text) {
    return res.status(400).json({ code: 400, message: '标题和预览文字为必填项' });
  }

  try {
    const maxSort = await get(`SELECT COALESCE(MAX(sort_order), 0) as max_sort FROM content_banners`);
    const result = await run(
      `INSERT INTO content_banners (title, preview_text, preview_color, link_url, validity, status, sort_order)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        title,
        preview_text,
        preview_color || 'linear-gradient(135deg, #1A3580, #3B6BF5)',
        link_url || '',
        validity || '长期',
        ['active', 'inactive', 'expired'].includes(status) ? status : 'active',
        Number.isInteger(Number(sort_order)) ? Number(sort_order) : Number(maxSort?.max_sort || 0) + 1
      ]
    );
    await logAdminAction(req.user.id, 'create_banner', 'content_banner', result.id, { title, status });
    res.json({ code: 200, message: '新增轮播图成功', data: { id: result.id } });
  } catch (error) {
    res.status(500).json({ code: 500, message: '新增轮播图失败' });
  }
});

app.put('/api/admin/content/banners/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const existing = await get(`SELECT * FROM content_banners WHERE id = ?`, [id]);
  if (!existing) {
    return res.status(404).json({ code: 404, message: '轮播图不存在' });
  }

  const nextStatus = req.body.status ?? existing.status;
  if (!['active', 'inactive', 'expired'].includes(nextStatus)) {
    return res.status(400).json({ code: 400, message: '轮播图状态不合法' });
  }

  try {
    await run(
      `UPDATE content_banners
       SET title = ?, preview_text = ?, preview_color = ?, link_url = ?, validity = ?, status = ?, sort_order = ?
       WHERE id = ?`,
      [
        req.body.title ?? existing.title,
        req.body.preview_text ?? existing.preview_text,
        req.body.preview_color ?? existing.preview_color,
        req.body.link_url ?? existing.link_url,
        req.body.validity ?? existing.validity,
        nextStatus,
        Number.isInteger(Number(req.body.sort_order)) ? Number(req.body.sort_order) : existing.sort_order,
        id
      ]
    );
    await logAdminAction(req.user.id, 'update_banner', 'content_banner', id, { title: req.body.title, status: nextStatus });
    res.json({ code: 200, message: '保存轮播图成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '保存轮播图失败' });
  }
});

app.delete('/api/admin/content/banners/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    await run(`DELETE FROM content_banners WHERE id = ?`, [id]);
    await logAdminAction(req.user.id, 'delete_banner', 'content_banner', id, {});
    res.json({ code: 200, message: '删除轮播图成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除轮播图失败' });
  }
});

// Live Rooms (直播管理)
app.get('/api/admin/content/live-rooms', authenticateToken, async (req, res) => {
  try {
    const list = await query(`SELECT * FROM live_rooms ORDER BY id DESC`);
    for (const room of list) {
      try {
        room.product_ids = typeof room.product_ids === 'string' ? JSON.parse(room.product_ids) : room.product_ids;
      } catch (e) {
        room.product_ids = [];
      }
    }
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取直播列表失败' });
  }
});

app.post('/api/admin/content/live-rooms', authenticateToken, async (req, res) => {
  const {
    title,
    cover_url,
    wechat_room_id,
    wechat_anchor_wechat,
    wechat_cover_media_id,
    wechat_share_media_id,
    anchor_name,
    status,
    start_time,
    end_time,
    replay_url,
    product_ids
  } = req.body;
  try {
    let nextWechatRoomId = wechat_room_id ? String(wechat_room_id) : '';
    let nextCoverMediaId = wechat_cover_media_id || '';
    let nextShareMediaId = wechat_share_media_id || '';
    const nextEndTime = end_time || formatShanghaiDateTime(new Date(new Date(start_time).getTime() + 2 * 60 * 60 * 1000));

    if (!nextWechatRoomId) {
      const createdRoom = await createWechatLiveRoom({
        title,
        cover_url,
        wechat_cover_media_id,
        wechat_share_media_id,
        anchor_name,
        wechat_anchor_wechat,
        start_time,
        end_time: nextEndTime
      });
      nextWechatRoomId = createdRoom.roomId;
      nextCoverMediaId = createdRoom.coverMediaId;
      nextShareMediaId = createdRoom.shareMediaId;
    }

    const result = await run(
      `INSERT INTO live_rooms (title, cover_url, wechat_room_id, wechat_anchor_wechat, wechat_cover_media_id, wechat_share_media_id, anchor_name, status, start_time, end_time, replay_url, product_ids, anchor_avatar)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        title,
        cover_url || '/static/demo/store-3.jpg',
        nextWechatRoomId || null,
        wechat_anchor_wechat || null,
        nextCoverMediaId || null,
        nextShareMediaId || null,
        anchor_name,
        status || 'upcoming',
        start_time,
        nextEndTime,
        replay_url || '',
        JSON.stringify(product_ids || []),
        '/static/demo/doctor-1.jpg'
      ]
    );
    res.json({ code: 200, message: '添加直播成功', data: { id: result.id, wechat_room_id: nextWechatRoomId } });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '添加失败' });
  }
});

app.put('/api/admin/content/live-rooms/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const {
    title,
    cover_url,
    wechat_room_id,
    wechat_anchor_wechat,
    wechat_cover_media_id,
    wechat_share_media_id,
    anchor_name,
    status,
    start_time,
    replay_url,
    product_ids,
    end_time
  } = req.body;
  try {
    await run(
      `UPDATE live_rooms 
       SET title = ?, cover_url = ?, wechat_room_id = ?, wechat_anchor_wechat = ?, wechat_cover_media_id = ?, wechat_share_media_id = ?, anchor_name = ?, status = ?, start_time = ?, end_time = ?, replay_url = ?, product_ids = ?
       WHERE id = ?`,
      [
        title,
        cover_url,
        wechat_room_id ? String(wechat_room_id) : null,
        wechat_anchor_wechat || null,
        wechat_cover_media_id || null,
        wechat_share_media_id || null,
        anchor_name,
        status,
        start_time,
        end_time || null,
        replay_url || '',
        JSON.stringify(product_ids || []),
        id
      ]
    );
    res.json({ code: 200, message: '编辑成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '编辑失败' });
  }
});

app.post('/api/admin/content/live-rooms/:id/sync-wechat', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const room = await get(`SELECT * FROM live_rooms WHERE id = ?`, [id]);
    if (!room) {
      return res.status(404).json({ code: 404, message: '直播不存在' });
    }
    if (!room.wechat_room_id) {
      return res.status(400).json({ code: 400, message: '请先配置微信直播间ID' });
    }

    const official = await fetchWechatLiveRoom(room.wechat_room_id);
    await run(
      `UPDATE live_rooms
       SET title = ?, cover_url = ?, anchor_name = ?, status = ?, start_time = ?, end_time = ?
       WHERE id = ?`,
      [
        official.title || room.title,
        official.coverUrl || room.cover_url,
        official.anchorName || room.anchor_name,
        official.status || room.status,
        official.startTime || room.start_time,
        official.endTime || room.end_time || null,
        id
      ]
    );

    res.json({
      code: 200,
      message: '已同步微信直播间信息',
      data: {
        room_id: room.wechat_room_id,
        live_status: official.raw?.live_status ?? null
      }
    });
  } catch (error) {
    res.status(error.statusCode || 500).json({
      code: error.statusCode || 500,
      message: error.message || '同步微信直播间失败'
    });
  }
});

app.delete('/api/admin/content/live-rooms/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    await run(`DELETE FROM live_rooms WHERE id = ?`, [id]);
    res.json({ code: 200, message: '删除成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除失败' });
  }
});

// Articles (健康科普)
installCommunityReportRoutes(app, authenticateToken);

async function resolveRelatedDoctor(relatedDoctorIdInput, relatedDoctorNameInput) {
  if (relatedDoctorIdInput !== undefined) {
    if (relatedDoctorIdInput === null || relatedDoctorIdInput === '' || Number(relatedDoctorIdInput) === 0) {
      return { id: null, name: null };
    }
    const doctorId = Number(relatedDoctorIdInput);
    if (!Number.isInteger(doctorId) || doctorId <= 0) {
      throw Object.assign(new Error('关联医生参数不合法'), { statusCode: 400 });
    }
    const doctor = await get('SELECT id, name, title FROM doctors WHERE id = ?', [doctorId]);
    if (!doctor) {
      throw Object.assign(new Error('关联医生不存在'), { statusCode: 400 });
    }
    const displayName = doctor.title ? `${doctor.name} ${doctor.title}` : doctor.name;
    return { id: doctor.id, name: displayName };
  }
  const normalizedName = String(relatedDoctorNameInput || '').trim();
  if (!normalizedName) {
    return { id: null, name: null };
  }
  const matched = await get(
    `SELECT id, name, title FROM doctors
     WHERE TRIM(name) = ?
        OR TRIM(CONCAT_WS(' ', NULLIF(TRIM(name), ''), NULLIF(TRIM(title), ''))) = ?
     LIMIT 1`,
    [normalizedName, normalizedName]
  );
  if (matched) {
    return { id: matched.id, name: matched.title ? `${matched.name} ${matched.title}` : matched.name };
  }
  return { id: null, name: normalizedName };
}

app.get('/api/admin/content/articles', authenticateToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT p.id, p.title, p.summary, p.content, p.cover_url, p.tags,
              p.related_product_name, p.related_doctor_name, p.related_doctor_id, p.publish_at, p.sort_weight,
              p.views_count, p.likes_count, p.comments_count, p.is_top, p.status, p.created_at,
              CASE WHEN p.user_role='admin' THEN '兴康明诊所' ELSE u.nickname END AS nickname, u.phone
       FROM community_posts p
       LEFT JOIN users u ON p.user_id = u.id
       WHERE p.status <> 'deleted'
       ORDER BY p.is_top DESC, p.sort_weight DESC, COALESCE(p.publish_at, p.created_at) DESC, p.id DESC
       LIMIT 500`
    );
    res.json({ code: 200, data: list.map(row => ({ ...row, phone: formatAdminPhone(row.phone) })) });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取内容列表失败' });
  }
});

app.get('/api/admin/content/article-authors', authenticateToken, async (req, res) => {
  const search = String(req.query.search || '').trim().slice(0, 100);
  const users = await query("SELECT id,nickname FROM users WHERE openid <> 'editorial:xkm:community-official' AND nickname LIKE ? ORDER BY id DESC LIMIT 50", ['%' + search + '%']);
  res.json({ code: 200, data: users });
});

app.get('/api/admin/content/articles/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const post = await get(`SELECT p.*,u.nickname AS author_name FROM community_posts p LEFT JOIN users u ON u.id=p.user_id WHERE p.id = ?`, [id]);
    if (!post) {
      return res.status(404).json({ code: 404, message: '文章不存在' });
    }
    res.json({ code: 200, data: post });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取文章详情失败' });
  }
});

app.post('/api/admin/content/articles', authenticateToken, async (req, res) => {
  const {
    title,
    summary,
    content,
    cover_url,
    tags = [],
    related_product_name,
    related_doctor_name,
    related_doctor_id,
    publish_at,
    sort_weight,
    status = 'draft'
  } = req.body;
  if (!title || !content) {
    return res.status(400).json({ code: 400, message: '文章标题和正文为必填项' });
  }
  if (!['draft', 'pending', 'approved', 'rejected'].includes(status)) {
    return res.status(400).json({ code: 400, message: '文章状态不合法' });
  }

  try {
    const author = await resolveArticlePublisher(req.body.author_id, { get, run });
    const normalizedTags = Array.isArray(tags)
      ? tags.map((item) => String(item || '').trim()).filter(Boolean)
      : [];
    const normalizedSummary = String(summary || '').trim() || null;
    const normalizedRelatedProduct = String(related_product_name || '').trim() || null;
    const resolvedDoctor = await resolveRelatedDoctor(related_doctor_id, related_doctor_name);
    const normalizedPublishAt = publish_at ? new Date(publish_at) : null;
    const publishAtValue = normalizedPublishAt && !Number.isNaN(normalizedPublishAt.getTime())
      ? normalizedPublishAt
      : (status === 'approved' ? new Date() : null);
    const normalizedSortWeight = Number.isFinite(Number(sort_weight))
      ? Number(sort_weight)
      : 100;
    const result = await run(
      `INSERT INTO community_posts (
        user_id, user_role, title, summary, content, cover_url, tags,
        related_product_name, related_doctor_name, related_doctor_id, publish_at, sort_weight, status
      )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        author.id,
        author.role,
        String(title).trim(),
        normalizedSummary,
        String(content).trim(),
        cover_url || null,
        JSON.stringify(normalizedTags),
        normalizedRelatedProduct,
        resolvedDoctor.name,
        resolvedDoctor.id,
        publishAtValue,
        normalizedSortWeight,
        status
      ]
    );
    await logAdminAction(req.user.id, 'create_article', 'community_post', result.id, {
      title,
      status,
      sort_weight: normalizedSortWeight
    });
    res.json({ code: 200, message: '保存文章成功', data: { id: result.id } });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '保存文章失败' });
  }
});

app.put('/api/admin/content/articles/batch-status', authenticateToken, async (req, res) => {
  const { ids, status, reject_reason } = req.body || {};
  const validStatuses = ['draft', 'pending', 'approved', 'rejected'];
  const normalizedIds = Array.isArray(ids)
    ? Array.from(new Set(ids.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0)))
    : [];
  if (normalizedIds.length === 0) {
    return res.status(400).json({ code: 400, message: '请选择要修改的文章' });
  }
  if (!validStatuses.includes(status)) {
    return res.status(400).json({ code: 400, message: '文章状态不合法' });
  }
  try {
    const placeholders = normalizedIds.map(() => '?').join(',');
    let result;
    if (status === 'approved') {
      result = await run(
        `UPDATE community_posts
         SET status = ?, publish_at = COALESCE(publish_at, NOW())
         WHERE id IN (${placeholders}) AND status <> 'deleted'`,
        [status, ...normalizedIds]
      );
    } else if (status === 'rejected') {
      const reason = typeof reject_reason === 'string' && reject_reason.trim() ? reject_reason.trim().slice(0, 500) : '后台批量下架';
      result = await run(
        `UPDATE community_posts
         SET status = ?, reject_reason = COALESCE(NULLIF(reject_reason, ''), ?)
         WHERE id IN (${placeholders}) AND status <> 'deleted'`,
        [status, reason, ...normalizedIds]
      );
    } else {
      result = await run(
        `UPDATE community_posts
         SET status = ?
         WHERE id IN (${placeholders}) AND status <> 'deleted'`,
        [status, ...normalizedIds]
      );
    }
    res.json({ code: 200, message: '批量更新文章状态成功', data: { updatedCount: Number(result.changes || 0) } });
  } catch (error) {
    console.error('Batch update article status error:', error);
    res.status(500).json({ code: 500, message: '批量更新文章状态失败' });
  }
});

app.put('/api/admin/content/articles/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const {
    title,
    summary,
    content,
    cover_url,
    tags,
    related_product_name,
    related_doctor_name,
    related_doctor_id,
    publish_at,
    sort_weight,
    status,
    is_top
  } = req.body;
  const post = await get(`SELECT * FROM community_posts WHERE id = ?`, [id]);
  if (!post) {
    return res.status(404).json({ code: 404, message: '内容不存在' });
  }
  if (status && !['draft', 'pending', 'approved', 'rejected'].includes(status)) {
    return res.status(400).json({ code: 400, message: '内容状态不合法' });
  }
  if (status === 'rejected' && post.status !== 'rejected' && (typeof req.body.reject_reason !== 'string' || !req.body.reject_reason.trim() || req.body.reject_reason.trim().length > 500)) {
    return res.status(400).json({ code: 400, message: '请填写拒绝原因（最多500字）' });
  }

  try {
    const hasField = (key) => Object.prototype.hasOwnProperty.call(req.body, key);
    const publisher = hasField('author_id')
      ? await resolveArticlePublisher(req.body.author_id, { get, run })
      : { id: post.user_id, role: post.user_role };
    if (publisher.role !== 'admin' && Number(publisher.id) === Number(post.user_id) && post.user_role !== 'admin') publisher.role = post.user_role;
    const normalizedTags = Array.isArray(tags)
      ? tags.map((item) => String(item || '').trim()).filter(Boolean)
      : null;
    const normalizedPublishAt = publish_at ? new Date(publish_at) : null;
    const requestedStatus = hasField('status') ? (status ?? post.status) : post.status;
    const publishAtValue = !hasField('publish_at')
      ? (requestedStatus === 'approved' && !post.publish_at ? new Date() : post.publish_at)
      : publish_at === ''
        ? null
        : normalizedPublishAt && !Number.isNaN(normalizedPublishAt.getTime())
          ? normalizedPublishAt
          : post.publish_at;
    const resolvedTitle = hasField('title') ? (title ?? '') : post.title;
    const resolvedSummary = hasField('summary')
      ? (String(summary || '').trim() || null)
      : (post.summary || null);
    const resolvedContent = hasField('content') ? (content ?? '') : post.content;
    const resolvedCoverUrl = hasField('cover_url') ? (cover_url || null) : (post.cover_url || null);
    const resolvedTags = hasField('tags')
      ? JSON.stringify(normalizedTags || [])
      : post.tags;
    const resolvedRelatedProduct = hasField('related_product_name')
      ? (String(related_product_name || '').trim() || null)
      : (post.related_product_name || null);
    const resolvedDoctor = (hasField('related_doctor_id') || hasField('related_doctor_name'))
      ? await resolveRelatedDoctor(
          hasField('related_doctor_id') ? related_doctor_id : undefined,
          hasField('related_doctor_name') ? related_doctor_name : undefined
        )
      : { id: post.related_doctor_id ?? null, name: post.related_doctor_name || null };
    const resolvedSortWeight = hasField('sort_weight')
      ? (Number.isFinite(Number(sort_weight)) ? Number(sort_weight) : 100)
      : Number(post.sort_weight ?? 100);
    const resolvedStatus = requestedStatus;
    const resolvedIsTop = typeof is_top === 'boolean' ? (is_top ? 1 : 0) : post.is_top;
    await transaction(async conn => {
      await conn.execute(
      `UPDATE community_posts
       SET title = ?,
           summary = ?,
           content = ?,
           cover_url = ?,
           tags = ?,
           related_product_name = ?,
           related_doctor_name = ?,
           related_doctor_id = ?,
           publish_at = ?,
           sort_weight = ?,
           status = ?,
           is_top = ?,
           user_id = ?,
           user_role = ?
       WHERE id = ?`,
      [
        resolvedTitle,
        resolvedSummary,
        resolvedContent,
        resolvedCoverUrl,
        resolvedTags,
        resolvedRelatedProduct,
        resolvedDoctor.name,
        resolvedDoctor.id,
        publishAtValue,
        resolvedSortWeight,
        resolvedStatus,
        resolvedIsTop,
        publisher.id,
        publisher.role,
        id
      ]
    );
      const reason = typeof req.body.reject_reason === 'string' ? req.body.reject_reason.trim().slice(0,500) : '';
      const savedReason = ['rejected','draft'].includes(resolvedStatus) ? (reason || post.reject_reason || '内容暂不符合社区发布要求，请修改后重新提交审核') : null;
      await conn.execute('UPDATE community_posts SET reject_reason=? WHERE id=?', [savedReason,id]);
      if (post.status !== resolvedStatus || (reason && reason !== post.reject_reason)) await notifyBusiness(conn, 'post', id, 'moderation', {revision:resolvedStatus+':'+(savedReason || ''),reason:savedReason});
    });
    await logAdminAction(req.user.id, 'update_article', 'community_post', id, {
      title,
      status,
      is_top,
      sort_weight
    });
    res.json({ code: 200, message: '更新内容成功' });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '更新内容失败' });
  }
});

app.delete('/api/admin/content/articles/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    await transaction(async conn => {
      const [[post]] = await conn.execute('SELECT id,title,user_id,user_role,status FROM community_posts WHERE id=? FOR UPDATE',[id]);
      if (!post || post.status === 'deleted') return;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0,500) : '';
      if (post.user_id && post.user_role !== 'admin') {
        await writeNotification(conn,{userId:post.user_id,type:'community',businessType:'post',businessId:post.id,event:'moderation_removed',onceKey:String(post.id),title:'帖子已移除',content:`《${post.title}》已由平台移除。${reason ? '原因：'+reason+'。' : '如需了解详情，请联系客服。'}`});
      }
      await conn.execute(
        "UPDATE community_posts SET status='deleted',is_top=0,delete_reason=?,deleted_by='admin',deleted_at=NOW() WHERE id=?",
        [reason || '内容不符合社区规范，已由平台移除', id]
      );
    });
    await logAdminAction(req.user.id, 'delete_article', 'community_post', id, {});
    res.json({ code: 200, message: '删除内容成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除内容失败' });
  }
});

const decodeCommentText = value => String(value || '')
  .replace(/&lt;/g, '<')
  .replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"')
  .replace(/&#0?39;|&apos;/g, "'")
  .replace(/&amp;/g, '&');

// Article Comments (文章评论管理)
app.get('/api/admin/content/articles/:id/comments', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const post = await get("SELECT id, title FROM community_posts WHERE id = ? AND status <> 'deleted'", [id]);
    if (!post) {
      return res.status(404).json({ code: 404, message: '文章不存在' });
    }
    const rows = await query(
      `SELECT c.id, c.post_id, c.user_id, c.parent_id, c.content, c.likes_count, c.status,
              c.delete_reason, c.deleted_by, c.created_at,
              u.nickname AS author_name, u.phone AS author_phone,
              parent_author.nickname AS parent_author_name
       FROM post_comments c
       LEFT JOIN users u ON u.id = c.user_id
       LEFT JOIN post_comments parent ON parent.id = c.parent_id
       LEFT JOIN users parent_author ON parent_author.id = parent.user_id
       WHERE c.post_id = ?
       ORDER BY c.created_at DESC, c.id DESC`,
      [id]
    );
    const list = rows.map(row => ({
      id: row.id,
      post_id: row.post_id,
      user_id: row.user_id,
      parent_id: row.parent_id || null,
      author_name: row.author_name || '用户',
      author_phone: row.author_phone ? maskPhone(decryptPII(row.author_phone)) : '',
      parent_author_name: row.parent_author_name || '',
      content: decodeCommentText(row.content),
      likes_count: Number(row.likes_count || 0),
      status: row.status || 'approved',
      delete_reason: row.delete_reason || '',
      deleted_by: row.deleted_by || '',
      created_at: row.created_at
    }));
    res.json({
      code: 200,
      data: {
        article: { id: post.id, title: post.title },
        list
      }
    });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取评论列表失败' });
  }
});

app.put('/api/admin/content/comments/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const hasContent = Object.prototype.hasOwnProperty.call(req.body || {}, 'content');
  const hasStatus = Object.prototype.hasOwnProperty.call(req.body || {}, 'status');
  if (!hasContent && !hasStatus) {
    return res.status(400).json({ code: 400, message: '请提供需要修改的评论内容或状态' });
  }
  const rawContent = hasContent ? req.body.content : undefined;
  if (hasContent && (typeof rawContent !== 'string' || !rawContent.trim() || rawContent.trim().length > 1000)) {
    return res.status(400).json({ code: 400, message: '评论内容不能为空且最多1000字' });
  }
  const requestedStatus = hasStatus ? req.body.status : undefined;
  if (hasStatus && !['approved', 'pending', 'rejected'].includes(requestedStatus)) {
    return res.status(400).json({ code: 400, message: '评论状态不合法' });
  }

  try {
    const updated = await transaction(async conn => {
      const [[comment]] = await conn.execute('SELECT id, post_id, content, status FROM post_comments WHERE id = ? FOR UPDATE', [id]);
      if (!comment) return null;
      const nextContent = hasContent ? escapeHtml(rawContent.trim()) : comment.content;
      const nextStatus = hasStatus ? requestedStatus : comment.status;
      await conn.execute(
        `UPDATE post_comments
         SET content = ?, status = ?,
             delete_reason = CASE WHEN ? <> 'deleted' THEN NULL ELSE delete_reason END,
             deleted_by = CASE WHEN ? <> 'deleted' THEN NULL ELSE deleted_by END,
             deleted_at = CASE WHEN ? <> 'deleted' THEN NULL ELSE deleted_at END
         WHERE id = ?`,
        [nextContent, nextStatus, nextStatus, nextStatus, nextStatus, comment.id]
      );
      if (comment.status !== nextStatus) {
        if (comment.status !== 'approved' && nextStatus === 'approved') {
          await conn.execute('UPDATE community_posts SET comments_count = comments_count + 1 WHERE id = ?', [comment.post_id]);
        } else if (comment.status === 'approved' && nextStatus !== 'approved') {
          await conn.execute('UPDATE community_posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = ?', [comment.post_id]);
        }
      }
      return { id: comment.id, post_id: comment.post_id, content: decodeCommentText(nextContent), status: nextStatus };
    });
    if (!updated) {
      return res.status(404).json({ code: 404, message: '评论不存在' });
    }
    await logAdminAction(req.user.id, 'update_comment', 'post_comment', id, { status: updated.status });
    res.json({ code: 200, message: '更新评论成功', data: updated });
  } catch (error) {
    res.status(500).json({ code: 500, message: '更新评论失败' });
  }
});

app.delete('/api/admin/content/comments/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const deleted = await transaction(async conn => {
      const [[comment]] = await conn.execute(
        `SELECT c.id, c.post_id, c.user_id, c.status, p.title AS post_title
         FROM post_comments c
         LEFT JOIN community_posts p ON p.id = c.post_id
         WHERE c.id = ? FOR UPDATE`,
        [id]
      );
      if (!comment || comment.status === 'deleted') return null;
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 500) : '';
      await conn.execute(
        "UPDATE post_comments SET status = 'deleted', delete_reason = ?, deleted_by = 'admin', deleted_at = NOW() WHERE id = ?",
        [reason || '评论不符合社区规范，已由平台移除', comment.id]
      );
      if (comment.status === 'approved') {
        await conn.execute('UPDATE community_posts SET comments_count = GREATEST(0, comments_count - 1) WHERE id = ?', [comment.post_id]);
      }
      if (comment.user_id) {
        await writeNotification(conn, {
          userId: comment.user_id,
          type: 'community',
          businessType: 'post',
          businessId: comment.post_id,
          event: 'comment_removed',
          onceKey: `comment:${comment.id}`,
          title: '评论已移除',
          content: `你在《${comment.post_title || '社区帖子'}》中的评论已由平台移除。${reason ? '原因：' + reason + '。' : '如需了解详情，请联系客服。'}`
        });
      }
      return { id: comment.id, post_id: comment.post_id };
    });
    if (!deleted) {
      return res.status(404).json({ code: 404, message: '评论不存在' });
    }
    await logAdminAction(req.user.id, 'delete_comment', 'post_comment', id, {});
    res.json({ code: 200, message: '删除评论成功', data: deleted });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除评论失败' });
  }
});

// Article Categories (健康科普分类)
app.get('/api/admin/content/categories', authenticateToken, async (req, res) => {
  try {
    const list = await query('SELECT * FROM article_categories ORDER BY sort_order ASC, id ASC');
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取分类列表失败' });
  }
});

app.post('/api/admin/content/categories', authenticateToken, async (req, res) => {
  const { name, sort_order } = req.body;
  if (!name) return res.status(400).json({ code: 400, message: '分类名称为必填项' });
  try {
    const result = await run(
      'INSERT INTO article_categories (name, sort_order) VALUES (?, ?)',
      [name, sort_order || 0]
    );
    await logAdminAction(req.user.id, 'create_article_category', 'article_category', result.id, { name });
    res.json({ code: 200, message: '创建分类成功', data: { id: result.id } });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ code: 400, message: '分类名称不能重复' });
    }
    res.status(500).json({ code: 500, message: '创建分类失败' });
  }
});

app.put('/api/admin/content/categories/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { name, sort_order } = req.body;
  try {
    const category = await get('SELECT id FROM article_categories WHERE id = ?', [id]);
    if (!category) return res.status(404).json({ code: 404, message: '分类不存在' });
    await run(
      'UPDATE article_categories SET name = COALESCE(?, name), sort_order = COALESCE(?, sort_order) WHERE id = ?',
      [name || null, sort_order !== undefined ? Number(sort_order) : null, id]
    );
    await logAdminAction(req.user.id, 'update_article_category', 'article_category', id, { name });
    res.json({ code: 200, message: '更新分类成功' });
  } catch (error) {
    if (error.code === 'ER_DUP_ENTRY') {
      return res.status(400).json({ code: 400, message: '分类名称已存在' });
    }
    res.status(500).json({ code: 500, message: '更新分类失败' });
  }
});

app.delete('/api/admin/content/categories/:id', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const category = await get('SELECT id FROM article_categories WHERE id = ?', [id]);
    if (!category) return res.status(404).json({ code: 404, message: '分类不存在' });
    await run('DELETE FROM article_categories WHERE id = ?', [id]);
    await logAdminAction(req.user.id, 'delete_article_category', 'article_category', id, {});
    res.json({ code: 200, message: '删除分类成功' });
  } catch (error) {
    res.status(500).json({ code: 500, message: '删除分类失败' });
  }
});

// Q&As
app.get('/api/admin/content/qa', authenticateToken, async (req, res) => {
  res.json({
    code: 200,
    data: [
      { id: 1, question: '佩戴阻鼾器牙齿发酸怎么缓解？', answer: '清晨醒来取出阻鼾器后，可以做几次轻轻张口和前伸下颌的放松操，一般酸痛可在10分钟内消退。', category: '佩戴常见问题' },
      { id: 2, question: '清洁片需要每天都使用吗？', answer: '建议每天清晨取出后使用温水配合清洁片泡腾清洗15分钟，杀灭滋生的微生物，保持卫生。', category: '日常维护' }
    ]
  });
});

// ----------------------------------------
// 10. SYSTEM USERS & ROLES
// ----------------------------------------
app.get('/api/admin/users', authenticateToken, async (req, res) => {
  try {
    const list = await query(
      `SELECT u.id, u.username, u.name, u.phone, u.status, u.role_id, u.all_stores, u.doctor_id, u.data_scope, r.data_scope AS role_data_scope, u.last_login_at, u.created_at,
             r.name as role_name, r.code as role_code, d.name as doctor_name,
             GROUP_CONCAT(DISTINCT aus.store_id ORDER BY aus.store_id) AS store_ids,
             GROUP_CONCAT(DISTINCT s.name ORDER BY s.id SEPARATOR '、') AS store_names
       FROM admin_users u
       LEFT JOIN roles r ON u.role_id = r.id
       LEFT JOIN admin_user_stores aus ON aus.admin_user_id = u.id
       LEFT JOIN stores s ON s.id = aus.store_id
       LEFT JOIN doctors d ON u.doctor_id = d.id
       GROUP BY u.id
       ORDER BY u.id ASC`
    );
    for (const user of list) await attachDataScope(user);
    res.json({ code: 200, data: list });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取账号列表失败' });
  }
});

app.post('/api/admin/users', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  if (Object.hasOwn(req.body, 'data_scope') || Object.hasOwn(req.body, 'role_member_data_scope')) return res.status(400).json({ code: 400, message: '请在角色管理中调整成员的数据范围' });
  const { username, name, phone, role_id, store_ids, all_stores, doctor_id, password, status } = req.body;
  if (!username || !role_id || !password) {
    return res.status(400).json({ code: 400, message: '用户名、角色和密码为必填项' });
  }

  try {
    if (doctor_id) {
      const doctor = await get(`SELECT id FROM doctors WHERE id = ?`, [doctor_id]);
      if (!doctor) {
        return res.status(400).json({ code: 400, message: '绑定的医生不存在' });
      }
      const existing = await get(`SELECT id FROM admin_users WHERE doctor_id = ?`, [doctor_id]);
      if (existing) {
        return res.status(400).json({ code: 400, message: '该医生已绑定后台账号' });
      }
    }
    const normalizedStoreIds = await normalizeAdminStoreIds(store_ids);
    const allStores = all_stores === true || Number(all_stores) === 1;
    await assertAdminStoreAssignment(role_id, normalizedStoreIds, allStores);
    const passwordHash = hashPassword(password);
    const result = await transaction(async conn => {
      const [inserted] = await conn.execute(
        `INSERT INTO admin_users (username, password_hash, name, phone, role_id, all_stores, doctor_id, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [username, passwordHash, name || '', phone || '', role_id, allStores ? 1 : 0, doctor_id || null, status || 'online']
      );
      for (const storeId of allStores ? [] : normalizedStoreIds) {
        await conn.execute('INSERT INTO admin_user_stores (admin_user_id, store_id) VALUES (?, ?)', [inserted.insertId, storeId]);
      }
      return { id: inserted.insertId };
    });
    await logAdminAction(req.user.id, 'create_admin', 'admin', result.id, { username, name, role_id, store_ids: normalizedStoreIds, all_stores: allStores, doctor_id }, req.ip || null);
    res.json({ code: 200, message: '创建账号成功', data: { id: result.id } });
  } catch (error) {
    await logAdminAction(req.user.id, 'create_admin', 'admin', null, { username, name, role_id, store_ids, doctor_id }, req.ip || null, 'fail', error.message || '创建账号失败');
    if (error.message.includes('UNIQUE')) {
      res.status(400).json({ code: 400, message: '用户名已存在' });
    } else if (error.statusCode) {
      res.status(error.statusCode).json({ code: error.statusCode, message: error.message });
    } else {
      res.status(500).json({ code: 500, message: '创建账号失败' });
    }
  }
});

app.put('/api/admin/users/:id', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  if (Object.hasOwn(req.body, 'data_scope') || Object.hasOwn(req.body, 'role_member_data_scope')) return res.status(400).json({ code: 400, message: '请在角色管理中调整成员的数据范围' });
  const { id } = req.params;
  const { name, phone, role_id, store_ids, all_stores, doctor_id, status, password } = req.body;

  try {
    if (doctor_id) {
      const doctor = await get(`SELECT id FROM doctors WHERE id = ?`, [doctor_id]);
      if (!doctor) {
        return res.status(400).json({ code: 400, message: '绑定的医生不存在' });
      }
      const existing = await get(`SELECT id FROM admin_users WHERE doctor_id = ? AND id <> ?`, [doctor_id, id]);
      if (existing) {
        return res.status(400).json({ code: 400, message: '该医生已绑定其他后台账号' });
      }
    }
    const normalizedStoreIds = await normalizeAdminStoreIds(store_ids);
    const allStores = all_stores === true || Number(all_stores) === 1;
    await assertAdminStoreAssignment(role_id, normalizedStoreIds, allStores);
    await transaction(async conn => {
      const values = [name || '', phone || '', role_id, doctor_id || null, status || 'online'];
      let sql = 'UPDATE admin_users SET name = ?, phone = ?, role_id = ?, all_stores = ?, doctor_id = ?, status = ?';
      values.splice(3, 0, allStores ? 1 : 0);
      if (password) {
        sql += ', password_hash = ?';
        values.push(hashPassword(password));
      }
      sql += ' WHERE id = ?';
      values.push(id);
      await conn.execute(sql, values);
      await assertSuperAdminRemains(conn);
      await conn.execute('DELETE FROM role_member_data_scopes WHERE admin_user_id=? AND role_id<>?', [id, role_id]);
      await conn.execute('DELETE FROM admin_user_stores WHERE admin_user_id = ?', [id]);
      for (const storeId of allStores ? [] : normalizedStoreIds) {
        await conn.execute('INSERT INTO admin_user_stores (admin_user_id, store_id) VALUES (?, ?)', [id, storeId]);
      }
    });
    await logAdminAction(req.user.id, 'update_admin', 'admin', id, { name, phone, role_id, store_ids: normalizedStoreIds, doctor_id, status }, req.ip || null);
    res.json({ code: 200, message: '修改账号成功' });
  } catch (error) {
    await logAdminAction(req.user.id, 'update_admin', 'admin', id, { name, phone, role_id, store_ids, doctor_id, status }, req.ip || null, 'fail', error.message || '修改账号失败');
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '修改账号失败' });
  }
});

// Configuration options are public store identifiers, not store business data.
app.get('/api/admin/data-scope-stores', authenticateToken, async (req,res) => {
  if(!ensureOperationPermission(req,res))return;
  res.json({code:200,data:await query('SELECT id,name FROM stores ORDER BY id')});
});

app.get('/api/admin/roles', authenticateToken, async (req, res) => {
  try {
    const roles = await query(
      `SELECT r.*, COUNT(u.id) as members_count
       FROM roles r
       LEFT JOIN admin_users u ON u.role_id = r.id
       GROUP BY r.id
       ORDER BY r.id ASC`
    );
    for (const role of roles) {
      const perms = await query(`SELECT permission_resource FROM permissions WHERE role_id = ?`, [role.id]);
      role.permissions = perms.map(p => p.permission_resource);
      role.data_scope = parseDataScope(role.data_scope) || personalScope();
    }
    res.json({ code: 200, data: roles });
  } catch (error) {
    res.status(500).json({ code: 500, message: '获取角色列表失败' });
  }
});

async function normalizeMemberScopeUpdates(value) {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw Object.assign(new Error('成员数据范围格式不正确'), { statusCode: 400 });
  const ids = new Set();
  const result = [];
  for (const item of value) {
    const id = Number(item?.admin_user_id);
    if (!Number.isSafeInteger(id) || id <= 0 || ids.has(id)) throw Object.assign(new Error('成员数据范围包含无效或重复成员'), { statusCode: 400 });
    ids.add(id);
    result.push({ id, scope: await validateDataScope(item.data_scope, true) });
  }
  return result;
}
async function assertSuperAdminRemains(conn) {
  const [rows] = await conn.execute("SELECT u.id FROM admin_users u JOIN roles r ON r.id=u.role_id WHERE r.code='super_admin' AND r.status='active' AND u.status<>'disabled' LIMIT 1");
  if (!rows.length) throw Object.assign(new Error('请至少保留一个可用的超级管理员账号'), { statusCode: 400 });
}
async function saveMemberScopes(conn, roleId, updates) {
  await assertSuperAdminRemains(conn);
  // Membership changes remove old-role adjustments, including when a member is removed.
  await conn.execute(`DELETE rms FROM role_member_data_scopes rms LEFT JOIN admin_users u ON u.id=rms.admin_user_id
    WHERE (rms.role_id=? OR u.role_id=?) AND (u.role_id IS NULL OR u.role_id<>rms.role_id)`, [roleId, roleId]);
  for (const item of updates || []) {
    const [rows] = await conn.execute('SELECT id FROM admin_users WHERE id=? AND role_id=? FOR UPDATE', [item.id, roleId]);
    if (!rows.length) throw Object.assign(new Error('只能调整当前角色中的成员数据范围'), { statusCode: 400 });
    if (item.scope === null) await conn.execute('DELETE FROM role_member_data_scopes WHERE role_id=? AND admin_user_id=?', [roleId, item.id]);
    else await conn.execute(`INSERT INTO role_member_data_scopes(role_id,admin_user_id,data_scope) VALUES(?,?,?)
      ON DUPLICATE KEY UPDATE data_scope=VALUES(data_scope)`, [roleId, item.id, JSON.stringify(item.scope)]);
  }
}
async function validateRoleMemberIds(memberIds) {
  if (memberIds === undefined) return;
  if (!Array.isArray(memberIds) || memberIds.some(id => !Number.isSafeInteger(Number(id)) || Number(id)<=0) || new Set(memberIds.map(Number)).size !== memberIds.length)
    throw Object.assign(new Error('请选择有效的角色成员'), { statusCode: 400 });
  if (memberIds.length) {
    const rows = await query(`SELECT id FROM admin_users WHERE id IN (${memberIds.map(() => '?').join(',')})`, memberIds);
    if (rows.length !== memberIds.length) throw Object.assign(new Error('所选成员不存在，请刷新后重试'), { statusCode: 400 });
  }
}

app.post('/api/admin/roles', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  const { name, code, description, status, permissions = [], memberIds = [] } = req.body;
  if (!name) {
    return res.status(400).json({ code: 400, message: '角色名称为必填项' });
  }

  const roleCode = code || String(name).trim().toLowerCase().replace(/\s+/g, '_');
  try {
    const dataScope = await validateDataScope(req.body.data_scope ?? personalScope());
    await validateRoleMemberIds(memberIds);
    const memberScopes = await normalizeMemberScopeUpdates(req.body.member_data_scopes);
    const result = await transaction(async (conn) => {
      const [insertResult] = await conn.execute(
        `INSERT INTO roles (name, code, description, status) VALUES (?, ?, ?, ?)`,
        [name, roleCode, description || '', status || 'active']
      );
      const roleId = insertResult.insertId;
      await conn.execute('UPDATE roles SET data_scope=? WHERE id=?', [JSON.stringify(dataScope), roleId]);
      for (const permission of permissions) {
        await conn.execute(
          `INSERT INTO permissions (role_id, permission_resource) VALUES (?, ?)`,
          [roleId, permission]
        );
      }
      if (Array.isArray(memberIds) && memberIds.length > 0) {
        const placeholders = memberIds.map(() => '?').join(',');
        await conn.execute(
          `UPDATE admin_users SET role_id = ? WHERE id IN (${placeholders})`,
          [roleId, ...memberIds]
        );
      }
      await saveMemberScopes(conn, roleId, memberScopes);
      return { id: roleId };
    });
    await logAdminAction(req.user.id, 'create_role', 'role', result.id, { name, roleCode, memberCount: memberIds.length, data_scope: dataScope, member_data_scopes: req.body.member_data_scopes });
    res.json({ code: 200, message: '创建角色成功', data: result });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '创建角色失败' });
  }
});

app.put('/api/admin/roles/:id', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  const { id } = req.params;
  const role = await get(`SELECT * FROM roles WHERE id = ?`, [id]);
  if (!role) {
    return res.status(404).json({ code: 404, message: '角色不存在' });
  }
  if (role.code === 'super_admin' && req.body.status === 'inactive') {
    return res.status(400).json({ code: 400, message: '超级管理员角色不能禁用' });
  }

  try {
    const dataScope = req.body.data_scope === undefined ? undefined : await validateDataScope(req.body.data_scope);
    await validateRoleMemberIds(req.body.memberIds);
    const memberScopes = await normalizeMemberScopeUpdates(req.body.member_data_scopes);
    await transaction(async (conn) => {
      if (dataScope !== undefined) await conn.execute('UPDATE roles SET data_scope=? WHERE id=?', [JSON.stringify(dataScope), id]);
      await conn.execute(
        `UPDATE roles SET name = ?, description = ?, status = ? WHERE id = ?`,
        [
          req.body.name ?? role.name,
          req.body.description ?? role.description ?? '',
          req.body.status ?? role.status ?? 'active',
          id
        ]
      );
      if (Array.isArray(req.body.permissions)) {
        await conn.execute(`DELETE FROM permissions WHERE role_id = ?`, [id]);
        for (const permission of req.body.permissions) {
          await conn.execute(
            `INSERT INTO permissions (role_id, permission_resource) VALUES (?, ?)`,
            [id, permission]
          );
        }
      }
      if (Array.isArray(req.body.memberIds)) {
        const memberIds = req.body.memberIds.map(String);
        if (memberIds.length > 0) {
          const placeholders = memberIds.map(() => '?').join(',');
          await conn.execute(
            `UPDATE admin_users SET role_id = NULL WHERE role_id = ? AND id NOT IN (${placeholders})`,
            [id, ...memberIds]
          );
          await conn.execute(
            `UPDATE admin_users SET role_id = ? WHERE id IN (${placeholders})`,
            [id, ...memberIds]
          );
        } else {
          await conn.execute(
            `UPDATE admin_users SET role_id = NULL WHERE role_id = ?`,
            [id]
          );
        }
      }
      await saveMemberScopes(conn, id, memberScopes);
    });
    await logAdminAction(req.user.id, 'update_role', 'role', id, { name: req.body.name, status: req.body.status, memberIds: req.body.memberIds, member_data_scopes: req.body.member_data_scopes, data_scope: req.body.data_scope });
    res.json({ code: 200, message: '保存角色成功' });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '保存角色失败' });
  }
});

app.get('/api/admin/logs', authenticateToken, async (req, res) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 30;
    const offset = (page - 1) * limit;

    const { keyword, module: reqModule, action, status } = req.query;

    const scope=auditReadScope(req.user,'l');
    let conditions = [scope.sql];
    let params = [...scope.params];

    if (keyword && keyword.trim()) {
      const kw = `%${keyword.trim()}%`;
      conditions.push(`(
        u.username LIKE ? OR 
        u.name LIKE ? OR 
        l.details LIKE ? OR 
        l.ip_address LIKE ?
      )`);
      params.push(kw, kw, kw, kw);
    }

    if (reqModule && reqModule.trim()) {
      const modules = reqModule.split(',').map(m => m.trim()).filter(Boolean);
      if (modules.length > 0) {
        const placeholders = modules.map(() => '?').join(',');
        conditions.push(`l.target_type IN (${placeholders})`);
        params.push(...modules);
      }
    }

    if (action && action.trim()) {
      conditions.push(`l.action = ?`);
      params.push(action.trim());
    }

    if (status && status.trim()) {
      conditions.push(`l.status = ?`);
      params.push(status.trim());
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const countResult = await get(
      `SELECT COUNT(*) as total
       FROM audit_logs l
       LEFT JOIN admin_users u ON l.admin_id = u.id
       ${whereClause}`,
      params
    );
    const total = countResult ? countResult.total : 0;

    const listSql = `
      SELECT l.id, l.action, l.target_type, l.target_id, l.details, l.ip_address, l.status, l.error_message, l.created_at,
             u.username, u.name as operator_name, r.name as role_name
      FROM audit_logs l
      LEFT JOIN admin_users u ON l.admin_id = u.id
      LEFT JOIN roles r ON u.role_id = r.id
      ${whereClause}
      ORDER BY l.created_at DESC
      LIMIT ${limit} OFFSET ${offset}
    `;
    const list = await query(listSql, params);

    res.json({
      code: 200,
      data: {
        list,
        total,
        page,
        limit
      }
    });
  } catch (error) {
    console.error('Fetch audit logs error:', error);
    res.status(500).json({ code: 500, message: '获取操作日志失败' });
  }
});

app.get('/api/admin/mini-program-logs', authenticateToken, async (req, res) => {
  try {
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 30, 1), 100);
    const offset = (page - 1) * limit;
    const { keyword, level, event, route, traceId, startDate, endDate } = req.query;
    const scope=userReadScope(req.user,'l.user_id');
    const conditions = [scope.sql];
    const params = [...scope.params];

    if (keyword && String(keyword).trim()) {
      const kw = `%${String(keyword).trim()}%`;
      conditions.push(`(l.message LIKE ? OR l.api_url LIKE ? OR l.extra LIKE ? OR l.ip_address LIKE ? OR u.nickname LIKE ?)`);
      params.push(kw, kw, kw, kw, kw);
    }
    if (level && String(level).trim()) {
      conditions.push(`l.level = ?`);
      params.push(String(level).trim());
    }
    if (event && String(event).trim()) {
      conditions.push(`l.event = ?`);
      params.push(String(event).trim());
    }
    if (route && String(route).trim()) {
      conditions.push(`l.route LIKE ?`);
      params.push(`%${String(route).trim()}%`);
    }
    if (traceId && String(traceId).trim()) {
      conditions.push(`l.trace_id = ?`);
      params.push(String(traceId).trim());
    }
    if (startDate && String(startDate).trim()) {
      conditions.push(`l.created_at >= ?`);
      params.push(String(startDate).trim());
    }
    if (endDate && String(endDate).trim()) {
      conditions.push(`l.created_at <= ?`);
      params.push(String(endDate).trim());
    }

    const whereClause = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
    const countResult = await get(
      `SELECT COUNT(*) AS total
       FROM mini_program_logs l
       LEFT JOIN users u ON l.user_id = u.id
       ${whereClause}`,
      params
    );
    const allCountResult = conditions.length
      ? await get(`SELECT COUNT(*) AS total FROM mini_program_logs l WHERE ${scope.sql}`,scope.params)
      : countResult;
    const list = await query(
      `SELECT l.*, u.nickname
       FROM mini_program_logs l
       LEFT JOIN users u ON l.user_id = u.id
       ${whereClause}
       ORDER BY l.created_at DESC
       LIMIT ${limit} OFFSET ${offset}`,
      params
    );

    res.json({
      code: 200,
      data: {
        list,
        total: Number(countResult?.total || 0),
        unfilteredTotal: Number(allCountResult?.total || 0),
        diagnostics: {
          tableReady: true,
          hasFilter: conditions.length > 0,
          serverTime: new Date().toISOString()
        },
        page,
        limit
      }
    });
  } catch (error) {
    console.error('Fetch mini program logs error:', error);
    if (error && error.code === 'ER_NO_SUCH_TABLE') {
      return res.status(500).json({
        code: 500,
        message: '小程序日志表 mini_program_logs 不存在，请确认生产后端已部署最新代码并重启，或手动执行建表 SQL。',
        data: {
          diagnostics: {
            tableReady: false,
            errorCode: error.code,
            serverTime: new Date().toISOString()
          }
        }
      });
    }
    res.status(500).json({ code: 500, message: '获取小程序日志失败' });
  }
});

// Pre-exam vitals routes
app.post('/api/admin/appointments/:id/pre-exam', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { height, weight, systolicBp, diastolicBp, neckCircumference, bmi } = req.body;
  try {
    const appt = await get('SELECT a.doctor_id, a.store_id, a.patient_id, p.user_id FROM appointments a JOIN patients p ON a.patient_id = p.id WHERE a.id = ?', [id]);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约不存在' });
    }
    if (req.user.role === 'doctor' && (!req.user.doctor_id || Number(req.user.doctor_id) !== Number(appt.doctor_id))) {
      return res.status(403).json({ code: 403, message: '医生账号只能维护自己的预约预检信息' });
    }
    if (req.user.role !== 'super_admin' && !canAccessStore(req.user, appt.store_id)) {
      return res.status(403).json({ code: 403, message: '您无权维护该门店预约预检信息' });
    }
    let userId = appt ? appt.user_id : null;
    if (appt?.patient_id) {
      const primaryPatient = await getPrimaryPatientForUser(appt.user_id);
      if (!primaryPatient || Number(primaryPatient.id) !== Number(appt.patient_id)) {
        const scopedPatientIds = await getScopedPatientIdsForUser(appt.user_id);
        if (scopedPatientIds.includes(Number(appt.patient_id))) {
          const owner = await get(
            `SELECT upl.user_id
             FROM user_patient_links upl
             WHERE upl.patient_id = ? AND upl.relation = 'self'
             ORDER BY upl.id ASC
             LIMIT 1`,
            [appt.patient_id]
          );
          if (owner?.user_id) {
            userId = owner.user_id;
          }
        }
      }
    }

    const existing = await get('SELECT id FROM appointment_pre_exams WHERE appointment_id = ?', [id]);
    if (existing) {
      await run(
        `UPDATE appointment_pre_exams 
         SET height = ?, weight = ?, systolic_bp = ?, diastolic_bp = ?, neck_circumference = ?, bmi = ?, user_id = ?
         WHERE appointment_id = ?`,
        [height, weight, systolicBp, diastolicBp, neckCircumference, bmi, userId, id]
      );
    } else {
      await run(
        `INSERT INTO appointment_pre_exams (appointment_id, user_id, height, weight, systolic_bp, diastolic_bp, neck_circumference, bmi)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [id, userId, height, weight, systolicBp, diastolicBp, neckCircumference, bmi]
      );
    }
    res.json({ code: 200, message: '保存预检信息成功' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '保存预检信息失败' });
  }
});

app.get('/api/admin/appointments/:id/pre-exam', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const appt = await get('SELECT id, doctor_id, store_id FROM appointments WHERE id = ?', [id]);
    if (!appt) {
      return res.status(404).json({ code: 404, message: '预约不存在' });
    }
    const scope = appointmentReadScope(req.user, 'a');
    if (!await get(`SELECT a.id FROM appointments a WHERE a.id=? AND ${scope.sql}`, [appt.id, ...scope.params])) return res.status(404).json({code:404,message:'预约不存在或无权查看'});

    let data = await get('SELECT * FROM appointment_pre_exams WHERE appointment_id = ?', [id]);
    if (!data) {
      data = await get(
        `SELECT ape.* FROM appointment_pre_exams ape
         JOIN appointments a ON ape.appointment_id = a.id
         WHERE a.patient_id = (SELECT patient_id FROM appointments WHERE id = ?)
         ORDER BY a.appointment_date DESC, a.id DESC
         LIMIT 1`,
        [id]
      );
    }
    res.json({ code: 200, data });
  } catch (error) {
    console.error(error);
    res.status(500).json({ code: 500, message: '获取体征信息失败' });
  }
});

// Bind distributor to patient
app.post('/api/admin/patients/:id/bind-promoter', authenticateToken, async (req, res) => {
  const { id } = req.params;
  const { promoter_id, promoter_user_id, clear } = req.body;
  const shouldClearDoctor = promoter_id === null || promoter_id === 'none' || clear === true;
  if (!await verifyPatientAccess(id, req.user)) {
    return res.status(403).json({ code: 403, message: '您无权维护该患者的推广关系' });
  }
  if (!shouldClearDoctor && !promoter_id && !promoter_user_id) {
    return res.status(400).json({ code: 400, message: '请选择推广人' });
  }
  try {
    const bindResult = await transaction(async (conn) => {
      const readOne = async (sql, args) => {
        const [rows] = await conn.execute(sql, args);
        return rows[0];
      };
      const rejectBinding = (message, statusCode = 400) => {
        throw Object.assign(new Error(message), { bindingStatus: statusCode });
      };
      const patient = await readOne('SELECT user_id, name FROM patients WHERE id = ? FOR UPDATE', [id]);
      if (!patient) rejectBinding('患者不存在', 404);
      if (!patient.user_id) rejectBinding('患者尚未关联小程序账号');
      const childUserId = patient.user_id;
      const childUser = await readOne('SELECT id, nickname FROM users WHERE id = ? FOR UPDATE', [childUserId]);
      if (shouldClearDoctor) {
        await conn.execute('UPDATE users SET bound_promoter_id = NULL WHERE id = ?', [childUserId]);
        const referredName = String(patient.name || childUser?.nickname || `用户${childUserId}`).trim();
        return { activatedUserId: null, referredName, promoterId: null, promoterUserId: null, cleared: true };
      }
      const promoter = promoter_id
        ? await readOne('SELECT id, user_id, status, source_type FROM distributors WHERE id = ? LIMIT 1 FOR UPDATE', [promoter_id])
        : await readOne('SELECT id, user_id, status, source_type FROM distributors WHERE user_id = ? LIMIT 1 FOR UPDATE', [promoter_user_id]);
      if (!promoter || !['active', 'pending'].includes(promoter.status)) {
        rejectBinding('推广人不存在或已停用');
      }
      const isBackendPromoter = promoter.source_type === 'backend' || !promoter.user_id;
      const parentUserId = isBackendPromoter ? null : promoter.user_id;
      const parentDistributorId = isBackendPromoter ? promoter.id : null;
      if (parentUserId && String(parentUserId) === String(childUserId)) rejectBinding('患者不能绑定自己为推广人');

      // Match the client bind protocol: lock the user whose parent edge changes,
      // then every ancestor before reading that ancestor's parent edge.
      if (isBackendPromoter) {
        await conn.execute('UPDATE users SET bound_promoter_id = ? WHERE id = ?', [promoter.id, childUserId]);
        if (promoter.status === 'pending') {
          await conn.execute("UPDATE distributors SET status = 'active' WHERE id = ? AND status = 'pending'", [promoter.id]);
          await notifyBusiness(conn, 'promoter', promoter.id, 'status');
        }
        const referredName = String(patient.name || childUser?.nickname || `用户${childUserId}`).trim();
        return { activatedUserId: null, referredName, promoterId: promoter.id, promoterUserId: null };
      }
      const visited = new Set([String(childUserId)]);
      let ancestor = parentUserId;
      let grandParent = null;
      while (ancestor != null) {
        if (visited.has(String(ancestor))) rejectBinding('不能绑定存在循环的推荐关系');
        visited.add(String(ancestor));
        await readOne('SELECT id FROM users WHERE id = ? FOR UPDATE', [ancestor]);
        const relation = await readOne(
          'SELECT parent_user_id,parent_distributor_id FROM distribution_relationships WHERE child_user_id = ? AND level = 1',
          [ancestor]);
        if (String(ancestor) === String(parentUserId)) grandParent = relation;
        ancestor = relation ? relation.parent_user_id : null;
      }

      // Rebind this user and refresh direct children's second-level edges.
      // Historical commission orders and deeper descendants remain unchanged.
      await conn.execute(
        'DELETE FROM distribution_relationships WHERE child_user_id = ? AND level IN (1, 2)', [childUserId]);
      await conn.execute(
        'INSERT INTO distribution_relationships (parent_user_id, parent_distributor_id, child_user_id, level) VALUES (?, ?, ?, 1)',
        [parentUserId, parentDistributorId, childUserId]);
      if (grandParent) {
        await conn.execute(
          'INSERT INTO distribution_relationships (parent_user_id,parent_distributor_id, child_user_id, level) VALUES (?, ?, ?, 2)',
          [grandParent.parent_user_id,grandParent.parent_distributor_id||null, childUserId]);
      }
      if (promoter.status === 'pending') {
        await conn.execute(
          "UPDATE distributors SET status = 'active' WHERE id = ? AND status = 'pending'", [promoter.id]);
        await notifyBusiness(conn,'promoter',promoter.id,'status');
      }
      await syncDirectChildrenSecondLevel(conn, childUserId, parentUserId, parentDistributorId);
      const referredName = String(patient.name || childUser?.nickname || `用户${childUserId}`).trim();
      return { activatedUserId: promoter.status === 'pending' && parentUserId ? parentUserId : null, referredName, promoterId: promoter.id, promoterUserId: parentUserId };
    });
    res.json({ code: 200, message: bindResult.cleared ? '已解除推广医生绑定' : '绑定推广人成功' });
    if (bindResult.activatedUserId) {
      setImmediate(() => sendWechatSubscribeMessage({
        userId: bindResult.activatedUserId,
        event: 'promoter_activated',
        businessId: `promoter_activated:${bindResult.activatedUserId}`,
        page: 'pages/distribution/center/index',
        payload: {
          title: '推广资格已生效',
          remark: '首位邀请用户已绑定，可开始获得推广收益',
          referredName: bindResult.referredName,
          activatedAt: formatShanghaiDateTime(new Date())
        }
      }));
    }
    await logAdminAction(req.user.id, 'bind_patient_promoter', 'patient', id, { promoter_id: bindResult.promoterId, promoter_user_id: bindResult.promoterUserId })
      .catch(error => console.warn('[Promoter Binding] Audit log failed:', id, error.message || error));
  } catch (error) {
    console.error('Bind promoter failed:', error);
    if (error.bindingStatus) {
      return res.status(error.bindingStatus).json({ code: error.bindingStatus, message: error.message });
    }
    res.status(500).json({ code: 500, message: '操作失败' });
  }
});

// Create billing order
app.post('/api/admin/orders', authenticateToken, async (req, res) => {
  const { patient_id, items, pay_amount, discount_amount, coupon_id, pay_method, type, status, shipping_address, technician_id, appointment_id } = req.body;
  const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode }); };
  try {
    const normalizedPayMethod = normalizePayMethod(pay_method);
    if (!normalizedPayMethod) fail('请选择小程序支付、微信扫码、付款码、现金或银行转账');
    const isDeferredWechatPay = ['wechat', 'wechat_native', 'wechat_micropay'].includes(normalizedPayMethod);
    if (!isDeferredWechatPay && req.body.payment_confirmed !== true) fail('请确认已实际收到现金或银行转账');
    if (!patient_id || !Array.isArray(items) || !items.length || items.length > 100) fail('请选择患者及 1～100 项商品');
    if (!await verifyPatientAccess(patient_id, req.user)) fail('无权为该患者收银', 403);
    const patient = await get('SELECT user_id,name,phone FROM patients WHERE id=?', [patient_id]);
    if (!patient) fail('患者不存在', 404);
    if (normalizedPayMethod === 'wechat' && (!patient.user_id ||
        !await get('SELECT id FROM users WHERE id=?', [patient.user_id]))) {
      fail('该患者尚未关联小程序账号，请先完成账号关联');
    }
    const appointment = appointment_id
      ? await get('SELECT * FROM appointments WHERE id=? AND patient_id=?', [appointment_id, patient_id]) : null;
    if (appointment_id && !appointment) fail('预约与收费患者不一致');
    if (appointment && req.user.role === 'doctor' && Number(appointment.doctor_id) !== Number(req.user.doctor_id)) fail('无权为其他医生的预约收银', 403);
    const storeId = Number(appointment?.store_id || req.body.store_id);
    if (!Number.isSafeInteger(storeId) || storeId <= 0) fail('请选择收款门店');
    if (!canAccessStore(req.user, storeId)) fail('无权在该门店收银', 403);
    if (!await get('SELECT id FROM stores WHERE id=?', [storeId])) fail('收款门店不存在');
    if (technician_id && !await getActiveAdminAccount(technician_id)) fail('技师账号不存在或已停用');
    if (coupon_id) fail('收银暂不支持优惠券，请使用明确的优惠金额');
    const productIds = items.map(item => Number(item.product_id || item.productId));
    if (!productIds.every(id => Number.isSafeInteger(id) && id > 0) || new Set(productIds).size !== items.length) fail('商品编号无效或重复');
    let sourceAddress = shipping_address || {};
    if (typeof sourceAddress === 'string') {
      try { sourceAddress = JSON.parse(sourceAddress); } catch { fail('收货地址格式不正确'); }
    }
    if (!sourceAddress || typeof sourceAddress !== 'object' || Array.isArray(sourceAddress)) fail('收货地址格式不正确');
    const address = Object.fromEntries(['receiver','phone','province','city','district','detail','deliveryMethod']
      .filter(key => sourceAddress[key] != null).map(key => [key, String(sourceAddress[key])]));
    address.storeId = storeId;
    const orderType = type === 'online' || status === 'shipping' ? 'online' : 'offline';
    address.deliveryMethod = orderType === 'online' ? 'online' : status === 'processing' ? 'pickup_pending' : 'pickup';
    const orderStatus = isDeferredWechatPay ? 'pending' : orderType === 'online' ? 'shipping' : status === 'processing' ? 'processing' : 'paid';
    const requestId = req.body.request_id;
    if (requestId != null && (typeof requestId !== 'string' || !/^[a-zA-Z0-9-]{24,64}$/.test(requestId))) fail('收银请求编号不正确');
    const requestHash = crypto.createHash('sha256').update(JSON.stringify(req.body)).digest('hex');
    const orderNo = requestId ? 'ORD' + crypto.createHash('sha256').update(`${req.user.id}:${requestId}`).digest('hex').slice(0,28)
      : 'ORD' + Date.now() + crypto.randomBytes(6).toString('hex');
    const cashierContext = { patient_id: Number(patient_id), store_id: storeId, technician_id: technician_id ? Number(technician_id) : null, actor_id: req.user.id };
    if (requestId) cashierContext.request_hash = requestHash;
    const recoverOrder = async () => {
      if (!requestId) return null;
      const order = await get('SELECT * FROM orders WHERE order_no=?', [orderNo]);
      if (!order) return null;
      const context = typeof order.cashier_context === 'string' ? JSON.parse(order.cashier_context) : order.cashier_context;
      if (context?.request_hash !== requestHash) fail('同一收银请求的内容已改变，请先核对原订单', 409);
      if (!['pending','paid','processing','shipping','shipped','completed'].includes(order.status)) fail('原收银订单已关闭或正在退款，请核对订单状态', 409);
      const fulfillment = await get('SELECT id FROM fulfillment_cases WHERE order_id=?', [order.id]);
      return { order, fulfillmentCaseId: fulfillment?.id || null };
    };
    const result = await recoverOrder() || await transaction(async conn => {
      let lockedAppointment = null;
      if (appointment) {
        ({ current: lockedAppointment } = await lockAppointmentChange(conn, appointment));
        if (['cancelled', 'no_show', 'refunding', 'refunded'].includes(lockedAppointment.status)) {
          fail('该预约已取消、爽约或退款，不能继续收银', 409);
        }
        const [[existingAppointmentOrder]] = await conn.execute(
          `SELECT id, order_no, status FROM orders WHERE appointment_id = ? AND status NOT IN ('cancelled', 'refunded') LIMIT 1 FOR UPDATE`,
          [lockedAppointment.id]
        );
        if (existingAppointmentOrder) {
          fail(
            existingAppointmentOrder.status === 'pending'
              ? `该预约已有一笔待支付的收银订单（${existingAppointmentOrder.order_no}），请先完成支付或取消原订单后再操作`
              : `该预约已开具收银订单（${existingAppointmentOrder.order_no}），同一预约不能重复开单`,
            409
          );
        }
      }
      // Lock in stable order; the stock check and decrement share this transaction.
      const [products] = await conn.execute(`SELECT * FROM products WHERE id IN (${productIds.map(() => '?').join(',')})
        AND deleted_at IS NULL ORDER BY id FOR UPDATE`, productIds);
      const productMap = new Map(products.map(product => [Number(product.id), product]));
      let totalAmount = 0;
      const validated = items.map(item => {
        const product = productMap.get(Number(item.product_id || item.productId));
        const quantity = Number(item.quantity);
        if (!product || !['on', 'admin_only'].includes(product.status)) fail('商品不存在或已下架');
        if (typeof item.quantity === 'boolean' || !Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 99) fail('商品数量不正确');
        const price = item.price == null ? Number(product.price) : Number(item.price);
        if (item.price === '' || typeof item.price === 'boolean' || !Number.isSafeInteger(price) || price < 0) fail('商品单价必须为非负整数分');
        totalAmount += price * quantity;
        return { product, quantity, price, feeKind: item.appointment_fee_kind };
      });
      if (validated.some(item => item.feeKind)) {
        throw businessError('预约费用请从预约收费入口收取', 409);
      }
      const discount = Number(discount_amount ?? 0);
      if (!Number.isSafeInteger(totalAmount) || totalAmount > 2147483647) fail('订单金额超出范围');
      if (typeof discount_amount === 'boolean' || !Number.isSafeInteger(discount) || discount < 0 || discount > totalAmount) fail('优惠金额不正确');
      const payable = totalAmount - discount;
      if (typeof pay_amount === 'boolean' || pay_amount === '' || pay_amount == null || Number(pay_amount) !== payable) fail('收银金额与后端计算结果不一致');
      if (isDeferredWechatPay && payable <= 0) fail('微信支付金额必须大于零');
      const [created] = await conn.execute(`INSERT INTO orders
        (order_no,user_id,type,total_amount,discount_amount,pay_amount,pay_method,pay_at,status,shipping_address,appointment_id,cashier_context)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [orderNo,patient.user_id,orderType,totalAmount,discount,payable,normalizedPayMethod,
        isDeferredWechatPay ? null : new Date(Math.floor(Date.now() / 1000) * 1000),orderStatus,JSON.stringify(address),appointment?.id || null,JSON.stringify(cashierContext)]);
      if (!isDeferredWechatPay) {
        const collector = await readChargeOperator(conn, req.user.id);
        await conn.execute('UPDATE orders SET collected_by_admin_id=?,collected_by_name=?,collection_source=? WHERE id=?',
          [collector.id, collector.name, payable > 0 ? 'admin' : 'no_payment', created.insertId]);
      }
      for (const { product, quantity, price } of validated) {
        await conn.execute(`INSERT INTO order_items
          (order_id,product_id,product_name,product_image,price,quantity,product_category_snapshot,is_distribution_snapshot,commission_rate_snapshot,commission_rate_level1_snapshot,commission_rate_level2_snapshot)
          VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [created.insertId,product.id,product.name,product.image_url || '',price,quantity,product.category,
          Number(product.is_distribution || 0),Number(product.commission_rate_level1 ?? product.commission_rate ?? 0),
          Number(product.commission_rate_level1 ?? product.commission_rate ?? 0),Number(product.commission_rate_level2 || 0)]);
        if (product.category !== 'service') {
          const [changed] = await conn.execute('UPDATE products SET stock=stock-?,sales_count=sales_count+? WHERE id=? AND stock>=?',
            [quantity,isDeferredWechatPay ? 0 : quantity,product.id,quantity]);
          if (changed.affectedRows !== 1) fail('商品库存不足，请刷新后重试', 409);
        }
      }
      await snapshotReferralOrder(conn, created.insertId, appointment?.id);
      const [[order]] = await conn.execute('SELECT * FROM orders WHERE id=?', [created.insertId]);
      let fulfillmentCaseId = null;
      if (!isDeferredWechatPay) {
        await settlePaidAppointmentOrder(conn, order, lockedAppointment);
        await createPendingDistributionCommission(conn, order, patient.user_id);
        await syncUserMembership(patient.user_id, conn);
        fulfillmentCaseId = await createPaidFulfillment(conn, order);
      }
      await notifyBusiness(conn, 'order', order.id, isDeferredWechatPay ? 'created' : 'paid');
      return { order, fulfillmentCaseId };
    }).catch(async error => {
      // The unique order number also covers concurrent retries and lost HTTP responses.
      const recovered = await recoverOrder();
      if (recovered) return recovered;
      throw error;
    });
    const savedItems = await query('SELECT product_id,product_name,price,quantity FROM order_items WHERE order_id=? ORDER BY id', [result.order.id]);
    const order = result.order;
    await logAdminAction(req.user.id, 'create_cashier_order', 'order', order.id, {
      orderNo, amount: order.pay_amount, storeId, payMethod: normalizedPayMethod, manualPaymentConfirmed: !isDeferredWechatPay
    });
    res.json({ code: 200, message: isDeferredWechatPay ? '订单已创建，等待支付' : '收费收银成功', data: {
      order_no: orderNo, order_id: order.id, fulfillment_case_id: result.fulfillmentCaseId, pay_amount: order.pay_amount,
      receipt: { orderId: order.id, orderNo, patientName: patient.name, totalAmount: order.total_amount,
        discountAmount: order.discount_amount, payAmount: order.pay_amount, payMethod: order.pay_method,
        payAt: order.pay_at, status: order.status, type: order.type, shippingAddress: order.shipping_address,
        items: savedItems.map(item => ({productId:item.product_id,productName:item.product_name,price:item.price,quantity:item.quantity})) }
    } });
  } catch (error) {
    console.error('Cashier order:', error);
    const statusCode = error.statusCode || 500;
    res.status(statusCode).json({ code: statusCode, message: statusCode < 500 ? error.message : '收银失败，请稍后重试' });
  }
});

function sendAdminPayError(res, error, fallbackMessage) {
  const rawStatus = error.statusCode || 500;
  const status = rawStatus === 401 || rawStatus === 403 ? 400 : rawStatus;
  res.status(status).json({
    code: status,
    message: error.message || fallbackMessage,
    upstreamCode: rawStatus !== status ? rawStatus : undefined,
    detail: error?.data || null
  });
}

// 全局模糊搜索 API (支持预约单、患者姓名/电话、订单号)
app.post('/api/admin/pay/native', authenticateToken, async (req, res) => {
  const { orderId } = req.body;
  try {
    const order = await get(`SELECT * FROM orders WHERE id = ?`, [orderId]);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    if (!await canAccessPaymentOrder(order, req.user)) return res.status(404).json({ code: 404, message: '订单不存在或无权访问' });
    if (order.status !== 'pending') {
      return res.status(400).json({ code: 400, message: '订单不是待支付状态' });
    }
    const missingPayConfig = await getMissingWechatPayConfig();
    if (missingPayConfig.length > 0) {
      return res.status(503).json({ code: 503, message: `微信支付配置未完成：${missingPayConfig.join(', ')}` });
    }
    const result = await requestAdminPayment(order, 'wechat_native', req.user.id, () => createNativePayment({
      subject: order.order_no,
      amount: order.pay_amount,
      outTradeNo: order.order_no
    }));
    res.json({
      code: 200,
      message: 'success',
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        payAmount: order.pay_amount,
        codeUrl: result.code_url
      }
    });
  } catch (error) {
    console.error('Create native payment failed:', error);
    sendAdminPayError(res, error, '生成微信支付二维码失败');
  }
});

app.post('/api/admin/pay/micropay', authenticateToken, async (req, res) => {
  const { orderId, authCode } = req.body;
  try {
    const order = await get(`SELECT * FROM orders WHERE id = ?`, [orderId]);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    if (!await canAccessPaymentOrder(order, req.user)) return res.status(404).json({ code: 404, message: '订单不存在或无权访问' });
    if (order.status !== 'pending') {
      return res.status(400).json({ code: 400, message: '订单不是待支付状态' });
    }
    const cleanAuthCode = String(authCode || '').trim();
    if (!/^\d{10,32}$/.test(cleanAuthCode)) {
      return res.status(400).json({ code: 400, message: '付款码格式不正确' });
    }
    const missingPayConfig = await getMissingWechatPayConfig('micropay');
    if (missingPayConfig.length > 0) {
      return res.status(503).json({ code: 503, message: `微信支付配置未完成：${missingPayConfig.join(', ')}` });
    }
    const result = await requestAdminPayment(order, 'wechat_micropay', req.user.id, () => createMicroPay({
      subject: order.order_no,
      amount: order.pay_amount,
      outTradeNo: order.order_no,
      authCode: cleanAuthCode
    }));
    const tradeState = result.trade_state || result.status || '';
    if (tradeState === 'SUCCESS') {
      const paidOrder = await finalizeAdminPaidOrder(order, result);
      return res.json({ code: 200, message: '付款成功', data: { order: paidOrder, tradeState: 'SUCCESS' } });
    }
    res.json({ code: 200, message: '支付处理中', data: { order, tradeState: tradeState || 'USERPAYING', raw: result } });
  } catch (error) {
    console.error('Micropay failed:', error);
    sendAdminPayError(res, error, '付款码支付失败');
  }
});

app.get('/api/admin/pay/orders/:id/status', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    let order = await get(`SELECT * FROM orders WHERE id = ?`, [id]);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    if (!await canAccessPaymentOrder(order, req.user)) return res.status(404).json({ code: 404, message: '订单不存在或无权访问' });
    if (order.status === 'pending' && (['wechat_native', 'wechat_micropay'].includes(order.pay_method) ||
        (order.pay_method === 'wechat' && order.wechat_prepay_id))) {
      try {
        const payState = order.pay_method === 'wechat_micropay'
          ? await queryMicroPayOrderByOutTradeNo(order.order_no)
          : await queryOrderByOutTradeNo(order.order_no);
        if (payState.trade_state === 'SUCCESS') {
          order = await finalizeAdminPaidOrder(order, payState);
        }
      } catch (syncError) {
        console.warn('Sync wechat pay status failed:', syncError.message || syncError);
        return res.status(502).json({ code: 502, message: '支付渠道状态暂未确认，请稍后重新查询' });
      }
    }
    res.json({
      code: 200,
      data: {
        orderId: order.id,
        orderNo: order.order_no,
        status: order.status,
        payMethod: order.pay_method,
        payAt: order.pay_at,
        transactionId: order.wechat_transaction_id || ''
      }
    });
  } catch (error) {
    console.error('Get pay status failed:', error);
    res.status(500).json({ code: 500, message: '获取支付状态失败' });
  }
});

app.post('/api/admin/pay/orders/:id/cancel', authenticateToken, async (req, res) => {
  const { id } = req.params;
  try {
    const order = await get(`SELECT * FROM orders WHERE id = ?`, [id]);
    if (!order) return res.status(404).json({ code: 404, message: '订单不存在' });
    if (!await canAccessPaymentOrder(order, req.user)) return res.status(404).json({ code: 404, message: '订单不存在或无权访问' });
    if (order.status !== 'pending') {
      return res.status(400).json({ code: 400, message: '只能取消待支付订单' });
    }
    const cancelled = await transaction(conn => cancelPendingProductOrder(conn, id, order.user_id));
    if (!cancelled) return res.status(409).json({ code: 409, message: '订单支付状态已变更，请刷新' });
    res.json({ code: 200, message: '订单已取消' });
  } catch (error) {
    console.error('Cancel pay order failed:', error);
    res.status(error.statusCode || 502).json({ code: error.statusCode || 502, message: '未能确认订单已取消，请刷新支付状态后重试' });
  }
});

app.get('/api/admin/global-search', authenticateToken, async (req, res) => {
  const { q } = req.query;
  if (!q) {
    return res.json({ code: 200, data: { patients: [], appointments: [], orders: [] } });
  }
  const kw = `%${q}%`;
  try {
    const scope = patientScope(req.user);
    const orderFilter = orderScope(req.user);
    const appointmentFilter = appointmentReadScope(req.user, 'a');
    const phoneClause = await buildPatientPhoneSearchClause(q, { scope });
    const patients = hasAdminPermission(req.user, ['patient:view']) ? (await query(
      `SELECT p.id, p.name, p.phone, p.gender, p.age, COALESCE(ml.code, 'normal') AS member_level
       FROM patients p
       LEFT JOIN users u ON p.user_id = u.id
       LEFT JOIN user_memberships um ON um.user_id = u.id
       LEFT JOIN member_levels ml ON ml.id = um.level_id
       WHERE (p.name LIKE ? OR ${phoneClause.sql}) AND ${scope.sql} LIMIT 5`,
      [kw, ...phoneClause.params, ...scope.params]
    )).map(row => ({ ...row, phone: formatAdminPhone(row.phone) })) : [];
    const appointments = hasAdminPermission(req.user, ['appointment:view']) ? await query(
      `SELECT a.id, a.appointment_no, p.name as patient_name, a.appointment_date, a.status 
       FROM appointments a
       JOIN patients p ON a.patient_id = p.id
       WHERE (a.appointment_no LIKE ? OR p.name LIKE ?) AND ${appointmentFilter.sql} LIMIT 5`,
      [kw, kw, ...appointmentFilter.params]
    ) : [];
    const orders = hasAdminPermission(req.user, ['order:view']) ? await query(
      `SELECT o.id, o.order_no, o.pay_amount, o.status
       FROM orders o
       WHERE o.order_no LIKE ? AND ${orderFilter.sql} LIMIT 5`,
      [kw, ...orderFilter.params]
    ) : [];
    res.json({
      code: 200,
      data: { patients, appointments, orders }
    });
  } catch (error) {
    console.error('Global Search Error:', error);
    res.status(500).json({ code: 500, message: '搜索失败' });
  }
});

// 顶部消息通知/待办统计 API
app.get('/api/admin/notifications/stats', authenticateToken, async (req, res) => {
  try {
    const withdrawal=withdrawalReadScope(req.user,'w');
    const pendingWithdraws = req.user.role === 'super_admin' ? await get(`SELECT COUNT(*) as count FROM withdraw_records w WHERE status = 'pending' AND ${withdrawal.sql}`,withdrawal.params) : null;
    const appointmentFilter = appointmentReadScope(req.user, 'a');
    const pendingAppointments = hasAdminPermission(req.user, ['appointment:view'])
      ? await get(`SELECT COUNT(*) as count FROM appointments a WHERE a.status='pending' AND ${appointmentFilter.sql}`, appointmentFilter.params) : null;
    const orderFilter = orderScope(req.user);
    const pendingOrders = hasAdminPermission(req.user, ['order:view'])
      ? await get(`SELECT COUNT(*) as count FROM orders o WHERE o.status IN ('paid','shipping','processing') AND ${orderFilter.sql}`, orderFilter.params) : null;
    res.json({
      code: 200,
      data: {
        withdrawCount: pendingWithdraws ? pendingWithdraws.count : 0,
        appointmentCount: pendingAppointments ? pendingAppointments.count : 0,
        orderCount: pendingOrders ? pendingOrders.count : 0
      }
    });
  } catch (error) {
    console.error('Notification Stats Error:', error);
    res.status(500).json({ code: 500, message: '获取消息统计失败' });
  }
});

// 1) 获取最近聊天患者列表
app.get('/api/admin/im/users', authenticateToken, async (req, res) => {
  try {
    const scope = patientScope(req.user);
    const users = await query(`
      SELECT p.id, p.name, p.phone, 
             (SELECT text FROM im_messages WHERE patient_id = p.id ORDER BY created_at DESC LIMIT 1) as lastMsg,
             (SELECT DATE_FORMAT(created_at, '%H:%i') FROM im_messages WHERE patient_id = p.id ORDER BY created_at DESC LIMIT 1) as time,
             CASE WHEN (SELECT COUNT(*) FROM im_messages WHERE patient_id = p.id AND sender = 'patient' AND is_read = 0) > 0 THEN 1 ELSE 0 END as unread
      FROM patients p
      WHERE EXISTS (SELECT 1 FROM im_messages WHERE patient_id = p.id) AND ${scope.sql}
      ORDER BY (SELECT created_at FROM im_messages WHERE patient_id = p.id ORDER BY created_at DESC LIMIT 1) DESC
    `, scope.params);
    res.json({ code: 200, data: users.map(u => ({ ...u, phone: formatAdminPhone(u.phone) })) });
  } catch (error) {
    console.error('Admin Get IM Users Error:', error);
    res.status(500).json({ code: 500, message: '获取会话列表失败' });
  }
});

// 2) 获取与特定患者的聊天记录
app.get('/api/admin/im/messages', authenticateToken, async (req, res) => {
  const { patient_id } = req.query;
  if (!patient_id) {
    return res.status(400).json({ code: 400, message: '患者ID不能为空' });
  }
  try {
    if (!await verifyPatientAccess(patient_id, req.user)) return res.status(404).json({ code: 404, message: '会话不存在或无权访问' });
    const messages = await query(`
      SELECT id, sender, sender_name as senderName, text, is_read as isRead, DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') as time
      FROM im_messages
      WHERE patient_id = ?
      ORDER BY created_at ASC`,
      [patient_id]
    );

    // 标记已读
    await run(`UPDATE im_messages SET is_read = 1 WHERE patient_id = ? AND sender = 'patient'`, [patient_id]);
    
    res.json({ code: 200, data: messages });
  } catch (error) {
    console.error('Admin Get IM Messages Error:', error);
    res.status(500).json({ code: 500, message: '获取消息历史失败' });
  }
});

// 3) 管理后台发送消息给患者
app.post('/api/admin/im/send', authenticateToken, async (req, res) => {
  const { patient_id, text } = req.body;
  if (!patient_id || !text) {
    return res.status(400).json({ code: 400, message: '患者ID或消息内容不能为空' });
  }
  try {
    if (!await verifyPatientAccess(patient_id, req.user)) return res.status(404).json({ code: 404, message: '会话不存在或无权访问' });
    const adminUser = req.user;
    const senderName = adminUser ? adminUser.name || '客服助理' : '客服助理';

    const saved=await transaction(async conn => {
      const [message] = await conn.execute("INSERT INTO im_messages (patient_id,sender,sender_name,text,is_read) VALUES(?,'doctor',?,?,0)",[patient_id,senderName,text]);
      return message.insertId;
    });
    // Delivery is independent from the committed message. A disconnected socket
    // must not turn a saved reply into a 500 response and cause a duplicate retry.
    let delivered=0;
    try {delivered=await publishPatientMessage(patient_id,{id:String(saved),from:'assistant',text,time:formatShanghaiDateTime().slice(11,16)});}catch(error){console.error('IM live delivery failed:',error.message);}
    try {
      await transaction(async conn=>{
        const [[owner]]=await conn.execute('SELECT p.user_id,u.self_patient_id FROM patients p LEFT JOIN users u ON u.id=p.user_id WHERE p.id=?',[patient_id]);
        if(!owner?.user_id)return;
        const isSelf=Number(owner.self_patient_id)===Number(patient_id);
        try{const patient=await resolveImPatient(owner.user_id,isSelf?null:patient_id,conn);if(Number(patient.id)!==Number(patient_id))return;}
        catch(error){if(error.statusCode===404)return;throw error;}
        const [[message]]=await conn.execute('SELECT is_read FROM im_messages WHERE id=? AND patient_id=? FOR UPDATE',[saved,patient_id]);
        if(!message || message.is_read)return;
        if(delivered>0){await conn.execute('UPDATE im_messages SET is_read=1 WHERE id=?',[saved]);return;}
        await notifyBusiness(conn,'message',saved,'reply');
      });
    }catch(error){console.error('IM reply notification deferred:',error.message);}
    await logAdminAction(req.user.id, 'send_im_message', 'patient', patient_id, { textLength: text.length });

    res.json({ code: 200, message: '发送成功' });
  } catch (error) {
    console.error('Admin Send IM Error:', error);
    res.status(500).json({ code: 500, message: '发送失败' });
  }
});

app.get('/api/admin/settings/wechat-notifications', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  res.json({ code: 200, data: await getWechatNotificationSettings() });
});

app.put('/api/admin/settings/wechat-notifications/:event', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const config = validateNotificationConfig(req.params.event, req.body);
    const key = notificationConfigKey(req.params.event);
    const revision = crypto.randomUUID();
    await transaction(async conn => {
      // Lock a stable row to serialize concurrent first saves as well as edits.
      await conn.execute("INSERT IGNORE INTO system_settings (key_name,key_value) VALUES ('wechat_notification_lock','')");
      await conn.execute("SELECT key_name FROM system_settings WHERE key_name='wechat_notification_lock' FOR UPDATE");
      const [rows] = await conn.execute('SELECT key_value FROM system_settings WHERE key_name=?', [key]);
      const currentRevision = rows.length ? JSON.parse(rows[0].key_value).revision || '' : '';
      if (req.body.revision !== currentRevision) throw Object.assign(new Error('配置已被其他人修改，请重新加载'), { statusCode: 409 });
      await conn.execute('INSERT INTO system_settings (key_name,key_value) VALUES (?,?) ON DUPLICATE KEY UPDATE key_value=VALUES(key_value)', [key, JSON.stringify({ ...config, revision })]);
    });
    await logAdminAction(req.user.id, 'configure_wechat_notification', 'system', null, { event: req.params.event, enabled: config.enabled, templateId: config.templateId });
    res.json({ code: 200, data: { ...config, revision }, message: '通知配置已保存' });
  } catch (error) {
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.statusCode ? error.message : '保存通知配置失败' });
  }
});

app.get('/api/admin/settings/wechat-notifications/logs', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  const page = Math.max(1, Math.min(10000, Number.parseInt(req.query.page, 10) || 1));
  const event = String(req.query.event || '');
  if (event && !WECHAT_NOTIFICATION_EVENTS.some(item => item.event === event)) return res.status(400).json({ code: 400, message: '未知通知类型' });
  const scope=userReadScope(req.user,'wechat_subscribe_logs.user_id');
  const where = `WHERE ${scope.sql}` + (event ? ' AND event=?' : '');
  const args = [...scope.params,...(event ? [event] : [])];
  const count = await get(`SELECT COUNT(*) AS total FROM wechat_subscribe_logs ${where}`, args);
  const rows = await query(`SELECT id,user_id,event,template_id,business_id,status,error_message,sent_at FROM wechat_subscribe_logs ${where} ORDER BY id DESC LIMIT 20 OFFSET ${(page - 1) * 20}`, args);
  res.json({ code: 200, data: { list: rows, total: Number(count.total), page } });
});

// 获取系统设置 API
app.get('/api/admin/settings', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const rows = await query('SELECT key_name, key_value FROM system_settings');
    const settings = {};
    const configured = {};
    rows.forEach(row => {
      if (isSecretSetting(row.key_name)) {
        settings[row.key_name] = '';
        configured[row.key_name] = Boolean(row.key_value);
        return;
      }
      let val = row.key_value;
      if (val === 'true') val = true;
      else if (val === 'false') val = false;
      else if (['booking_advance_days', 'booking_interval', 'deposit_amount', 'commission1', 'commission2', 'distribution_settle_days', 'min_withdraw', 'withdraw_fee_rate', 'backend_referral_retention_days'].includes(row.key_name) && String(val).trim() !== '' && Number.isFinite(Number(val))) val = Number(val);
      settings[row.key_name] = val;
    });
    if (settings.backend_referral_retention_days === undefined || settings.backend_referral_retention_days === '') {
      settings.backend_referral_retention_days = 7;
    }
    res.json({ code: 200, data: settings, configured });
  } catch (error) {
    console.error('Get Settings Error:', error);
    res.status(500).json({ code: 500, message: '获取设置失败' });
  }
});

// Keep old clients fail-closed; destructive maintenance is not a web operation.
for (const path of ['/api/admin/settings/reset-test-data', '/api/admin/settings/initialize-demo-data']) {
  app.post(path, authenticateToken, (req, res) => {
    res.status(410).json({ code: 410, message: '已移除在线清库及演示数据初始化功能' });
  });
}

app.get('/api/admin/settings/wechat-pay-check', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const data = await inspectWechatPayConfig();
    res.json({ code: 200, data });
  } catch (error) {
    console.error('Inspect WeChat pay config error:', error);
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '获取微信支付配置失败' });
  }
});

app.get('/api/admin/database/schema', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const [tableRows, columnRows] = await Promise.all([
      query(
        `SELECT
            TABLE_NAME AS table_name,
            TABLE_COMMENT AS table_comment,
            ENGINE AS engine,
            TABLE_ROWS AS table_rows,
            CREATE_TIME AS create_time,
            UPDATE_TIME AS update_time
         FROM information_schema.TABLES
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME ASC`
      ),
      query(
        `SELECT
            TABLE_NAME AS table_name,
            COLUMN_NAME AS column_name,
            COLUMN_TYPE AS column_type,
            DATA_TYPE AS data_type,
            IS_NULLABLE AS is_nullable,
            COLUMN_DEFAULT AS column_default,
            COLUMN_KEY AS column_key,
            EXTRA AS extra,
            COLUMN_COMMENT AS column_comment,
            ORDINAL_POSITION AS ordinal_position
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
         ORDER BY TABLE_NAME ASC, ORDINAL_POSITION ASC`
      )
    ]);

    const columnsByTable = columnRows.reduce((map, row) => {
      if (!map[row.table_name]) map[row.table_name] = [];
      map[row.table_name].push({
        name: row.column_name,
        type: row.column_type,
        dataType: row.data_type,
        nullable: row.is_nullable === 'YES',
        defaultValue: row.column_default,
        key: row.column_key || '',
        extra: row.extra || '',
        comment: row.column_comment || '',
        ordinalPosition: Number(row.ordinal_position || 0)
      });
      return map;
    }, {});

    const tables = tableRows.map((row) => ({
      name: row.table_name,
      comment: inferTableComment(row.table_name, row.table_comment),
      engine: row.engine || '',
      rowCount: Number(row.table_rows || 0),
      createTime: row.create_time,
      updateTime: row.update_time,
      columns: (columnsByTable[row.table_name] || []).map((column) => ({
        ...column,
        comment: inferColumnComment(column.name, column.comment)
      }))
    }));

    res.json({
      code: 200,
      data: {
        database: process.env.DB_NAME || '',
        tableCount: tables.length,
        tables
      }
    });
  } catch (error) {
    console.error('Fetch database schema error:', error);
    res.status(500).json({ code: 500, message: '获取数据库结构失败' });
  }
});

app.post('/api/admin/database/query', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  let sql = '';
  let operation = '';
  try {
    sql = normalizeSqlStatement(req.body?.sql);
    operation = resolveSqlOperation(sql);
    ensureReadonlySql(operation);
    const { rows } = await rawQuery(sql);
    const result = formatSqlExecutionResult(rows, operation);
    await logAdminAction(req.user.id, 'execute_sql', 'system', null, { operation, sql }, req.ip || null);
    res.json({
      code: 200,
      data: result
    });
  } catch (error) {
    console.error('Execute sql error:', error);
    await logAdminAction(
      req.user.id,
      'execute_sql',
      'system',
      null,
      { operation, sql },
      req.ip || null,
      'fail',
      error.message || 'SQL 执行失败'
    );
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || 'SQL 执行失败' });
  }
});

app.post('/api/admin/database/sync', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const result = await syncDatabaseSchema({ preview: req.body?.preview === true, planToken: req.body?.planToken });
    await logAdminAction(
      req.user.id,
      'sync_database_schema',
      'system',
      null,
      { preview: req.body?.preview === true, tableCount: result.tableCount, database: result.database, changes: result.changes, backupDatabase: result.backupDatabase },
      req.ip || null
    );
    res.json({
      code: 200,
      message: req.body?.preview === true ? '结构差异预览完成' : '数据库字段及约束已按当前代码同步并核验',
      data: result
    });
  } catch (error) {
    console.error('Sync database schema error:', error);
    await logAdminAction(
      req.user.id,
      'sync_database_schema',
      'system',
      null,
      {},
      req.ip || null,
      'fail',
      error.message || '结构同步失败'
    );
    res.status(error.statusCode || 500).json({
      code: error.statusCode || 500,
      message: error.message || '数据库结构自检与同步失败'
    });
  }
});

// 保存系统设置 API
app.post('/api/admin/settings', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const updates = req.body;
    if (!updates || Array.isArray(updates) || typeof updates !== 'object') {
      return res.status(400).json({ code: 400, message: '设置格式不正确' });
    }
    await transaction(async (conn) => {
      for (const [key, val] of Object.entries(updates)) {
        if (key.startsWith('wechat_notification_')) throw Object.assign(new Error('请通过微信通知配置页面修改'), { statusCode: 400 });
        if (isSecretSetting(key) && !String(val ?? '').trim()) continue;
        if (val === null || val === undefined || typeof val === 'object') {
          throw Object.assign(new Error('配置值不能为空或对象'), { statusCode: 400 });
        }
        if (key === 'auto_approve_withdraw' && val !== false && val !== 'false') {
          throw Object.assign(new Error('自动提现尚未接入，必须人工审核和真实打款'), { statusCode: 400 });
        }
        if (['distribution_settle_days', 'min_withdraw', 'withdraw_fee_rate', 'commission1', 'commission2', 'deposit_amount', 'booking_interval', 'backend_referral_retention_days'].includes(key) && (typeof val === 'boolean' || String(val).trim() === '')) {
          throw Object.assign(new Error('财务及预约数值必须明确填写'), { statusCode: 400 });
        }
        let strVal = String(val);
        if (['commission1', 'commission2'].includes(key)) {
          if (!Number.isFinite(Number(val)) || Number(val) < 0 || Number(val) > 100) throw Object.assign(new Error('佣金比例必须在0-100之间'), { statusCode: 400 });
        } else if (key === 'deposit_amount') {
          if (!Number.isSafeInteger(Number(val)) || Number(val) < 0) throw Object.assign(new Error('保证金必须为非负整数分'), { statusCode: 400 });
        } else if (key === 'distribution_settle_days') {
          const days = Number(val);
          if (!Number.isInteger(days) || days < 0 || days > 365) {
            const err = new Error('分销佣金结算天数需为0-365之间的整数');
            err.statusCode = 400;
            throw err;
          }
          strVal = String(days);
        } else if (key === 'min_withdraw') {
          const minWithdraw = Number(val);
          if (!Number.isFinite(minWithdraw) || minWithdraw <= 0 || minWithdraw > 1000000) {
            const err = new Error('最低提现金额必须大于0且不超过1000000');
            err.statusCode = 400;
            throw err;
          }
          strVal = String(minWithdraw);
        } else if (key === 'withdraw_fee_rate') {
          const feeRate = Number(val);
          if (!Number.isFinite(feeRate) || feeRate < 0 || feeRate >= 100) {
            const err = new Error('提现手续费率必须大于等于0且小于100');
            err.statusCode = 400;
            throw err;
          }
          strVal = String(feeRate);
        } else if (key === 'booking_interval') {
          const minutes = Number(val);
          if (!Number.isInteger(minutes) || minutes <= 0 || minutes > 240) {
            const err = new Error('预约时段间隔需为1-240之间的整数分钟');
            err.statusCode = 400;
            throw err;
          }
          strVal = String(minutes);
        } else if (key === 'backend_referral_retention_days') {
          const days = Number(val);
          if (!Number.isInteger(days) || days < 0 || days > 3650) {
            const err = new Error('后台推广码保留期限需为0-3650之间的整数天（0表示永久）');
            err.statusCode = 400;
            throw err;
          }
          strVal = String(days);
        } else if (key === 'wecom_appointment_notify_enabled') {
          strVal = (val === true || val === 'true') ? 'true' : 'false';
        } else if (key === 'wecom_appointment_webhook_url') {
          const check = validateWecomWebhookUrl(val);
          if (!check.valid) {
            throw Object.assign(new Error(check.message), { statusCode: 400 });
          }
          strVal = check.url;
        }
        await conn.execute(
          'INSERT INTO system_settings (key_name, key_value) VALUES (?, ?) ON DUPLICATE KEY UPDATE key_value = ?',
          [key, strVal, strVal]
        );
      }
    });
    await logAdminAction(req.user.id, 'update_settings', 'system', null, { keys: Object.keys(updates) }, req.ip || null);
    res.json({ code: 200, message: '设置保存成功' });
  } catch (error) {
    console.error('Update Settings Error:', error);
    await logAdminAction(req.user.id, 'update_settings', 'system', null, { keys: Object.keys(req.body || {}) }, req.ip || null, 'fail', error.message || '保存设置失败');
    res.status(error.statusCode || 500).json({ code: error.statusCode || 500, message: error.message || '保存设置失败' });
  }
});

app.post('/api/admin/settings/wecom-test', authenticateToken, async (req, res) => {
  if (!ensureOperationPermission(req, res)) return;
  try {
    const inputUrl = String(req.body?.webhook_url || '').trim();
    const { webhookUrl: savedUrl } = await getWecomAppointmentConfig();
    const targetUrl = inputUrl || savedUrl;
    const check = validateWecomWebhookUrl(targetUrl);
    if (!check.valid) {
      return res.status(400).json({ code: 400, message: check.message });
    }
    const nowText = new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false
    }).format(new Date());
    await postWecomWebhook(check.url, {
      msgtype: 'markdown',
      markdown: {
        content: [
          '**企业微信预约提醒测试消息**',
          `> 状态：<font color="info">连接正常</font>`,
          `> 触发说明：当预约完成支付或确认收款后，将自动推送预约详情至此群`,
          `> 发送时间：${nowText}`
        ].join('\n')
      }
    });
    res.json({ code: 200, message: '测试消息已发送至企业微信群' });
  } catch (error) {
    console.error('WeCom test webhook error:', error);
    res.status(502).json({ code: 502, message: error.message || '企业微信测试发送失败' });
  }
});

export default app;
