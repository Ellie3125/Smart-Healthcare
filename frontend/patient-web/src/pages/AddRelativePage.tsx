import React, { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { apiClient } from '../api/client';
import {
  extractProfileApiError,
  ProfileFormFields,
  type ProfileFormValues,
  validateProfileForm,
} from '../components/ProfileFormFields';
import { Relationship } from '../types/patient';

export const AddRelativePage: React.FC = () => {
  const navigate = useNavigate();

  const [values, setValues] = useState<ProfileFormValues>({
    fullName: '',
    dateOfBirth: '',
    gender: 'Male',
    nationalId: '',
    phoneNumber: '',
    address: '',
  });
  const [relationship, setRelationship] = useState<Relationship>('Child');

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors = validateProfileForm(values, { isRelative: true });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setErrorMsg('Vui lòng kiểm tra lại thông tin có lỗi bên dưới.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    const payload = {
      fullName: values.fullName.trim(),
      dateOfBirth: values.dateOfBirth,
      gender: values.gender,
      nationalId: values.nationalId.trim() || undefined,
      phoneNumber: values.phoneNumber.trim(),
      address: values.address.trim(),
      relationship,
    };

    try {
      await apiClient.post('/api/patient/profiles', payload);
      navigate('/profiles');
    } catch (err: unknown) {
      setErrorMsg(extractProfileApiError(err, 'Không thể thêm hồ sơ người thân. Vui lòng thử lại sau.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-on-surface tracking-tight">Thêm Hồ Sơ Người Thân</h1>
          <p className="text-sm text-on-surface-variant mt-1">
            Đại diện quản lý hồ sơ khám bệnh cho con, cha mẹ, vợ/chồng hoặc người được giám hộ
          </p>
        </div>
        <Link
          to="/profiles"
          className="h-9 px-3.5 rounded-xl bg-surface-container-low text-on-surface-variant hover:bg-surface-container hover:text-on-surface text-xs font-semibold flex items-center gap-1 transition-colors shrink-0"
        >
          <span className="material-symbols-outlined text-[18px]">arrow_back</span>
          <span>Quay lại</span>
        </Link>
      </div>

      {errorMsg && (
        <div className="mb-6 p-4 rounded-xl bg-error-container flex items-start gap-3 text-sm text-[#93000a]">
          <span className="material-symbols-outlined text-[20px] shrink-0 mt-0.5">error</span>
          <div className="flex-1">{errorMsg}</div>
        </div>
      )}

      <form
        onSubmit={handleSubmit}
        className="bg-surface-container-lowest rounded-2xl border border-surface-container-highest/70 shadow-[0_1px_12px_rgba(15,31,24,0.05)] p-6 sm:p-8 space-y-5"
      >
        <div>
          <label className="block text-xs font-semibold text-on-surface mb-1.5" htmlFor="rel-relationship">
            Mối quan hệ với bạn <span className="text-error">*</span>
          </label>
          <select
            id="rel-relationship"
            value={relationship}
            onChange={(e) => setRelationship(e.target.value as Relationship)}
            className="w-full h-11 px-3.5 rounded-xl border border-outline-variant/75 bg-surface-container-low/55 text-sm font-medium text-on-surface transition-colors focus:bg-white focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
          >
            <option value="Child">Con ruột / Con nuôi (trẻ nhỏ chưa có CCCD có thể để trống)</option>
            <option value="Parent">Bố / Mẹ</option>
            <option value="Spouse">Vợ / Chồng</option>
            <option value="Other">Người thân khác / Được giám hộ hợp pháp</option>
          </select>
        </div>

        <ProfileFormFields
          values={values}
          onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
          fieldErrors={fieldErrors}
          idPrefix="rel"
          isRelative
        />

        <div className="p-4 bg-[#fef3c7]/70 rounded-xl text-xs text-[#9a5b00] flex items-start gap-2.5">
          <span className="material-symbols-outlined text-[18px] shrink-0 mt-0.5">info</span>
          <div>
            <p className="font-semibold mb-0.5">Trạng thái sau khi tạo: Chờ xác minh tại quầy (Pending)</p>
            <p>
              Hồ sơ người thân được tạo có thể đặt lịch khám ngay. Khi đến cơ sở y tế, vui lòng mang giấy khai sinh hoặc giấy tờ chứng minh quan hệ để tiếp tân xác thực danh tính đầy đủ.
            </p>
          </div>
        </div>

        <div className="pt-4 border-t border-surface-container-low flex items-center justify-end gap-3">
          <Link
            to="/profiles"
            className="h-11 px-5 rounded-xl bg-surface-container-low text-on-surface-variant hover:bg-surface-container text-sm font-semibold flex items-center transition-colors"
          >
            Hủy
          </Link>
          <button
            type="submit"
            disabled={isSubmitting}
            className="h-11 px-6 rounded-xl bg-primary text-white text-sm font-semibold hover:bg-[#005231] transition-colors flex items-center gap-2 shadow-[0_2px_8px_rgba(0,106,65,0.2)] cursor-pointer disabled:opacity-50"
          >
            {isSubmitting ? (
              <>
                <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                <span>Đang thêm người thân...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[18px]">group_add</span>
                <span>Thêm Hồ Sơ Người Thân</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
