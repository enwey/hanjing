const api = require('../../api/index');
const navigation = require('../../common/utils/navigation');
const { normalizeImageUrl } = require('../../common/utils/image-url');
const sessionStore = require('../../stores/session-store');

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

function readString(value) {
  return value === null || value === undefined ? '' : String(value);
}

function normalizeDoctor(doctor) {
  const name = doctor.name || '';
  return {
    ...doctor,
    id: readString(doctor.id),
    name,
    avatarUrl: normalizeImageUrl(
      doctor.avatarUrl || doctor.avatar || doctor.avatar_url || doctor.doctorAvatar || doctor.doctor_avatar
    ),
    title: doctor.title || doctor.jobTitle || '',
    specialty: doctor.specialty || doctor.specialities || doctor.expertiseText || doctor.expertise || '',
    experience: Number(doctor.experience || doctor.yearsOfExperience || 0),
    expertise: Array.isArray(doctor.expertise)
      ? doctor.expertise.filter(Boolean)
      : String(doctor.expertise || doctor.specialty || '')
          .split(/[、,，]/)
          .map((item) => item.trim())
          .filter(Boolean),
    rating: doctor.rating || 0,
    reviewCount: doctor.reviewCount || 0,
    consultCount: doctor.consultCount || 0,
  };
}

Page({
  data: {
    loading: false,
    loadingMore: false,
    hasMore: false,
    page: 1,
    storeId: '',
    storeName: '',
    doctors: [],
  },

  onLoad(options) {
    this.options = options || {};
    this.hasLoaded = false;
    this.loadPage();
  },

  async onShow() {
    if (!sessionStore.isLoggedIn()) {
      return;
    }
    if (!this.hasLoaded) {
      return;
    }
    await this.loadPage({ silent: true });
  },

  onReachBottom() {
    if (this.data.loading || this.data.loadingMore || !this.data.hasMore) return;
    this.loadPage({ silent: true, append: true });
  },

  async loadPage(options = {}) {
    const request = this.doctorRequest = {};
    const append = !!options.append;
    const silent = !!options.silent;
    if (append) {
      this.setData({ loadingMore: true });
    } else if (!silent) {
      this.setData({ loading: true, loadError: '' });
    }
    try {
      await this.loadDoctors(request, append);
    } catch (error) {
      if (this.doctorRequest !== request) return;
      if (!append) {
        this.setData({ doctors: [], hasMore: false, loadError: '医生列表加载失败，请稍后重试' });
      }
    } finally {
      if (this.doctorRequest === request) this.setData({ loading: false, loadingMore: false });
    }
  },

  async loadDoctors(request, append = false) {
    const storeId = readString((this.options && this.options.storeId) || '');
    const nextPage = append ? (this.data.page + 1) : 1;
    const PAGE_SIZE = 20;
    const query = { page: nextPage, pageSize: PAGE_SIZE };
    if (storeId) query.storeId = storeId;

    const [doctorsResponse, storesResponse] = await Promise.all([
      api.getDoctors(query),
      !append ? api.getStores().catch(() => []) : Promise.resolve([]),
    ]);

    const incoming = unwrapList(doctorsResponse).map(normalizeDoctor);
    const payload = (doctorsResponse && doctorsResponse.data) || {};
    const existing = append ? this.data.doctors : [];
    const existingIds = new Set(existing.map((item) => item.id));
    const doctors = append
      ? existing.concat(incoming.filter((item) => !existingIds.has(item.id)))
      : incoming;
    const total = Number(payload.total || 0);
    const hasMore = typeof payload.hasMore === 'boolean'
      ? payload.hasMore
      : (total > 0 ? doctors.length < total : incoming.length >= PAGE_SIZE);

    if (this.doctorRequest !== request) return;
    const nextState = {
      doctors,
      page: nextPage,
      hasMore,
    };
    if (!append) {
      const stores = unwrapList(storesResponse);
      const currentStore = stores.find((store) => readString(store.id) === storeId) || null;
      nextState.storeId = storeId;
      nextState.storeName = currentStore ? currentStore.name || currentStore.storeName || '' : '';
    }
    this.setData(nextState);
    this.hasLoaded = true;
  },

  handleDoctorTap(event) {
    const doctorId = readString(event.currentTarget.dataset.doctorId);
    if (!doctorId) {
      return;
    }

    if (this.data.storeId) {
      navigation.openPage('/pages/appointment/time-select?doctorId=' + doctorId + '&storeId=' + this.data.storeId);
      return;
    }

    navigation.openPage('/pages/appointment/doctor-detail?id=' + doctorId);
  },
});
