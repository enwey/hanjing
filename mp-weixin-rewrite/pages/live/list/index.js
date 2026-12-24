const api = require('../../../api/index');
const { formatChinaMonthDayTime } = require('../../../common/utils/date-time');

Page({
  data: {
    loading: false,
    loadingMore: false,
    hasLoaded: false,
    hasMore: false,
    page: 1,
    loadError: '',
    activeTab: 'all',
    rooms: [],
    filteredRooms: [],
  },

  async onShow() {
    await this.fetchRooms({ silent: this.data.hasLoaded });
  },

  onReachBottom() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.fetchRooms({ silent: true, append: true });
  },

  async fetchRooms(options = {}) {
    const silent = !!options.silent;
    const append = !!options.append;
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 15;

    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true, loadError: '' });
    }
    try {
      const response = await api.getLiveRooms({ page: nextPage, pageSize: PAGE_SIZE });
      const payload = (response && response.data) || response || {};
      const incoming = (payload.list || payload.items || payload || []).map((item) => ({
        id: String(item.id || ''),
        title: item.title || '',
        cover: item.cover || '',
        status: item.status || 'upcoming',
        statusText: this.getStatusText(item.status),
        actionText: this.getActionText(item.status),
        displayTime: this.formatTime(item.startTime),
        displayViewerCount: this.formatViewerCount(item.viewerCount),
        anchorName: item.anchorName || '',
        anchorInitial: (item.anchorName || '').slice(0, 1),
        tags: Array.isArray(item.tags) ? item.tags.filter(Boolean) : [],
        displayRoomId: item.wechatRoomId || '',
        showViewerCount: item.status !== 'upcoming',
      }));
      const existing = append ? this.data.rooms : [];
      const existingIds = new Set(existing.map((item) => item.id));
      const rooms = append
        ? existing.concat(incoming.filter((item) => !existingIds.has(item.id)))
        : incoming;
      const total = Number(payload.total || 0);
      const hasMore = typeof payload.hasMore === 'boolean'
        ? payload.hasMore
        : (total > 0 ? rooms.length < total : incoming.length >= PAGE_SIZE);
      this.setData({ hasLoaded: true, rooms, page: nextPage, hasMore, loading: false, loadingMore: false }, () => this.applyFilter());
    } catch (error) {
      if (!append && !this.data.hasLoaded) {
        this.setData({
          loading: false,
          loadingMore: false,
          hasMore: false,
          loadError: (error && error.message) || '加载直播失败',
          rooms: [],
          filteredRooms: [],
        });
        return;
      }
      this.setData({ loading: false, loadingMore: false });
      wx.showToast({ title: (error && error.message) || '加载直播失败', icon: 'none' });
    }
  },

  applyFilter() {
    const activeTab = this.data.activeTab;
    const filteredRooms = activeTab === 'all'
      ? this.data.rooms
      : this.data.rooms.filter((item) => item.status === activeTab);
    this.setData({ filteredRooms });
  },

  switchTab(event) {
    this.setData({ activeTab: event.currentTarget.dataset.tab || 'all' }, () => this.applyFilter());
  },

  openRoomDetail(event) {
    const roomId = event.currentTarget.dataset.id;
    if (!roomId) return;
    wx.navigateTo({ url: '/pages/live/playback/index?id=' + roomId });
  },

  formatTime(value) {
    if (!value) return '';
    return formatChinaMonthDayTime(value);
  },

  formatViewerCount(value) {
    const count = Number(value || 0);
    return count > 1000 ? (count / 1000).toFixed(1) + 'k' : String(count);
  },

  getStatusText(status) {
    if (status === 'live') return '直播中';
    if (status === 'replay') return '回放';
    return '预告';
  },

  getActionText(status) {
    if (status === 'live') return '进入直播';
    if (status === 'replay') return '观看回放';
    return '查看详情';
  },
});
