import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { apiClient } from '../api/client';
import {
  extractProfileApiError,
  ProfileFormFields,
  type ProfileFormValues,
  validateProfileForm,
} from '../components/ProfileFormFields';
import { PatientProfileDto, Gender, VerificationStatus } from '../types/patient';

export const EditProfilePage: React.FC = () => {
  const { id } = useParams<{ id?: string }>();
  const navigate = useNavigate();
  const isEditing = !!id;

  const [values, setValues] = useState<ProfileFormValues>({
    fullName: '',
    dateOfBirth: '',
    gender: 'Male',
    nationalId: '',
    phoneNumber: '',
    address: '',
  });
  const [status, setStatus] = useState<VerificationStatus>('Pending');

  const [isLoading, setIsLoading] = useState(isEditing);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const isVerified = status === 'Verified';

  useEffect(() => {
    if (isEditing && id) {
      const loadProfile = async () => {
        setIsLoading(true);
        try {
          const res = await apiClient.get<PatientProfileDto>(`/api/patient/profiles/${id}`);
          const p = res.data;
          setValues({
            fullName: p.fullName,
            dateOfBirth: p.dateOfBirth,
            gender: p.gender as Gender,
            nationalId: p.nationalId || '',
            phoneNumber: p.phoneNumber,
            address: p.address,
          });
          setStatus(p.verificationStatus);
        } catch {
          setErrorMsg('Không thể tải thông tin hồ sơ bệnh nhân.');
        } finally {
          setIsLoading(false);
        }
      };
      loadProfile();
    }
  }, [id, isEditing]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors = validateProfileForm(values, { isVerified });
    setFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setErrorMsg('Vui lòng kiểm tra lại thông tin có lỗi bên dưới.');
      return;
    }

    setIsSubmitting(true);
    setErrorMsg(null);

    try {
      if (isEditing && id) {
        const payload = {
          phoneNumber: values.phoneNumber.trim(),
          address: values.address.trim(),
          fullName: values.fullName.trim(),
          dateOfBirth: values.dateOfBirth,
          gender: values.gender,
          nationalId: values.nationalId.trim() || null,
        };

        await apiClient.put(`/api/patient/profiles/${id}`, payload);
        navigate('/profiles');
      } else {
        const payload = {
          fullName: values.fullName.trim(),
          dateOfBirth: values.dateOfBirth,
          gender: values.gender,
          nationalId: values.nationalId.trim() || undefined,
          phoneNumber: values.phoneNumber.trim(),
          address: values.address.trim(),
          relationship: 'Self',
        };

        await apiClient.post('/api/patient/profiles', payload);
        navigate('/profiles');
      }
    } catch (err: unknown) {
      setErrorMsg(extractProfileApiError(err, 'Không thể lưu thông tin hồ sơ. Vui lòng thử lại sau.'));
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="py-20 text-center text-[#5E6F66]">
        <div className="w-8 h-8 border-3 border-[#006a41] border-t-transparent rounded-full animate-spin mx-auto mb-3"></div>
        <p className="text-sm">Đang tải thông tin hồ sơ...</p>
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto">
      <div className="mb-6 flex items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-on-surface tracking-tight">
            {isEditing ? 'Cập Nhật Hồ Sơ Bệnh Nhân' : 'Tạo Mới Hồ Sơ Bản Thân'}
          </h1>
          <p className="text-sm text-on-surface-variant mt-1">
            {isEditing
              ? 'Chỉnh sửa thông tin liên hệ và hành chính của hồ sơ'
              : 'Tạo hồ sơ y tế đại diện chính cho tài khoản của bạn'}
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

      {isVerified && (
        <div className="mb-6 p-4 rounded-xl bg-secondary-container/50 flex items-start gap-3 text-sm text-[#005231]">
          <span className="material-symbols-outlined text-[20px] shrink-0 mt-0.5">verified</span>
          <div>
            <p className="font-semibold mb-0.5">Hồ sơ đã được xác minh danh tính tại quầy.</p>
            <p className="text-xs leading-relaxed">
              Theo quy định bảo mật y tế, bạn chỉ có thể tự cập nhật số điện thoại và địa chỉ liên lạc. Để điều chỉnh họ tên, ngày sinh, giới tính hoặc số CCCD, vui lòng mang giấy tờ gốc đến quầy tiếp tân cơ sở y tế để được cập nhật.
            </p>
          </div>
        </div>
      )}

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
        <ProfileFormFields
          values={values}
          onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
          fieldErrors={fieldErrors}
          idPrefix="edit"
          isVerified={isVerified}
        />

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
                <span>Đang lưu...</span>
              </>
            ) : (
              <>
                <span className="material-symbols-outlined text-[18px]">save</span>
                <span>Lưu Thay Đổi</span>
              </>
            )}
          </button>
        </div>
      </form>
    </div>
  );
};
