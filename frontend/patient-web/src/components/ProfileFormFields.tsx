import React from 'react';
import type { Gender } from '../types/patient';

export interface ProfileFormValues {
  fullName: string;
  dateOfBirth: string;
  gender: Gender;
  nationalId: string;
  phoneNumber: string;
  address: string;
}

export function validateProfileForm(
  values: ProfileFormValues,
  options?: { isVerified?: boolean; isRelative?: boolean },
): Record<string, string> {
  const errors: Record<string, string> = {};
  const isVerified = Boolean(options?.isVerified);
  const isRelative = Boolean(options?.isRelative);

  if (!isVerified) {
    if (!values.fullName.trim()) {
      errors.fullName = isRelative
        ? 'Họ và tên người thân không được để trống.'
        : 'Họ và tên không được để trống.';
    } else if (values.fullName.trim().length > 200) {
      errors.fullName = 'Họ và tên tối đa 200 ký tự.';
    }

    if (!values.dateOfBirth) {
      errors.dateOfBirth = 'Ngày sinh không được để trống.';
    } else {
      const dob = new Date(values.dateOfBirth);
      const today = new Date();
      if (dob > today) errors.dateOfBirth = 'Ngày sinh không thể ở tương lai.';
      const age = today.getFullYear() - dob.getFullYear();
      if (age > 120) errors.dateOfBirth = 'Ngày sinh không được quá 120 tuổi.';
    }

    if (values.nationalId.trim() && !/^[0-9]{12}$/.test(values.nationalId.trim())) {
      errors.nationalId = isRelative
        ? 'Số CCCD/định danh (nếu có) phải gồm đúng 12 chữ số.'
        : 'Số CCCD/định danh phải gồm đúng 12 chữ số.';
    }
  }

  if (!values.phoneNumber.trim()) {
    errors.phoneNumber = 'Số điện thoại không được để trống.';
  } else if (!/^(0|\+84)[0-9]{9,10}$/.test(values.phoneNumber.replace(/\s/g, ''))) {
    errors.phoneNumber = 'Số điện thoại không đúng định dạng Việt Nam.';
  }

  if (!values.address.trim()) {
    errors.address = 'Địa chỉ thường trú không được để trống.';
  }

  return errors;
}

export function extractProfileApiError(err: unknown, fallback: string): string {
  const errorObj = err as { response?: { status?: number; data?: { detail?: string; title?: string } } };
  if (errorObj?.response?.status === 409) {
    return (
      errorObj.response.data?.detail ||
      'Số CCCD đã được đăng ký cho hồ sơ khác. Vui lòng liên hệ quầy tiếp tân.'
    );
  }
  if (errorObj?.response?.data?.detail) return errorObj.response.data.detail;
  return fallback;
}

export const ProfileFormFields: React.FC<{
  values: ProfileFormValues;
  onChange: (patch: Partial<ProfileFormValues>) => void;
  fieldErrors: Record<string, string>;
  idPrefix: string;
  isVerified?: boolean;
  isRelative?: boolean;
}> = ({ values, onChange, fieldErrors, idPrefix, isVerified = false, isRelative = false }) => {
  const lockedCls = isVerified
    ? 'bg-surface-container-low text-outline cursor-not-allowed border-transparent'
    : 'bg-surface-container-low/55 border-outline-variant/75 focus:bg-white focus:border-primary';

  return (
    <div className="space-y-4">
      <div>
        <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor={`${idPrefix}-fullname`}>
          {isRelative ? 'Họ và tên đầy đủ người thân' : 'Họ và tên đầy đủ'}{' '}
          <span className="text-error">*</span>
        </label>
        <input
          id={`${idPrefix}-fullname`}
          type="text"
          disabled={isVerified}
          value={values.fullName}
          onChange={(e) => onChange({ fullName: e.target.value })}
          placeholder={isRelative ? 'Ví dụ: NGUYỄN MINH AN' : 'NGUYỄN VĂN AN'}
          className={`w-full h-11 px-3.5 rounded-xl border text-sm transition-colors ${lockedCls} ${
            fieldErrors.fullName ? 'border-error bg-error-container/40' : ''
          } focus:outline-none focus:ring-2 focus:ring-primary/20`}
        />
        {fieldErrors.fullName ? <p className="text-xs text-error mt-1">{fieldErrors.fullName}</p> : null}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div>
          <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor={`${idPrefix}-dob`}>
            Ngày sinh <span className="text-error">*</span>
          </label>
          <input
            id={`${idPrefix}-dob`}
            type="date"
            disabled={isVerified}
            value={values.dateOfBirth}
            onChange={(e) => onChange({ dateOfBirth: e.target.value })}
            className={`w-full h-11 px-3.5 rounded-xl border text-sm transition-colors ${lockedCls} ${
              fieldErrors.dateOfBirth ? 'border-error bg-error-container/40' : ''
            } focus:outline-none focus:ring-2 focus:ring-primary/20`}
          />
          {fieldErrors.dateOfBirth ? <p className="text-xs text-error mt-1">{fieldErrors.dateOfBirth}</p> : null}
        </div>

        <div>
          <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor={`${idPrefix}-gender`}>
            Giới tính <span className="text-error">*</span>
          </label>
          <select
            id={`${idPrefix}-gender`}
            disabled={isVerified}
            value={values.gender}
            onChange={(e) => onChange({ gender: e.target.value as Gender })}
            className={`w-full h-11 px-3.5 rounded-xl border text-sm transition-colors ${lockedCls} focus:outline-none focus:ring-2 focus:ring-primary/20`}
          >
            <option value="Male">Nam</option>
            <option value="Female">Nữ</option>
            <option value="Other">Khác</option>
          </select>
        </div>
      </div>

      <div>
        <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor={`${idPrefix}-cccd`}>
          {isRelative
            ? 'Số CCCD / Mã định danh cá nhân (để trống nếu là trẻ em chưa có CCCD)'
            : 'Số CCCD / Mã định danh cá nhân (cho phép để trống)'}
        </label>
        <input
          id={`${idPrefix}-cccd`}
          type="text"
          maxLength={12}
          disabled={isVerified}
          value={values.nationalId}
          onChange={(e) => onChange({ nationalId: e.target.value })}
          placeholder={isRelative ? '12 chữ số (không bắt buộc)' : '12 chữ số'}
          className={`w-full h-11 px-3.5 rounded-xl border text-sm transition-colors ${lockedCls} ${
            fieldErrors.nationalId ? 'border-error bg-error-container/40' : ''
          } focus:outline-none focus:ring-2 focus:ring-primary/20`}
        />
        {fieldErrors.nationalId ? <p className="text-xs text-error mt-1">{fieldErrors.nationalId}</p> : null}
      </div>

      <div>
        <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor={`${idPrefix}-phone`}>
          Số điện thoại liên hệ <span className="text-error">*</span>
        </label>
        <input
          id={`${idPrefix}-phone`}
          type="tel"
          value={values.phoneNumber}
          onChange={(e) => onChange({ phoneNumber: e.target.value })}
          placeholder={isRelative ? 'Có thể dùng số điện thoại của người đại diện' : '0912345678'}
          className={`w-full h-11 px-3.5 rounded-xl border text-sm bg-surface-container-low/55 focus:bg-white transition-colors ${
            fieldErrors.phoneNumber
              ? 'border-error bg-error-container/40'
              : 'border-outline-variant/75 focus:border-primary'
          } focus:outline-none focus:ring-2 focus:ring-primary/20`}
        />
        {fieldErrors.phoneNumber ? <p className="text-xs text-error mt-1">{fieldErrors.phoneNumber}</p> : null}
      </div>

      <div>
        <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor={`${idPrefix}-address`}>
          Địa chỉ thường trú / Nơi ở hiện tại <span className="text-error">*</span>
        </label>
        <input
          id={`${idPrefix}-address`}
          type="text"
          value={values.address}
          onChange={(e) => onChange({ address: e.target.value })}
          placeholder="Số nhà, đường, phường/xã, quận/huyện, tỉnh/TP"
          className={`w-full h-11 px-3.5 rounded-xl border text-sm bg-surface-container-low/55 focus:bg-white transition-colors ${
            fieldErrors.address
              ? 'border-error bg-error-container/40'
              : 'border-outline-variant/75 focus:border-primary'
          } focus:outline-none focus:ring-2 focus:ring-primary/20`}
        />
        {fieldErrors.address ? <p className="text-xs text-error mt-1">{fieldErrors.address}</p> : null}
      </div>
    </div>
  );
};
