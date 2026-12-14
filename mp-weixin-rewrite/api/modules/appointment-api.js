const { request } = require('../request');

function getAppointments(query) {
  return request({ url: '/appointments', method: 'GET', data: query, failMessage: '加载预约列表失败' });
}

function getAppointmentDetail(appointmentId) {
  return request({ url: '/appointments/' + appointmentId, method: 'GET', failMessage: '加载预约详情失败' });
}

function createAppointment(data) {
  const referral = require('../../common/utils/backend-referral');
  const submittedReferral = referral.snapshot();
  const referralCode = submittedReferral?.code;
  return request({ url: '/appointments', method: 'POST', data: { ...data, referralCode }, failMessage: '创建预约失败' })
    .catch(error => {
      if (error.data?.referralInvalid) referral.clearSnapshot(submittedReferral);
      throw error;
    });
}

function cancelAppointment(appointmentId, reason) {
  return request({ url: '/appointments/' + appointmentId + '/cancel', method: 'POST', data: { reason }, failMessage: '取消预约失败' });
}

function rescheduleAppointment(appointmentId, data) {
  return request({ url: '/appointments/' + appointmentId + '/reschedule', method: 'POST', data, failMessage: '改约失败' });
}

function payAppointmentDeposit(appointmentId) {
  return request({ url: '/appointments/' + appointmentId + '/pay', method: 'POST', failMessage: '支付预约定金失败' });
}

function releaseAppointmentPayment(appointmentId, paymentAttemptToken) {
  return request({
    url: '/appointments/' + encodeURIComponent(appointmentId) + '/release-pay',
    method: 'POST',
    data: { paymentAttemptToken },
  });
}

function confirmAppointmentPayment(appointmentId) {
  return request({ url: '/appointments/' + appointmentId + '/confirm-pay', method: 'POST', failMessage: '确认预约支付失败' });
}

function submitAppointmentEvaluation(appointmentId, data) {
  return request({ url: '/appointments/' + appointmentId + '/evaluation', method: 'POST', data, failMessage: '提交就诊评价失败' });
}

function getBookingSettings() {
  return request({ url: '/settings/booking', method: 'GET', failMessage: '加载预约设置失败' })
    .then((res) => {
      const days = res && res.data ? res.data.backendReferralRetentionDays : res?.backendReferralRetentionDays;
      if (days !== undefined) {
        try {
          require('../../common/utils/backend-referral').setRetentionDays(days);
        } catch (e) {}
      }
      return res;
    });
}

function recordVisitReminderAuthorization(appointmentId, templateId) {
  return request({
    url: '/appointments/' + encodeURIComponent(appointmentId) + '/visit-reminder-authorization',
    method: 'POST',
    data: { templateId },
    failMessage: '保存就诊提醒订阅结果失败',
  });
}

module.exports = {
  getAppointments,
  getAppointmentDetail,
  createAppointment,
  cancelAppointment,
  rescheduleAppointment,
  payAppointmentDeposit,
  releaseAppointmentPayment,
  confirmAppointmentPayment,
  submitAppointmentEvaluation,
  getBookingSettings,
  recordVisitReminderAuthorization
};
