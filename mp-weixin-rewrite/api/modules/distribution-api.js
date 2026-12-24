const { request } = require('../request');

function getDistributorInfo() {
  return request({ url: '/distribution/info', method: 'GET', failMessage: '加载分销信息失败' });
}

function openDistribution() {
  return request({ url: '/distribution/open', method: 'POST', failMessage: '开通分销失败' });
}

function getDistributionInviteInfo(query) {
  return request({ url: '/distribution/invite-info', method: 'GET', data: query, failMessage: '加载邀请信息失败' });
}

// Both app lifecycle and login completion use this module instance.
const bindingFlights = new Map();
function bindDistribution(inviteCode) {
  const accessToken = wx.getStorageSync('access_token') || '';
  const key = JSON.stringify([accessToken, inviteCode]);
  if (bindingFlights.has(key)) return bindingFlights.get(key);
  // Defer dispatch so the flight is registered before request callbacks can run.
  const flight = Promise.resolve().then(() => {
    if ((wx.getStorageSync('access_token') || '') !== accessToken) return;
    return request({
      url: '/distribution/bind', method: 'POST', data: { inviteCode }, failMessage: '绑定邀请关系失败'
    });
  }).finally(() => {
    if (bindingFlights.get(key) === flight) bindingFlights.delete(key);
  });
  bindingFlights.set(key, flight);
  return flight;
}

function getDistributionRules() {
  return request({ url: '/distribution/rules', method: 'GET', failMessage: '加载分销规则失败' });
}

function getDistributionProducts() {
  return request({ url: '/distribution/products', method: 'GET', failMessage: '加载分销商品失败' });
}

function getDistributionOrders(query) {
  return request({ url: '/distribution/orders', method: 'GET', data: query, failMessage: '加载分销订单失败' });
}

function getDistributionCommissions(query) {
  return request({ url: '/distribution/commissions', method: 'GET', data: query, failMessage: '加载佣金记录失败' });
}

function getDistributionCommissionStats() {
  return request({ url: '/distribution/commission-stats', method: 'GET', failMessage: '加载佣金统计失败' });
}

function getTeamMembers(query) {
  return request({ url: '/distribution/team', method: 'GET', data: query, failMessage: '加载团队成员失败' });
}

function getWechatWithdrawAuthorization(prepare = false) {
  return request({
    url: '/distribution/withdraw-wechat-authorization',
    method: prepare ? 'POST' : 'GET',
    failMessage: '查询微信收款授权失败'
  });
}

function applyWithdraw(amount, method, bankInfo, bankCardId, wechatDetails) {
  return request({ url: '/distribution/withdraw', method: 'POST', data: { amount, method, bankInfo, bankCardId, ...wechatDetails }, failMessage: '申请提现失败' });
}

function getWithdrawBankCards() {
  return request({ url: '/distribution/withdraw-bank-cards', method: 'GET', failMessage: '加载历史银行卡失败' });
}

function updateWithdrawBankCard(id, bankInfo) {
  return request({ url: '/distribution/withdraw-bank-cards/' + encodeURIComponent(id), method: 'PUT', data: bankInfo, failMessage: '保存银行卡失败' });
}

function deleteWithdrawBankCard(id) {
  return request({ url: '/distribution/withdraw-bank-cards/' + encodeURIComponent(id), method: 'DELETE', failMessage: '删除银行卡失败' });
}

function getWithdrawRecords(query) {
  return request({ url: '/distribution/withdraws', method: 'GET', data: query, failMessage: '加载提现记录失败' });
}

module.exports = {
  getDistributorInfo,
  openDistribution,
  getDistributionInviteInfo,
  bindDistribution,
  getDistributionRules,
  getDistributionProducts,
  getDistributionOrders,
  getDistributionCommissions,
  getDistributionCommissionStats,
  getTeamMembers,
  applyWithdraw,
  getWechatWithdrawAuthorization,
  getWithdrawBankCards,
  updateWithdrawBankCard,
  deleteWithdrawBankCard,
  getWithdrawRecords
};
