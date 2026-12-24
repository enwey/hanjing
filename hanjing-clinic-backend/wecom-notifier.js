import https from 'node:https';
import { get } from './db.js';

const WECOM_TIMEOUT_MS = 5000;
const NOTIFY_DEDUP_TTL_MS = 10 * 60 * 1000;
const notifiedAppointments = new Map();

function pruneDedupCache(now = Date.now()) {
  for (const [key, expiresAt] of notifiedAppointments.entries()) {
    if (expiresAt <= now) notifiedAppointments.delete(key);
  }
}

export function validateWecomWebhookUrl(rawUrl) {
  const value = String(rawUrl || '').trim();
  if (!value) return { valid: false, message: '请填写企业微信群机器人 Webhook 地址' };
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return { valid: false, message: 'Webhook 地址格式不正确' };
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'qyapi.weixin.qq.com' || !parsed.pathname.startsWith('/cgi-bin/webhook/send')) {
    return { valid: false, message: '请填写有效的企业微信群机器人 Webhook 地址（https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...）' };
  }
  if (!parsed.searchParams.get('key')) {
    return { valid: false, message: 'Webhook 地址缺少 key 参数' };
  }
  return { valid: true, url: parsed.toString() };
}

export async function getWecomAppointmentConfig() {
  const enabledRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'wecom_appointment_notify_enabled'`);
  const webhookRow = await get(`SELECT key_value FROM system_settings WHERE key_name = 'wecom_appointment_webhook_url'`);
  const envUrl = String(process.env.WECOM_APPOINTMENT_WEBHOOK_URL || '').trim();
  const dbUrl = String(webhookRow?.key_value || '').trim();
  const webhookUrl = dbUrl || envUrl;
  const enabled = enabledRow
    ? enabledRow.key_value === 'true'
    : Boolean(envUrl);
  return { enabled, webhookUrl };
}

export function postWecomWebhook(webhookUrl, payload) {
  const check = validateWecomWebhookUrl(webhookUrl);
  if (!check.valid) {
    return Promise.reject(new Error(check.message));
  }
  const body = JSON.stringify(payload);
  const urlObj = new URL(check.url);

  return new Promise((resolve, reject) => {
    const req = https.request(
      {
        hostname: urlObj.hostname,
        port: 443,
        path: urlObj.pathname + urlObj.search,
        method: 'POST',
        timeout: WECOM_TIMEOUT_MS,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body)
        }
      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          raw += chunk;
        });
        res.on('end', () => {
          try {
            const parsed = JSON.parse(raw || '{}');
            if (res.statusCode >= 200 && res.statusCode < 300 && parsed.errcode === 0) {
              resolve(parsed);
            } else {
              reject(new Error(parsed.errmsg || `企业微信返回错误 (${res.statusCode})`));
            }
          } catch {
            reject(new Error(`企业微信响应解析失败 (${res.statusCode})`));
          }
        });
      }
    );

    req.on('timeout', () => {
      req.destroy(new Error('企业微信 Webhook 请求超时'));
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function formatMoneyFen(fen) {
  return `¥${(Number(fen || 0) / 100).toFixed(2)}`;
}

function formatDateText(value) {
  if (value instanceof Date) {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(value);
  }
  return String(value || '').slice(0, 10);
}

function maskPhone(phone) {
  const text = String(phone || '').trim();
  if (/^\d{11}$/.test(text)) {
    return `${text.slice(0, 3)}****${text.slice(7)}`;
  }
  return text;
}

function formatAppointmentSource(source) {
  if (source === 'mini_app') return '小程序';
  if (source === 'walk_in') return '后台代约/前台';
  return source || '未知渠道';
}

function formatAppointmentType(type) {
  if (type === 'first_visit' || type === 'initial') return '初诊';
  if (type === 'follow_up' || type === 'revisit') return '复诊';
  return type || '常规预约';
}

export function buildAppointmentPaidMarkdown(appt, paymentLabel = '已支付') {
  const consultFee = Number(appt.consult_fee || 0);
  const depositAmount = Number(appt.deposit_amount || 0);
  const totalAmount = consultFee + depositAmount;
  const amountText = totalAmount > 0
    ? `${formatMoneyFen(totalAmount)}（挂号费 ${formatMoneyFen(consultFee)} + 定金 ${formatMoneyFen(depositAmount)}）`
    : '¥0.00（免支付预约）';
  const patientPhone = maskPhone(appt.patient_phone);
  const patientDisplay = patientPhone ? `${appt.patient_name || '就诊人'}（${patientPhone}）` : (appt.patient_name || '就诊人');
  const lines = [
    `**新预约提醒（${paymentLabel}）**`,
    `> 预约单号：<font color="info">${appt.appointment_no || `#${appt.id}`}</font>`,
    `> 就诊人：${patientDisplay}`,
    `> 就诊门店：${appt.store_name || '默认门店'}`,
    `> 预约医生：${appt.doctor_name || '未指定'}`,
    `> 就诊时间：${formatDateText(appt.appointment_date)} ${appt.appointment_time || ''}`.trim(),
    `> 预约类型：${formatAppointmentType(appt.type)}`,
    `> 支付金额：<font color="warning">${amountText}</font>`,
    `> 预约渠道：${formatAppointmentSource(appt.source)}`
  ];
  const symptom = String(appt.symptom_desc || '').trim();
  if (symptom) {
    lines.push(`> 症状备注：${symptom.slice(0, 120)}`);
  }
  return lines.join('\n');
}

export async function sendWecomAppointmentPaidNotification(appointmentId, options = {}) {
  const id = Number(appointmentId);
  if (!Number.isInteger(id) || id <= 0) return false;

  const now = Date.now();
  pruneDedupCache(now);
  const existingExpiry = notifiedAppointments.get(id);
  if (existingExpiry && existingExpiry > now) {
    return false;
  }

  const { enabled, webhookUrl } = await getWecomAppointmentConfig();
  if (!enabled || !webhookUrl) return false;

  const appt = await get(
    `SELECT a.id, a.appointment_no, a.appointment_date, a.appointment_time, a.type, a.status,
            a.symptom_desc, a.source, a.doctor_name, a.store_name, a.consult_fee, a.deposit_amount,
            p.name AS patient_name, p.phone AS patient_phone
     FROM appointments a
     LEFT JOIN patients p ON p.id = a.patient_id
     WHERE a.id = ? AND a.status IN ('pending', 'confirmed', 'arrived')`,
    [id]
  );
  if (!appt) return false;

  notifiedAppointments.set(id, now + NOTIFY_DEDUP_TTL_MS);
  try {
    const content = buildAppointmentPaidMarkdown(appt, options.paymentLabel || '已支付');
    await postWecomWebhook(webhookUrl, {
      msgtype: 'markdown',
      markdown: { content }
    });
    return true;
  } catch (error) {
    notifiedAppointments.delete(id);
    throw error;
  }
}

export function triggerWecomAppointmentPaidNotification(appointmentId, options = {}) {
  const id = Number(appointmentId);
  if (!Number.isInteger(id) || id <= 0) return;
  setTimeout(() => {
    sendWecomAppointmentPaidNotification(id, options).catch((error) => {
      console.error('[WeCom] Failed to send appointment paid notification:', id, error?.message || error);
    });
  }, 50);
}
