const { normalizeImageUrl } = require('../../common/utils/image-url');

Page({
  data: {
    latitude: 0,
    centerLatitude: 0,
    longitude: 0,
    name: '',
    address: '',
    coverUrl: '',
    coverLoaded: false,
    markers: [],
  },

  onLoad(options) {
    const latitude = Number(options && options.latitude) || 0;
    const longitude = Number(options && options.longitude) || 0;
    const name = decodeURIComponent((options && options.name) || '');
    const address = decodeURIComponent((options && options.address) || '');
    const coverUrl = normalizeImageUrl(decodeURIComponent((options && options.coverUrl) || ''));

    this.setData({
      latitude,
      centerLatitude: latitude ? Number((latitude - 0.001).toFixed(6)) : 0,
      longitude,
      name,
      address,
      coverUrl,
      coverLoaded: false,
      markers:
        latitude && longitude
          ? [
              {
                id: 1,
                latitude,
                longitude,
                name,
                width: 38,
                height: 44,
                iconPath: '/static/icons/map-pin-active.svg',
              },
            ]
          : [],
    });
  },

  handleCoverLoad() {
    if (this.data.coverUrl) {
      this.setData({ coverLoaded: true });
    }
  },

  handleCoverError() {
    this.setData({ coverLoaded: false });
  },

  openLocation() {
    if (!this.data.latitude || !this.data.longitude) {
      wx.showToast({ title: '当前门店暂未提供导航坐标', icon: 'none' });
      return;
    }

    wx.openLocation({
      latitude: this.data.latitude,
      longitude: this.data.longitude,
      name: this.data.name,
      address: this.data.address,
      scale: 18,
      fail: () => {
        wx.showToast({ title: '打开导航失败，请稍后重试', icon: 'none' });
      },
    });
  },
});
