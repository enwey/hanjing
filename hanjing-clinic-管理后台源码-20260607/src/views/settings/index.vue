<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { MessagePlugin } from 'tdesign-vue-next'
import request from '@/utils/request'

const router = useRouter()
const settingsLoaded = ref(false)
const saving = ref(false)
const secretConfigured = ref<Record<string, boolean>>({})

// 1. 预约设置
const bookingAdvanceDays = ref<number | null>(null)
const defaultBookingHours = '09:00 - 18:00'
const bookingHours = ref(defaultBookingHours)
const bookingInterval = ref<number | null>(null)
const bookingCancelLimit = ref('')
const requireDeposit = ref(false)
const depositAmount = ref<number | null>(null)

const cancelLimitOptions = [
  { label: '就诊前2小时', value: '就诊前2小时' },
  { label: '就诊前4小时', value: '就诊前4小时' },
  { label: '就诊前1天', value: '就诊前1天' }
]

// 2. 分销设置
const distributionSettleDays = ref<number | null>(null)
const minWithdraw = ref<number | null>(null)
const withdrawFeeRate = ref<number | null>(null)
const backendReferralRetentionDays = ref<number | null>(7)
const enableDistribution = ref(false)
const autoApproveWithdraw = ref(false)

// 3. 企业微信提醒设置
const wecomAppointmentNotifyEnabled = ref(false)
const wecomAppointmentWebhookUrl = ref('')
const testingWecom = ref(false)

// 4. 支付配置
const wechatPayAppId = ref('')
const wechatPayMchId = ref('')
const wechatPaySerialNo = ref('')
const wechatPayPrivateKey = ref('')
const wechatPayApiV3Key = ref('')
const wechatPayApiV2Key = ref('')
const wechatPayNotifyUrl = ref('')
const wechatPayAppointmentNotifyUrl = ref('')
const wechatPayRefundNotifyUrl = ref('')
const wechatPayPlatformCert = ref('')

// 4. 权限管理 (角色表格数据)

async function loadSettings() {
  settingsLoaded.value = false
  try {
    const res: any = await request.get('/api/admin/settings')
    if (res && res.code === 200 && res.data) {
      const data = res.data
      secretConfigured.value = res.configured || {}
      bookingAdvanceDays.value = (data.booking_advance_days != null && data.booking_advance_days !== '') ? Number(data.booking_advance_days) : 7
      bookingHours.value = String(data.booking_hours ?? '').trim() || defaultBookingHours
      bookingInterval.value = (data.booking_interval != null && data.booking_interval !== '') ? Number(data.booking_interval) : 30
      bookingCancelLimit.value = String(data.booking_cancel_limit ?? '').trim() || '就诊前2小时'
      requireDeposit.value = data.require_deposit ?? false
      depositAmount.value = data.deposit_amount == null ? null : (data.deposit_amount / 100)

      distributionSettleDays.value = data.distribution_settle_days ?? null
      minWithdraw.value = data.min_withdraw ?? null
      withdrawFeeRate.value = data.withdraw_fee_rate ?? null
      backendReferralRetentionDays.value = data.backend_referral_retention_days ?? 7
      enableDistribution.value = data.enable_distribution ?? false
      autoApproveWithdraw.value = false

      wecomAppointmentNotifyEnabled.value = data.wecom_appointment_notify_enabled ?? false
      wecomAppointmentWebhookUrl.value = data.wecom_appointment_webhook_url ?? ''

      wechatPayAppId.value = data.wechat_pay_app_id ?? ''
      wechatPayMchId.value = data.wechat_pay_mch_id ?? ''
      wechatPaySerialNo.value = data.wechat_pay_serial_no ?? ''
      wechatPayPrivateKey.value = data.wechat_pay_private_key ?? ''
      wechatPayApiV3Key.value = data.wechat_pay_api_v3_key ?? ''
      wechatPayApiV2Key.value = data.wechat_pay_api_v2_key ?? ''
      wechatPayNotifyUrl.value = data.wechat_pay_notify_url ?? ''
      wechatPayAppointmentNotifyUrl.value = data.wechat_pay_appointment_notify_url ?? ''
      wechatPayRefundNotifyUrl.value = data.wechat_pay_refund_notify_url ?? ''
      wechatPayPlatformCert.value = data.wechat_pay_platform_cert ?? ''
      settingsLoaded.value = true
    }
  } catch (err) {
    console.error('加载系统设置失败', err)
    MessagePlugin.error('加载系统设置失败')
  }
}
onMounted(loadSettings)

async function handleSaveAll() {
  if (!settingsLoaded.value || saving.value) return
  if (enableDistribution.value && [distributionSettleDays.value, minWithdraw.value, withdrawFeeRate.value].some(value => value === null)) {
    MessagePlugin.warning('请先完整填写分销财务配置')
    return
  }
  if (backendReferralRetentionDays.value === null || !Number.isInteger(Number(backendReferralRetentionDays.value)) || Number(backendReferralRetentionDays.value) < 0 || Number(backendReferralRetentionDays.value) > 3650) {
    MessagePlugin.warning('后台推广码保留期限需为 0-3650 之间的整数天（0 表示永久）')
    return
  }
  if (wecomAppointmentNotifyEnabled.value && !wecomAppointmentWebhookUrl.value.trim() && !secretConfigured.value.wecom_appointment_webhook_url) {
    MessagePlugin.warning('开启企业微信提醒前，请先填写群机器人 Webhook 地址')
    return
  }
  saving.value = true
  try {
    const payload = {
      booking_advance_days: bookingAdvanceDays.value,
      booking_hours: bookingHours.value,
      booking_interval: bookingInterval.value,
      booking_cancel_limit: bookingCancelLimit.value,
      require_deposit: requireDeposit.value,
      deposit_amount: depositAmount.value == null ? null : Math.round(depositAmount.value * 100),

      distribution_settle_days: distributionSettleDays.value,
      min_withdraw: minWithdraw.value,
      withdraw_fee_rate: withdrawFeeRate.value,
      backend_referral_retention_days: backendReferralRetentionDays.value,
      enable_distribution: enableDistribution.value,
      auto_approve_withdraw: autoApproveWithdraw.value,

      wecom_appointment_notify_enabled: wecomAppointmentNotifyEnabled.value,
      wecom_appointment_webhook_url: wecomAppointmentWebhookUrl.value.trim(),

      wechat_pay_app_id: wechatPayAppId.value,
      wechat_pay_mch_id: wechatPayMchId.value,
      wechat_pay_serial_no: wechatPaySerialNo.value,
      wechat_pay_private_key: wechatPayPrivateKey.value,
      wechat_pay_api_v3_key: wechatPayApiV3Key.value,
      wechat_pay_api_v2_key: wechatPayApiV2Key.value,
      wechat_pay_notify_url: wechatPayNotifyUrl.value,
      wechat_pay_appointment_notify_url: wechatPayAppointmentNotifyUrl.value,
      wechat_pay_refund_notify_url: wechatPayRefundNotifyUrl.value,
      wechat_pay_platform_cert: wechatPayPlatformCert.value
    }
    const res: any = await request.post('/api/admin/settings', Object.fromEntries(Object.entries(payload).filter(([, value]) => value !== null)))
    if (res && res.code === 200) {
      MessagePlugin.success('系统设置已成功保存')
      await loadSettings()
    }
  } catch (err) {
    console.error('保存系统设置失败', err)
    MessagePlugin.error('保存系统设置失败')
  } finally {
    saving.value = false
  }
}

function handleReset() {
  loadSettings()
}

async function handleTestWecom() {
  if (testingWecom.value) return
  if (!wecomAppointmentWebhookUrl.value.trim() && !secretConfigured.value.wecom_appointment_webhook_url) {
    MessagePlugin.warning('请先填写或保存企业微信群机器人 Webhook 地址')
    return
  }
  testingWecom.value = true
  try {
    const res: any = await request.post('/api/admin/settings/wecom-test', {
      webhook_url: wecomAppointmentWebhookUrl.value.trim() || undefined
    })
    if (res && res.code === 200) {
      MessagePlugin.success(res.message || '测试消息已发送至企业微信群')
    }
  } catch (err: any) {
    console.error('企业微信测试发送失败', err)
    MessagePlugin.error(err?.response?.data?.message || err?.message || '企业微信测试发送失败')
  } finally {
    testingWecom.value = false
  }
}



</script>

<template>
  <div class="page-container">
    <!-- Header -->
    <div class="page-title-row">
      <div>
        <div class="page-title">系统设置</div>
        <div class="page-title-sub">配置系统参数与业务规则</div>
      </div>
      <div class="mobile-detail-actions" style="display: flex; gap: 10px; align-items: center;">
        <button class="btn btn-outline" @click="handleReset" :disabled="saving" style="padding: 0 24px; height: 36px;">重新加载</button>
        <button v-permission="'settings:edit'" class="btn btn-primary" @click="handleSaveAll" :disabled="!settingsLoaded || saving" style="padding: 0 32px; height: 36px;">保存设置</button>
      </div>
    </div>

    <!-- 2x2 Grid Panels -->
    <div class="card-grid-2">
      <!-- Panel 1: 预约设置 -->
      <div class="panel" style="margin: 0;">
        <div class="panel-header">
          <div class="panel-title"><AppIcon name="calendar" />  预约设置</div>
        </div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label">预约提前天数<span class="required">*</span></label>
              <input type="number" class="form-control" v-model.number="bookingAdvanceDays" min="1" max="30">
            </div>
            <div class="form-group">
              <label class="form-label">每日可约时段</label>
              <input type="text" class="form-control" v-model="bookingHours" :placeholder="defaultBookingHours">
            </div>
            <div class="form-group">
              <label class="form-label">时段间隔（分钟）</label>
              <input type="number" class="form-control" v-model.number="bookingInterval" min="5" max="120" step="5">
            </div>
            <div class="form-group">
              <label class="form-label">取消预约截止</label>
              <t-select v-model="bookingCancelLimit" placeholder="请选择">
                <t-option v-for="opt in cancelLimitOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
              </t-select>
            </div>
            <div class="form-group full">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <label class="form-label" style="margin-bottom: 0;">预约需支付定金</label>
                <label class="switch">
                  <input type="checkbox" v-model="requireDeposit">
                  <span class="switch-slider"></span>
                </label>
              </div>
            </div>
            <div class="form-group" v-if="requireDeposit">
              <label class="form-label">定金金额（元）<span class="required">*</span></label>
              <div class="input-group">
                <span class="input-prefix">¥</span>
                <input type="number" class="form-control-inner" v-model.number="depositAmount" min="0" step="0.01">
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Panel 2: 分销设置 -->
      <div class="panel" style="margin: 0;">
        <div class="panel-header">
          <div class="panel-title"><AppIcon name="money" />  分销设置</div>
        </div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="form-group">
              <label class="form-label">最低提现金额</label>
              <div class="input-group">
                <span class="input-prefix">¥</span>
                <input type="number" class="form-control-inner" v-model.number="minWithdraw" min="10">
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">提现手续费率</label>
              <div class="input-group">
                <input type="number" class="form-control-inner form-control-inner-suffix" v-model.number="withdrawFeeRate" min="0" max="10" step="0.1">
                <span class="input-suffix">%</span>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">佣金结算天数</label>
              <div class="input-group">
                <input type="number" class="form-control-inner form-control-inner-suffix" v-model.number="distributionSettleDays" min="0" step="1">
                <span class="input-suffix">天</span>
              </div>
            </div>
            <div class="form-group">
              <label class="form-label">后台推广码保留期限</label>
              <div class="input-group">
                <input type="number" class="form-control-inner form-control-inner-suffix" v-model.number="backendReferralRetentionDays" min="0" max="3650" step="1">
                <span class="input-suffix">天</span>
              </div>
              <small style="color: #6B7280; font-size: 12px;">0 表示永久有效，默认 7 天</small>
            </div>
            <div class="form-group full">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <label class="form-label" style="margin-bottom: 0;">开启分销功能</label>
                <label class="switch">
                  <input type="checkbox" v-model="enableDistribution">
                  <span class="switch-slider"></span>
                </label>
              </div>
            </div>
            <div class="form-group full">
              <div style="display: flex; justify-content: space-between; align-items: center;">
                <label class="form-label" style="margin-bottom: 0;">自动审核提现</label>
                <label class="switch">
                  <input type="checkbox" v-model="autoApproveWithdraw" disabled title="尚未接入真实自动打款">
                  <span class="switch-slider"></span>
                </label>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Panel 3: 企业微信预约提醒 -->
      <div class="panel wecom-panel" style="margin: 0;">
        <div class="panel-header">
          <div class="panel-title"><AppIcon name="bell" />  企业微信预约提醒</div>
          <span v-if="secretConfigured.wecom_appointment_webhook_url" class="wecom-badge">已配置 Webhook</span>
        </div>
        <div class="panel-body">
          <div class="form-grid">
            <div class="form-group full">
              <div style="display: flex; justify-content: space-between; align-items: center; gap: 12px;">
                <div>
                  <label class="form-label" style="margin-bottom: 2px;">开启预约支付后企业微信提醒</label>
                  <small style="color: #6B7280; font-size: 12px;">小程序线上支付、免支付预约及后台/收银台确认收款后自动推送至企业微信群</small>
                </div>
                <label class="switch" style="flex-shrink: 0;">
                  <input type="checkbox" v-model="wecomAppointmentNotifyEnabled">
                  <span class="switch-slider"></span>
                </label>
              </div>
            </div>
            <div class="form-group full">
              <label class="form-label">群机器人 Webhook 地址</label>
              <div class="wecom-webhook-row">
                <input
                  type="text"
                  class="form-control"
                  v-model="wecomAppointmentWebhookUrl"
                  :placeholder="secretConfigured.wecom_appointment_webhook_url ? '已配置 Webhook（留空保持不变，如需更换请粘贴新地址）' : 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...'"
                >
                <button
                  type="button"
                  class="btn btn-outline wecom-test-btn"
                  @click="handleTestWecom"
                  :disabled="testingWecom"
                >
                  {{ testingWecom ? '发送中...' : '测试发送' }}
                </button>
              </div>
              <small style="color: #6B7280; font-size: 12px;">在企业微信群中添加「群机器人」并复制 Webhook 地址；未配置时可由服务端环境变量兜底</small>
            </div>
          </div>
        </div>
      </div>

    </div>
  </div>
</template>

<style scoped>
.wecom-panel {
  grid-column: 1 / -1;
}
.wecom-badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  color: #15803D;
  background: #DCFCE7;
}
.wecom-webhook-row {
  display: flex;
  gap: 10px;
  align-items: center;
}
.wecom-webhook-row .form-control {
  flex: 1;
  min-width: 0;
}
.wecom-test-btn {
  flex-shrink: 0;
  height: 36px;
  padding: 0 18px;
  white-space: nowrap;
}
.card-grid-2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 20px;
  margin-bottom: 20px;
}
@media (max-width: 1024px) {
  .card-grid-2 {
    grid-template-columns: 1fr;
  }
}
.panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 20px;
  border-bottom: 1px solid #F3F4F6;
}
.panel-title {
  font-size: 15px;
  font-weight: 700;
  color: #111827;
}
.panel-body {
  padding: 20px;
}

/* === 表单样式 === */
.form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px 16px;
}
.form-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  width: 100%;
}
.form-group :deep(.t-select__wrap),
.form-group :deep(.t-input__wrap),
.form-group :deep(.t-input),
.form-group :deep(.t-input__inner) {
  width: 100%;
  min-width: 0;
}
.form-group.full {
  grid-column: span 2;
}
.form-label {
  display: block;
  font-size: 13px;
  font-weight: 600;
  color: #374151;
}
.form-control {
  width: 100%;
  min-width: 0;
  padding: 8px 12px;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  font-size: 13px;
  color: #1F2937;
  outline: none;
  background: #fff;
  transition: all 150ms ease;
  height: 36px;
  box-sizing: border-box;
}
.form-control:focus {
  border-color: var(--primary-500);
  box-shadow: 0 0 0 2px rgba(59, 107, 245, 0.1);
}
.form-control:hover {
  border-color: #BCCFFF;
}
select.form-control {
  appearance: auto;
}
.required {
  color: #EF4444;
  margin-left: 2px;
}

/* === 开关 === */
.switch { position: relative; width: 40px; height: 22px; cursor: pointer; display: inline-block; }
.switch input { display: none; }
.switch-slider {
  position: absolute; inset: 0; background: #E5E7EB;
  border-radius: 11px; transition: 200ms;
}
.switch-slider::before {
  content: ''; position: absolute; width: 18px; height: 18px;
  border-radius: 50%; background: #fff; top: 2px; left: 2px;
  transition: 200ms; box-shadow: 0 1px 3px rgba(0,0,0,0.15);
}
.switch input:checked + .switch-slider { background: var(--primary-500); }
.switch input:checked + .switch-slider::before { transform: translateX(18px); }

/* === 通知选项 === */
.notify-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 12px 16px;
  background: #F9FAFB;
  border: 1px solid #F3F4F6;
  border-radius: 8px;
  transition: all 150ms ease;
}
.notify-item:hover {
  background: #F3F4F6;
  border-color: #E5E7EB;
  transform: translateY(-1px);
  box-shadow: 0 2px 4px rgba(0, 0, 0, 0.02);
}

/* === 输入框组 (前缀/后缀) === */
.template-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
}
.textarea-control {
  min-height: 96px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
}
@media (max-width: 768px) {
  .page-container,
  .card-grid-2,
  .panel,
  .form-group,
  .input-group,
  .form-control,
  .form-control-inner {
    min-width: 0;
  }
  .card-grid-2 {
    gap: 12px;
    margin-bottom: 0;
  }
  .panel-header {
    padding: 12px 14px;
  }
  .panel-body {
    padding: 14px !important;
  }
  .form-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr)) !important;
    gap: 12px 10px !important;
  }
  .form-group.full {
    grid-column: span 2;
  }
  .form-control,
  .form-control-inner {
    font-size: 14px;
    min-width: 0;
  }
  .form-control-inner {
    width: 0;
  }
  .template-grid {
    grid-template-columns: 1fr;
  }
  .wecom-webhook-row {
    flex-direction: column;
    align-items: stretch;
  }
  .wecom-test-btn {
    width: 100%;
  }
}

.input-group {
  display: flex;
  align-items: center;
  border: 1px solid #D1D5DB;
  border-radius: 8px;
  background: #fff;
  transition: all 150ms ease;
  height: 36px;
  width: 100%;
  box-sizing: border-box;
}
.input-group:focus-within {
  border-color: var(--primary-500);
  box-shadow: 0 0 0 2px rgba(59, 107, 245, 0.1);
}
.input-group:hover {
  border-color: #BCCFFF;
}
.input-prefix {
  padding-left: 12px;
  color: #9CA3AF;
  font-size: 14px;
  user-select: none;
  display: flex;
  align-items: center;
}
.input-suffix {
  padding-right: 12px;
  color: #9CA3AF;
  font-size: 14px;
  user-select: none;
  display: flex;
  align-items: center;
}
.form-control-inner {
  flex: 1;
  width: 0;
  min-width: 0;
  border: none;
  outline: none;
  background: transparent;
  padding: 8px 12px;
  font-size: 13px;
  color: #1F2937;
  height: 100%;
  box-sizing: border-box;
}
.input-group .input-prefix + .form-control-inner {
  padding-left: 4px;
}
.form-control-inner-suffix {
  padding-right: 4px;
}
</style>
