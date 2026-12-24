const api = require('../../../api/index');
const sessionStore = require('../../../stores/session-store');
const { formatChinaDate } = require('../../../common/utils/date-time');

const WECHAT_PAYOUT_LABELS = {
  queued: '等待打款',
  processing: '打款中',
  reconcile: '到账确认中',
  SUCCESS: '已到账',
  FAIL: '打款失败，已退回余额',
  CANCELLED: '打款关闭，已退回余额',
};

const STATUS_LABEL_MAP = {
  pending: '待审核',
  processing: '处理中',
  approved: '已通过',
  completed: '已到账',
  paid: '已打款',
  transferred: '已到账',
  success: '已到账',
  rejected: '已驳回',
  failed: '已驳回',
};

function unwrapList(response) {
  const payload = response && response.data ? response.data : response || {};
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload.list)) return payload.list;
  if (Array.isArray(payload.items)) return payload.items;
  return [];
}

Page({
  data: {
    loading: true,
    loadingMore: false,
    hasLoaded: false,
    hasMore: false,
    page: 1,
    loadError: '',
    records: [],
    summary: {
      totalAmountLabel: '¥0.00',
      completedCount: '0',
      processingCount: '0',
    },
  },

  async onShow() {
    await this.loadPage({ silent: this.data.hasLoaded });
  },

  onReachBottom() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.loadPage({ silent: true, append: true });
  },

  onUnload() {
    this._unloaded = true;
  },

  async loadPage(options = {}) {
    const generation = sessionStore.getLoginGeneration();
    if (this.recordsGeneration !== generation) this.setData({ records: [], page: 1, hasMore: false });
    this.recordsGeneration = generation;
    const isCurrent = () => !this._unloaded && generation === sessionStore.getLoginGeneration();
    const silent = !!options.silent;
    const append = !!options.append;
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 20;

    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true, loadError: '' });
    }
    try {
      const response = await api.getWithdrawRecords({ page: nextPage, pageSize: PAGE_SIZE });
      if (!isCurrent()) return;
      const incoming = unwrapList(response).map((record) => {
        const accountInfo = record.accountInfo || {};
        const accountLabel = accountInfo.label || (
          accountInfo.method === 'bank'
            ? ((accountInfo.bankName || '银行卡') + ' ' + (accountInfo.accountNo || '')).trim()
            : '微信零钱'
        );
        return {
          id: String(record.id || ''),
          amountValue: Number(record.amount || 0),
          actualAmountValue: Number(record.actualAmount ?? (Number(record.amount) - Number(record.fee || 0))),
          amountLabel: '¥' + (Number(record.amount || 0) / 100).toFixed(2),
          accountLabel,
          status: record.status || '',
          statusStyle: record.wechatPayoutState && record.status === 'approved' ? 'processing'
            : record.wechatPayoutState === 'SUCCESS' ? 'success' : record.status,
          statusLabel: WECHAT_PAYOUT_LABELS[record.wechatPayoutState] || STATUS_LABEL_MAP[record.status] || '状态待确认',
          createdDate: formatChinaDate(record.createdAt || ''),
        };
      });
      const payload = response && response.data ? response.data : {};
      const existing = append ? this.data.records : [];
      const existingIds = new Set(existing.map((item) => item.id));
      const records = append
        ? existing.concat(incoming.filter((item) => !existingIds.has(item.id)))
        : incoming;
      const total = Number(payload.total || 0);
      const hasMore = typeof payload.hasMore === 'boolean'
        ? payload.hasMore
        : (total > 0 ? records.length < total : incoming.length >= PAGE_SIZE);
      const completed = records.filter((record) => ['paid', 'completed', 'transferred', 'success'].includes(record.status));
      const totalAmount = completed.reduce((sum, record) => sum + record.actualAmountValue, 0);
      const completedCount = completed.length;
      const processingCount = records.filter((record) => ['pending', 'processing', 'approved'].includes(record.status)).length;
      this.setData({
        hasLoaded: true,
        loading: false,
        loadingMore: false,
        hasMore,
        page: nextPage,
        records,
        summary: {
          totalAmountLabel: '¥' + (totalAmount / 100).toFixed(2),
          completedCount: String(completedCount),
          processingCount: String(processingCount),
        },
      });
    } catch (error) {
      if (!isCurrent()) return;
      if (!append && !this.data.hasLoaded) {
        this.setData({
          loading: false,
          loadingMore: false,
          hasMore: false,
          loadError: (error && error.message) || '加载提现记录失败',
        });
        return;
      }
      this.setData({ loading: false, loadingMore: false });
      wx.showToast({ title: (error && error.message) || '加载提现记录失败', icon: 'none' });
    }
  },
});
