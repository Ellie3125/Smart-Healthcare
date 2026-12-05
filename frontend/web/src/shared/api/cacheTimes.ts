const MINUTE = 60 * 1000;

/**
 * Thời gian staleTime (ms) cho các nhóm dữ liệu danh mục dùng với TanStack Query v5.
 * Dữ liệu sống (lịch trống, hàng đợi, thanh toán, hồ sơ, CLS...) giữ staleTime mặc định 0.
 */
export const CATALOG_STATIC = 60 * MINUTE;
export const CATALOG = 10 * MINUTE;
export const DOCTOR_PROFILE = 5 * MINUTE;
export const PRICE_DISPLAY = 5 * MINUTE;

/**
 * Thời gian gcTime (ms) luôn lớn hơn staleTime tương ứng.
 */
export const CACHE_GC_TIME = {
  CATALOG_STATIC: 120 * MINUTE,
  CATALOG: 30 * MINUTE,
  DOCTOR_PROFILE: 15 * MINUTE,
  PRICE_DISPLAY: 15 * MINUTE,
} as const;

export const CATALOG_CACHE_OPTIONS = {
  CATALOG_STATIC: {
    staleTime: CATALOG_STATIC,
    gcTime: CACHE_GC_TIME.CATALOG_STATIC,
  },
  CATALOG: {
    staleTime: CATALOG,
    gcTime: CACHE_GC_TIME.CATALOG,
  },
  DOCTOR_PROFILE: {
    staleTime: DOCTOR_PROFILE,
    gcTime: CACHE_GC_TIME.DOCTOR_PROFILE,
  },
  PRICE_DISPLAY: {
    staleTime: PRICE_DISPLAY,
    gcTime: CACHE_GC_TIME.PRICE_DISPLAY,
  },
} as const;
