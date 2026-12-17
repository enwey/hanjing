const DEFAULT_SHARE_TITLE = '兴康明诊所 · 专注睡眠呼吸健康';
const DEFAULT_SHARE_PATH = '/pages/index/index';
const DEFAULT_SHARE_IMAGE = '/static/images/brand-logo-v20261105.png';

const PUBLIC_SHARE_ROUTES = {
  'pages/index/index': {
    title: DEFAULT_SHARE_TITLE,
    allowedParams: ['inviteCode', 'code', 'referralCode'],
  },
  'pages/appointment/index': {
    title: '兴康明诊所 · 医患社区',
    allowedParams: ['category', 'tab'],
  },
  'pages/appointment/store-select': {
    title: '兴康明诊所 · 门店预约',
    allowedParams: [],
  },
  'pages/appointment/doctor-list': {
    title: '兴康明诊所 · 专家医生',
    allowedParams: ['storeId'],
  },
  'pages/appointment/doctor-detail': {
    title: '兴康明诊所 · 专家详情',
    allowedParams: ['id', 'doctorId', 'storeId'],
  },
  'pages/appointment/map': {
    title: '兴康明诊所 · 门店导航',
    allowedParams: ['id', 'storeId'],
  },
  'pages/assessment/index': {
    title: '兴康明诊所 · 睡眠评估',
    allowedParams: [],
  },
  'pages/assessment/questionnaire/index': {
    title: '兴康明诊所 · ESS嗜睡量表',
    allowedParams: [],
  },
  'pages/assessment/recording/index': {
    title: '兴康明诊所 · 鼾声录音筛查',
    allowedParams: [],
  },
  'pages/product/index': {
    title: '兴康明诊所 · 健康商城',
    allowedParams: ['category'],
  },
  'pages/product/detail': {
    title: '兴康明诊所 · 健康好物',
    allowedParams: ['id', 'productId'],
  },
  'pages/community/index': {
    title: '兴康明诊所 · 医患社区',
    allowedParams: ['category'],
  },
  'pages/community/detail/index': {
    title: '兴康明诊所 · 医患社区',
    allowedParams: ['id'],
  },
  'pages/distribution/invite/index': {
    title: '兴康明诊所 · 邀请好友',
    allowedParams: ['inviteCode'],
  },
  'pages/distribution/rules/index': {
    title: '兴康明诊所 · 推广规则',
    allowedParams: [],
  },
  'pages/distribution/products/index': {
    title: '兴康明诊所 · 推广商品',
    allowedParams: [],
  },
  'pages/auth/agreement/index': {
    title: '兴康明诊所 · 用户服务协议',
    allowedParams: [],
  },
  'pages/auth/privacy/index': {
    title: '兴康明诊所 · 隐私保护指引',
    allowedParams: [],
  },
};

const TIMELINE_SHARE_ROUTES = new Set([
  'pages/index/index',
  'pages/appointment/index',
  'pages/appointment/store-select',
  'pages/appointment/doctor-list',
  'pages/appointment/doctor-detail',
  'pages/appointment/map',
  'pages/assessment/index',
  'pages/product/index',
  'pages/product/detail',
  'pages/community/index',
  'pages/community/detail/index',
]);

function normalizeRoute(route) {
  return String(route || '').replace(/^\/+/, '');
}

function isTimelineShareAllowed(route) {
  return TIMELINE_SHARE_ROUTES.has(normalizeRoute(route));
}

function buildSafeQuery(options, allowedParams) {
  if (!options || typeof options !== 'object' || !Array.isArray(allowedParams) || !allowedParams.length) {
    return '';
  }
  const pairs = [];
  for (let i = 0; i < allowedParams.length; i += 1) {
    const key = allowedParams[i];
    const value = options[key];
    if (value !== undefined && value !== null && String(value).trim() !== '') {
      pairs.push(encodeURIComponent(key) + '=' + encodeURIComponent(String(value).trim()));
    }
  }
  return pairs.join('&');
}

function resolveDynamicTitle(route, pageInstance, fallbackTitle) {
  const data = (pageInstance && pageInstance.data) || {};
  if (route === 'pages/appointment/doctor-detail') {
    const doctor = data.doctor || {};
    if (doctor.name) {
      return doctor.name + (doctor.title ? ' · ' + doctor.title : '') + ' - 兴康明诊所';
    }
  }
  if (route === 'pages/product/detail') {
    const product = data.product || {};
    if (product.name) {
      return product.name + ' - 兴康明诊所';
    }
  }
  if (route === 'pages/community/detail/index') {
    const postDetail = data.postDetail || {};
    if (postDetail.title || postDetail.content) {
      return String(postDetail.title || postDetail.content).slice(0, 40);
    }
  }
  return fallbackTitle || DEFAULT_SHARE_TITLE;
}

function resolveDynamicImage(route, pageInstance) {
  const data = (pageInstance && pageInstance.data) || {};
  if (route === 'pages/product/detail') {
    const product = data.product || {};
    if (product.coverImage) return product.coverImage;
    if (Array.isArray(product.images) && product.images[0]) return product.images[0];
  }
  if (route === 'pages/appointment/doctor-detail') {
    const doctor = data.doctor || {};
    if (doctor.avatar) return doctor.avatar;
  }
  return DEFAULT_SHARE_IMAGE;
}

function buildDefaultShareAppMessage(pageInstance) {
  const route = normalizeRoute(pageInstance && pageInstance.route);
  const config = PUBLIC_SHARE_ROUTES[route];
  if (!config) {
    return {
      title: DEFAULT_SHARE_TITLE,
      path: DEFAULT_SHARE_PATH,
      imageUrl: DEFAULT_SHARE_IMAGE,
    };
  }
  const query = buildSafeQuery(pageInstance && pageInstance.options, config.allowedParams);
  return {
    title: resolveDynamicTitle(route, pageInstance, config.title),
    path: '/' + route + (query ? '?' + query : ''),
    imageUrl: resolveDynamicImage(route, pageInstance),
  };
}

function buildDefaultShareTimeline(pageInstance) {
  const route = normalizeRoute(pageInstance && pageInstance.route);
  const config = PUBLIC_SHARE_ROUTES[route];
  if (!config) {
    return {
      title: DEFAULT_SHARE_TITLE,
      query: '',
      imageUrl: DEFAULT_SHARE_IMAGE,
    };
  }
  const query = buildSafeQuery(pageInstance && pageInstance.options, config.allowedParams);
  return {
    title: resolveDynamicTitle(route, pageInstance, config.title),
    query,
    imageUrl: resolveDynamicImage(route, pageInstance),
  };
}

module.exports = {
  DEFAULT_SHARE_TITLE,
  DEFAULT_SHARE_PATH,
  DEFAULT_SHARE_IMAGE,
  PUBLIC_SHARE_ROUTES,
  TIMELINE_SHARE_ROUTES,
  isTimelineShareAllowed,
  buildDefaultShareAppMessage,
  buildDefaultShareTimeline,
};
