const { getStoreCoverUrl } = require('../../../common/utils/image-url');
const navigation = require('../../../common/utils/navigation');

Component({
  properties: {
    store: { type: Object, value: {} },
    distance: { type: String, value: '' },
  },
  data: {
    imageUrl: '',
    imageLoaded: false,
  },
  observers: {
    store(store) {
      const imageUrl = getStoreCoverUrl(store);
      const shouldKeepLoaded = imageUrl && imageUrl === this.data.imageUrl && this.data.imageLoaded;
      this.setData({
        imageUrl,
        imageLoaded: shouldKeepLoaded,
      });
    },
  },
  methods: {
    handleImageLoad() {
      if (this.data.imageUrl) {
        this.setData({ imageLoaded: true });
      }
    },
    handleImageError() {
      this.setData({ imageLoaded: false });
    },
    handleTap() {
      this.triggerEvent('click', this.data.store);
    },
    handleAddressTap() {
      const store = this.data.store || {};
      const latitude = Number(store.latitude);
      const longitude = Number(store.longitude);
      if (!latitude || !longitude) {
        wx.showToast({ title: '未配置位置信息', icon: 'none' });
        return;
      }
      navigation.openPage(
        '/pages/appointment/map?latitude=' +
          encodeURIComponent(latitude) +
          '&longitude=' +
          encodeURIComponent(longitude) +
          '&name=' +
          encodeURIComponent(store.name || '') +
          '&address=' +
          encodeURIComponent(store.address || '') +
          '&coverUrl=' +
          encodeURIComponent(this.data.imageUrl || store.coverUrl || '')
      );
    },
  },
});
