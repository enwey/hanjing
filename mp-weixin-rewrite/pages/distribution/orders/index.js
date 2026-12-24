const api = require('../../../api/index');
const { formatChinaDate } = require('../../../common/utils/date-time');

const STATUS_LABEL_MAP = {
  all: '全部',
  pending: '待结算',
  settled: '已结算',
  refunded: '已撤销',
};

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

function normalizeDistributionOrder(order) {
  const orderAmount = Number(order.orderAmount || 0);
  const commissionAmount = Number(order.commission || 0);
  const status = order.status || '';
  return {
    id: String(order.id || ''),
    orderNo: order.orderNo || '',
    productImage: order.productImage || '',
    productName: order.productName || '',
    buyerName: order.buyerName || '',
    dateLabel: formatChinaDate(order.createdAt || ''),
    orderAmount,
    commissionAmount,
    orderAmountLabel: '¥' + (orderAmount / 100).toFixed(2),
    commissionAmountLabel: '¥' + (commissionAmount / 100).toFixed(2),
    status,
    statusLabel: STATUS_LABEL_MAP[status] || status || '',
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
    selectedStatus: 'all',
    statusTabs: Object.keys(STATUS_LABEL_MAP).map((key) => ({ key, label: STATUS_LABEL_MAP[key] })),
    orders: [],
    visibleOrders: [],
    navbarHeight: 88,
    summary: {
      orderCount: '0',
      orderAmountLabel: '',
      commissionAmountLabel: '',
    },
  },

  onLoad() {
    try {
      const windowInfo = wx.getWindowInfo();
      const statusBarHeight = windowInfo.statusBarHeight || 44;
      this.setData({ navbarHeight: statusBarHeight + 44 });
    } catch (error) {
      console.error(error);
    }
  },

  async onShow() {
    await this.loadPage({ silent: this.data.hasLoaded });
  },

  onReachBottom() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.loadPage({ silent: true, append: true });
  },

  onHide() {
    this._loadRequestId = (this._loadRequestId || 0) + 1;
  },

  onUnload() {
    this._loadRequestId = (this._loadRequestId || 0) + 1;
  },

  async loadPage(options = {}) {
    const requestId = this._loadRequestId = (this._loadRequestId || 0) + 1;
    const silent = !!options.silent;
    const append = !!options.append;
    const activeStatus = options.status !== undefined ? options.status : this.data.selectedStatus;
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 20;

    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true, loadError: '', selectedStatus: activeStatus });
    }
    try {
      const query = { page: nextPage, pageSize: PAGE_SIZE };
      if (activeStatus && activeStatus !== 'all') {
        query.status = activeStatus;
      }
      const response = await api.getDistributionOrders(query);
      if (requestId !== this._loadRequestId) return;
      const incoming = unwrapList(response).map(normalizeDistributionOrder);
      const payload = response && response.data ? response.data : {};
      const existing = append ? this.data.orders : [];
      const existingIds = new Set(existing.map((item) => item.id));
      const orders = append
        ? existing.concat(incoming.filter((item) => !existingIds.has(item.id)))
        : incoming;
      const total = Number(payload.total || 0);
      const hasMore = typeof payload.hasMore === 'boolean'
        ? payload.hasMore
        : (total > 0 ? orders.length < total : incoming.length >= PAGE_SIZE);
      this.setData({ hasLoaded: true, loading: false, loadingMore: false, hasMore, page: nextPage, orders });
      this.refreshVisibleOrders(activeStatus, orders);
    } catch (error) {
      if (requestId !== this._loadRequestId) return;
      if (!append && !this.data.hasLoaded) {
        this.setData({
          loading: false,
          loadingMore: false,
          hasMore: false,
          loadError: (error && error.message) || '加载推广订单失败',
          orders: [],
          visibleOrders: [],
        });
        return;
      }
      this.setData({ loading: false, loadingMore: false });
      wx.showToast({ title: (error && error.message) || '加载推广订单失败', icon: 'none' });
    }
  },

  refreshVisibleOrders(selectedStatus, orders) {
    const sourceList = orders || this.data.orders;
    const visibleOrders = selectedStatus === 'all'
      ? sourceList
      : sourceList.filter((order) => order.status === selectedStatus);
    const totalOrderAmount = visibleOrders.reduce((sum, order) => sum + Number(order.orderAmount || 0), 0);
    const totalCommissionAmount = visibleOrders.reduce((sum, order) => sum + Number(order.commissionAmount || 0), 0);

    this.setData({
      selectedStatus,
      visibleOrders,
      summary: {
        orderCount: String(visibleOrders.length),
        orderAmountLabel: '¥' + (totalOrderAmount / 100).toFixed(2),
        commissionAmountLabel: '¥' + (totalCommissionAmount / 100).toFixed(2),
      },
    });
  },

  handleTabTap(event) {
    const statusKey = String(event.currentTarget.dataset.statusKey || 'all');
    if (statusKey === this.data.selectedStatus && this.data.hasLoaded) return;
    this.setData({ selectedStatus: statusKey });
    this.loadPage({ silent: false, append: false, status: statusKey });
  },
});
