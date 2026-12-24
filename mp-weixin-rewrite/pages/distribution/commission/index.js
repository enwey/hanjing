const api = require('../../../api/index');
const { formatChinaDate } = require('../../../common/utils/date-time');

const STATUS_LABEL_MAP = {
  settled: '已结算',
  pending: '待结算',
  refunded: '已撤销',
};

const TAB_LIST = [
  { key: 'all', label: '全部' },
  { key: 'settled', label: '已结算' },
  { key: 'pending', label: '待结算' },
  { key: 'refunded', label: '已撤销' },
];

function unwrapList(response) {
  const payload = response && response.data ? response.data : response || {};
  if (Array.isArray(payload)) {
    return payload;
  }
  if (Array.isArray(payload.list)) {
    return payload.list;
  }
  if (Array.isArray(payload.items)) {
    return payload.items;
  }
  return [];
}

function unwrapObject(response) {
  const payload = response && response.data ? response.data : response || {};
  return payload.data || payload;
}

function formatAmountYuan(amountInCents) {
  return '¥' + (Number(amountInCents || 0) / 100).toFixed(2);
}

function normalizeCommission(commission) {
  const createdAt = String(commission.createdAt || '');
  const amount = Number(commission.commission || 0);
  return {
    id: String(commission.id || ''),
    productImage: commission.productImage || '',
    productName: commission.productName || '',
    buyerName: commission.buyerName || '',
    dateLabel: formatChinaDate(createdAt),
    commissionLevelLabel: Number(commission.commissionLevel || 1) === 2 ? '协作推广奖励' : '直接推广奖励',
    commissionAmount: amount,
    commissionAmountLabel: '+' + (amount / 100).toFixed(2),
    status: commission.status || '',
    statusLabel: STATUS_LABEL_MAP[commission.status] || commission.status || '',
  };
}

Page({
  data: {
    loading: true,
    loadingMore: false,
    hasLoaded: false,
    hasMore: false,
    page: 1,
    loadError: '',
    selectedTab: 'all',
    tabList: TAB_LIST,
    totalCommissionLabel: '¥0.00',
    frozenCommissionLabel: '¥0.00',
    availableCommissionLabel: '¥0.00',
    commissions: [],
    visibleCommissions: [],
    summary: {
      recordCount: '0',
      visibleCommissionLabel: '¥0.00',
      settledCount: '0',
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
    this._loadRequestId = (this._loadRequestId || 0) + 1;
  },

  async loadPage(options = {}) {
    const requestId = this._loadRequestId = (this._loadRequestId || 0) + 1;
    const silent = !!options.silent;
    const append = !!options.append;
    const activeTab = options.tab !== undefined ? options.tab : this.data.selectedTab;
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 20;

    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true, loadError: '', selectedTab: activeTab });
    }
    try {
      const query = { page: nextPage, pageSize: PAGE_SIZE };
      if (activeTab && activeTab !== 'all') {
        query.status = activeTab;
      }
      const [statsResponse, commissionsResponse] = await Promise.all([
        !append ? api.getDistributionCommissionStats() : Promise.resolve(null),
        api.getDistributionCommissions(query),
      ]);
      if (requestId !== this._loadRequestId) return;
      const incoming = unwrapList(commissionsResponse).map(normalizeCommission);
      const payload = commissionsResponse && commissionsResponse.data ? commissionsResponse.data : {};
      const existing = append ? this.data.commissions : [];
      const existingIds = new Set(existing.map((item) => item.id));
      const commissions = append
        ? existing.concat(incoming.filter((item) => !existingIds.has(item.id)))
        : incoming;
      const total = Number(payload.total || 0);
      const hasMore = typeof payload.hasMore === 'boolean'
        ? payload.hasMore
        : (total > 0 ? commissions.length < total : incoming.length >= PAGE_SIZE);
      const nextState = {
        hasLoaded: true,
        loading: false,
        loadingMore: false,
        hasMore,
        page: nextPage,
        commissions,
      };
      if (statsResponse) {
        const stats = unwrapObject(statsResponse);
        nextState.totalCommissionLabel = formatAmountYuan(stats.totalCommission || 0);
        nextState.frozenCommissionLabel = formatAmountYuan(stats.frozenCommission || 0);
        nextState.availableCommissionLabel = formatAmountYuan(stats.availableCommission || 0);
      }
      this.setData(nextState);
      this.refreshVisibleCommissions(activeTab, commissions);
    } catch (error) {
      if (requestId !== this._loadRequestId) return;
      if (!append && !this.data.hasLoaded) {
        this.setData({
          loading: false,
          loadingMore: false,
          hasMore: false,
          loadError: (error && error.message) || '加载佣金明细失败',
          commissions: [],
          visibleCommissions: [],
        });
        return;
      }
      this.setData({ loading: false, loadingMore: false });
      wx.showToast({ title: (error && error.message) || '加载佣金明细失败', icon: 'none' });
    }
  },

  refreshVisibleCommissions(selectedTab, commissions) {
    const sourceList = commissions || this.data.commissions;
    const visibleCommissions = selectedTab === 'all'
      ? sourceList
      : sourceList.filter((commission) => commission.status === selectedTab);
    const visibleCommissionAmount = visibleCommissions.reduce((sum, commission) => sum + Number(commission.commissionAmount || 0), 0);
    const settledCount = visibleCommissions.filter((commission) => commission.status === 'settled').length;

    this.setData({
      selectedTab,
      visibleCommissions,
      summary: {
        recordCount: String(visibleCommissions.length),
        visibleCommissionLabel: formatAmountYuan(visibleCommissionAmount),
        settledCount: String(settledCount),
      },
    });
  },

  handleTabTap(event) {
    const tabKey = String(event.currentTarget.dataset.tabKey || 'all');
    if (tabKey === this.data.selectedTab && this.data.hasLoaded) return;
    this.setData({ selectedTab: tabKey });
    this.loadPage({ silent: false, append: false, tab: tabKey });
  },
});
