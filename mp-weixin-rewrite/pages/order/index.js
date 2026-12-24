const api = require('../../api/index');
const sessionStore = require('../../stores/session-store');

const ORDER_TABS = [
  { key: 'all', label: '全部' },
  { key: 'pending', label: '待付款' },
  { key: 'paid', label: '待取货' },
  { key: 'shipping', label: '待发货' },
  { key: 'shipped', label: '已发货' },
  { key: 'completed', label: '已完成' },
];

const ORDER_STATUS_META = {
  processing: { label: '待到货', color: '#f59e0b' },
  pending: { label: '待付款', color: '#f59e0b' },
  paid: { label: '待取货', color: '#3b6bf5' },
  shipping: { label: '待发货', color: '#f59e0b' },
  shipped: { label: '已发货', color: '#8b5cf6' },
  completed: { label: '已完成', color: '#1a9d5c' },
  cancelled: { label: '已取消', color: '#9ca3af' },
  confirmed: { label: '已确认', color: '#3b6bf5' },
  refund_pending: { label: '退款待审核', color: '#f59e0b' },
  refunding: { label: '退款处理中', color: '#f59e0b' },
  refunded: { label: '已退款', color: '#9ca3af' },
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

function formatPriceYuan(priceInCents) {
  return '¥' + (Number(priceInCents || 0) / 100).toFixed(2);
}

function getProductImage(orderItem) {
  if (orderItem.productImage) {
    return orderItem.productImage;
  }
  if (orderItem.imageUrl) {
    return orderItem.imageUrl;
  }
  return '';
}

function normalizeOrder(order) {
  const items = Array.isArray(order.items) ? order.items : [];
  return {
    id: String(order.id || ''),
    orderNo: order.orderNo || order.order_no || '',
    status: order.status || '',
    payAmount: Number(order.payAmount ?? order.totalAmount ?? 0),
    items: items.map((orderItem) => ({
      productId: String(orderItem.productId || orderItem.id || ''),
      productName: orderItem.productName || orderItem.name || '',
      quantity: Number(orderItem.quantity || 0),
      priceLabel: formatPriceYuan(orderItem.price || 0),
      productImage: getProductImage(orderItem),
    })),
  };
}

Page({
  onUnload() {
    this._loadRequestId = (this._loadRequestId || 0) + 1;
  },

  data: {
    loading: true,
    loadingMore: false,
    hasLoaded: false,
    hasMore: false,
    page: 1,
    selectedStatus: 'all',
    orderTabs: ORDER_TABS,
    orders: [],
    visibleOrders: [],
    navbarHeight: 88,
  },

  onLoad() {
    try {
      const windowInfo = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync();
      const statusBarHeight = windowInfo.statusBarHeight || 20;
      const capsule = wx.getMenuButtonBoundingClientRect?.();
      const headerHeight = capsule?.top && capsule.height
        ? (capsule.top - statusBarHeight) * 2 + capsule.height
        : 44;
      this.setData({ navbarHeight: statusBarHeight + headerHeight });
    } catch (error) {
      this.setData({ navbarHeight: 64 });
    }
  },

  async onShow() {
    await this.loadOrders({ silent: this.data.hasLoaded });
  },

  onReachBottom() {
    this.syncOrderListSession();
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.loadOrders({ silent: true, append: true });
  },

  syncOrderListSession() {
    const generation = sessionStore.getLoginGeneration();
    if (this.orderListGeneration !== undefined && this.orderListGeneration !== generation) {
      this.setData({ loading: false, loadingMore: false, hasLoaded: false, hasMore: false, page: 1, orders: [], visibleOrders: [] });
    }
    this.orderListGeneration = generation;
    return generation;
  },

  async loadOrders(options = {}) {
    const requestId = this._loadRequestId = (this._loadRequestId || 0) + 1;
    const generation = this.syncOrderListSession();
    const isCurrent = () => requestId === this._loadRequestId && generation === this.syncOrderListSession();
    const silent = !!options.silent;
    const append = !!options.append;
    const activeStatus = options.status !== undefined ? options.status : this.data.selectedStatus;
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 15;

    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true, selectedStatus: activeStatus });
    }
    try {
      const query = { page: nextPage, pageSize: PAGE_SIZE };
      if (activeStatus && activeStatus !== 'all') {
        query.status = activeStatus;
      }
      const response = await api.getOrders(query);
      if (!isCurrent()) return;
      const incoming = unwrapList(response).map(normalizeOrder);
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
      this.setData({ hasLoaded: true, orders, page: nextPage, hasMore, loadingMore: false });
      this.refreshVisibleOrders(activeStatus, orders);
    } catch (error) {
      if (!isCurrent()) return;
      console.error(error);
      const unauthorized = error && [401, 403].includes(Number(error.statusCode || (error.data && error.data.code)));
      if ((!append && !this.data.hasLoaded) || unauthorized) {
        this.setData({
          hasLoaded: false,
          loading: false,
          loadingMore: false,
          hasMore: false,
          orders: [],
          visibleOrders: [],
        });
      } else {
        this.setData({ loading: false, loadingMore: false });
      }
      wx.showToast({ title: (error && error.message) || '加载订单失败', icon: 'none' });
    }
  },

  refreshVisibleOrders(selectedStatus, orders) {
    const sourceOrders = orders || this.data.orders;
    const visibleOrders = selectedStatus === 'all'
      ? sourceOrders
      : sourceOrders.filter((order) => order.status === selectedStatus);

    this.setData({
      loading: false,
      selectedStatus,
      visibleOrders: visibleOrders.map((order) => {
        const statusMeta = ORDER_STATUS_META[order.status] || { label: order.status, color: '#6b7280' };
        return {
          ...order,
          statusLabel: statusMeta.label,
          statusColor: statusMeta.color,
          itemCountLabel: '共 ' + order.items.reduce((sum, item) => sum + item.quantity, 0) + ' 件商品',
          payAmountLabel: formatPriceYuan(order.payAmount),
        };
      }),
    });
  },

  handleTabTap(event) {
    this.syncOrderListSession();
    const statusKey = String(event.currentTarget.dataset.statusKey || 'all');
    if (statusKey === this.data.selectedStatus && this.data.hasLoaded) return;
    this.setData({ selectedStatus: statusKey });
    this.loadOrders({ silent: false, append: false, status: statusKey });
  },

  openDetail(event) {
    this.syncOrderListSession();
    const orderId = String(event.currentTarget.dataset.orderId || '');
    if (!orderId || !this.data.orders.some(order => order.id === orderId)) {
      return;
    }
    wx.navigateTo({ url: '/pages/order/detail?id=' + orderId });
  },
});
