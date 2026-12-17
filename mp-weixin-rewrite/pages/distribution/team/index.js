const api = require('../../../api/index');
const { formatChinaDate } = require('../../../common/utils/date-time');
const { normalizeImageUrl } = require('../../../common/utils/image-url');

const LEVEL_LABEL_MAP = {
  gold: '金牌',
  silver: '银牌',
  diamond: '钻石',
};

function formatSalesAmountLabel(amountInCents) {
  const yuan = Number(amountInCents || 0) / 100;
  if (!Number.isFinite(yuan) || yuan <= 0) return '0.00';
  if (yuan >= 10000) return (yuan / 10000).toFixed(2) + 'w';
  if (yuan >= 1000) return (yuan / 1000).toFixed(2) + 'k';
  return yuan.toFixed(2);
}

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
    hasLoaded: false,
    loadError: '',
    teamCount: 0,
    level2Count: 0,
    totalSalesLabel: '0.00',
    superior: null,
    members: [],
  },

  async onShow() {
    await this.loadPage({ silent: this.data.hasLoaded });
  },

  onUnload() {
    this._loadRequestId = (this._loadRequestId || 0) + 1;
  },

  async loadPage(options = {}) {
    const requestId = this._loadRequestId = (this._loadRequestId || 0) + 1;
    const silent = !!options.silent;
    if (!silent) {
      this.setData({ loading: true, loadError: '' });
    }
    try {
      const [membersResponse, infoResponse] = await Promise.all([
        api.getTeamMembers(),
        api.getDistributorInfo(),
      ]);
      if (requestId !== this._loadRequestId) return;
      const members = unwrapList(membersResponse).map((member) => {
        const relationLevel = Number(member.relationLevel || 0);
        const levelLabel = LEVEL_LABEL_MAP[member.level] || '';
        return {
          id: String(member.id || ''),
          avatar: normalizeImageUrl(member.avatar || member.avatarUrl || member.avatar_url),
          avatarLoaded: false,
          avatarText: (member.nickname || member.name || levelLabel || '友').slice(0, 1),
          nickname: member.nickname || member.name || '',
          orderCount: Number(member.orderCount || 0),
          totalSalesAmount: Number(member.totalSales || 0),
          relationLabel: relationLevel === 1 ? '一级' : relationLevel === 2 ? '二级' : '',
          relationClass: relationLevel === 1 ? 'l1' : relationLevel === 2 ? 'l2' : '',
          levelLabel,
          levelClass: member.level || '',
          totalSalesLabel: formatSalesAmountLabel(member.totalSales || 0),
          joinedAtText: formatChinaDate(member.joinedAt || ''),
          statusLabel: member.statusText || '',
          statusClass: member.statusClass || '',
        };
      });
      const info = (infoResponse && infoResponse.data) || infoResponse || {};
      const totalSalesAmount = info.totalSales !== undefined && info.totalSales !== null
        ? Number(info.totalSales || 0)
        : members.reduce((sum, item) => sum + Number(item.totalSalesAmount || 0), 0);

      const rawSuperior = (membersResponse && membersResponse.data && membersResponse.data.superior) || null;
      const superior = rawSuperior
        ? {
            id: String(rawSuperior.id || 'superior'),
            nickname: rawSuperior.nickname || '推荐人',
            avatar: normalizeImageUrl(rawSuperior.avatar || rawSuperior.avatarUrl || rawSuperior.avatar_url),
            avatarLoaded: false,
            roleLabel: rawSuperior.roleLabel || '我的上级',
            levelLabel: LEVEL_LABEL_MAP[rawSuperior.level] || '',
            levelClass: rawSuperior.level || '',
            joinedAtText: rawSuperior.joinedAt ? formatChinaDate(rawSuperior.joinedAt) : '',
          }
        : null;

      this.setData({
        hasLoaded: true,
        loading: false,
        teamCount: Number(info.teamCount || 0),
        level2Count: Number(info.teamLevel2Count || 0),
        totalSalesLabel: formatSalesAmountLabel(totalSalesAmount),
        superior,
        members,
      });
    } catch (error) {
      if (requestId !== this._loadRequestId) return;
      if (!this.data.hasLoaded) {
        this.setData({
          loading: false,
          loadError: (error && error.message) || '加载团队成员失败',
          members: [],
        });
        return;
      }
      this.setData({ loading: false });
      wx.showToast({ title: (error && error.message) || '加载团队成员失败', icon: 'none' });
    }
  },

  handleAvatarLoad(event) {
    const memberId = String(event.currentTarget.dataset.memberId || '');
    if (!memberId) return;
    const members = (this.data.members || []).map((item) =>
      item.id === memberId ? Object.assign({}, item, { avatarLoaded: true }) : item
    );
    this.setData({ members });
  },

  handleSuperiorAvatarLoad() {
    if (!this.data.superior) return;
    this.setData({ 'superior.avatarLoaded': true });
  },

  handleSuperiorAvatarError() {
    if (!this.data.superior) return;
    this.setData({ 'superior.avatarLoaded': false, 'superior.avatar': '' });
  },

  handleAvatarError(event) {
    const memberId = String(event.currentTarget.dataset.memberId || '');
    if (!memberId) return;
    const members = (this.data.members || []).map((item) =>
      item.id === memberId ? Object.assign({}, item, { avatarLoaded: false, avatar: '' }) : item
    );
    this.setData({ members });
  },
});
