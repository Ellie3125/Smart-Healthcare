import React, { useEffect, useState } from 'react';
import { CheckCircle2, Info } from 'lucide-react';
import { apiClient } from '../../api/client';
import {
  extractProfileApiError,
  ProfileFormFields,
  type ProfileFormValues,
  validateProfileForm,
} from '../../components/ProfileFormFields';
import { Banner, Button, Dialog, Stepper } from '../../shared/ui';
import type { PatientProfileDto, Relationship } from '../../types/patient';
import { formatRelationshipLabel } from './bookingFlow';

const EMPTY_VALUES: ProfileFormValues = {
  fullName: '',
  dateOfBirth: '',
  gender: 'Male',
  nationalId: '',
  phoneNumber: '',
  address: '',
};

const RELATIVE_OPTIONS: { value: Relationship; label: string; hint: string }[] = [
  { value: 'Child', label: 'Con ruột / Con nuôi', hint: 'Trẻ nhỏ chưa có CCCD có thể để trống' },
  { value: 'Parent', label: 'Cha / Mẹ', hint: 'Đặt khám hộ bố, mẹ hoặc người cao tuổi' },
  { value: 'Spouse', label: 'Vợ / Chồng', hint: 'Đặt khám hộ bạn đời' },
  { value: 'Other', label: 'Người thân khác', hint: 'Người được giám hộ hợp pháp' },
];

export interface ProfileFormModalProps {
  open: boolean;
  mode: 'self' | 'relative';
  onClose: () => void;
  onCreated: (profile: PatientProfileDto) => void;
}

export const ProfileFormModal: React.FC<ProfileFormModalProps> = ({ open, mode, onClose, onCreated }) => {
  const isSelf = mode === 'self';
  const steps = isSelf
    ? [
        { id: 'info', label: 'Thông tin' },
        { id: 'confirm', label: 'Xác nhận' },
      ]
    : [
        { id: 'info', label: 'Thông tin' },
        { id: 'relationship', label: 'Quan hệ' },
        { id: 'confirm', label: 'Xác nhận' },
      ];

  const [stepIdx, setStepIdx] = useState(0);
  const [values, setValues] = useState<ProfileFormValues>(EMPTY_VALUES);
  const [relationship, setRelationship] = useState<Relationship>(isSelf ? 'Self' : 'Child');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [createdProfile, setCreatedProfile] = useState<PatientProfileDto | null>(null);

  useEffect(() => {
    if (!open) return;
    setStepIdx(0);
    setValues(EMPTY_VALUES);
    setRelationship(isSelf ? 'Self' : 'Child');
    setFieldErrors({});
    setErrorMsg(null);
    setIsSubmitting(false);
    setCreatedProfile(null);
  }, [open, isSelf]);

  const currentStepId = steps[stepIdx]?.id ?? 'info';

  const handleNext = () => {
    setErrorMsg(null);
    if (currentStepId === 'info') {
      const errs = validateProfileForm(values, { isRelative: !isSelf });
      setFieldErrors(errs);
      if (Object.keys(errs).length > 0) {
        setErrorMsg('Vui lòng kiểm tra lại thông tin có lỗi bên dưới.');
        return;
      }
      setStepIdx((prev) => prev + 1);
      return;
    }
    if (currentStepId === 'relationship') {
      setStepIdx((prev) => prev + 1);
    }
  };

  const handleSubmit = async () => {
    setIsSubmitting(true);
    setErrorMsg(null);
    const payload = {
      fullName: values.fullName.trim(),
      dateOfBirth: values.dateOfBirth,
      gender: values.gender,
      nationalId: values.nationalId.trim() || undefined,
      phoneNumber: values.phoneNumber.trim(),
      address: values.address.trim(),
      relationship: isSelf ? ('Self' as Relationship) : relationship,
    };

    try {
      const res = await apiClient.post<PatientProfileDto>('/api/patient/profiles', payload);
      const created: PatientProfileDto = {
        ...res.data,
        fullName: res.data?.fullName || payload.fullName,
        relationship: res.data?.relationship || payload.relationship,
        verificationStatus: res.data?.verificationStatus || 'Pending',
      };
      setCreatedProfile(created);
    } catch (err) {
      setErrorMsg(
        extractProfileApiError(
          err,
          isSelf
            ? 'Không thể tạo hồ sơ bản thân. Vui lòng thử lại sau.'
            : 'Không thể thêm hồ sơ người thân. Vui lòng thử lại sau.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDone = () => {
    if (createdProfile) {
      onCreated(createdProfile);
    } else {
      onClose();
    }
  };

  const genderLabel = values.gender === 'Male' ? 'Nam' : values.gender === 'Female' ? 'Nữ' : 'Khác';

  return (
    <Dialog
      open={open}
      onClose={isSubmitting ? () => undefined : createdProfile ? handleDone : onClose}
      title={isSelf ? 'Tạo hồ sơ bản thân' : 'Thêm thành viên'}
      description={
        createdProfile
          ? undefined
          : isSelf
            ? 'Tạo hồ sơ chính chủ để đặt lịch khám trực tuyến.'
            : 'Thêm hồ sơ người thân để đặt lịch khám hộ ngay trên trang này.'
      }
      footer={
        createdProfile ? (
          <Button variant="primary" onClick={handleDone}>
            Xong
          </Button>
        ) : (
          <>
            {stepIdx > 0 ? (
              <Button variant="outline" onClick={() => setStepIdx((prev) => prev - 1)} disabled={isSubmitting}>
                Quay lại
              </Button>
            ) : (
              <Button variant="outline" onClick={onClose} disabled={isSubmitting}>
                Huỷ
              </Button>
            )}
            {currentStepId === 'confirm' ? (
              <Button variant="primary" onClick={handleSubmit} loading={isSubmitting}>
                {isSelf ? 'Xác nhận tạo hồ sơ' : 'Xác nhận thêm'}
              </Button>
            ) : (
              <Button variant="primary" onClick={handleNext}>
                Tiếp theo
              </Button>
            )}
          </>
        )
      }
    >
      {createdProfile ? (
        <div className="flex flex-col items-center gap-3 py-4 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-full bg-secondary-container text-primary">
            <CheckCircle2 className="h-8 w-8" aria-hidden="true" />
          </div>
          <h3 className="text-lg font-bold text-on-surface">
            Đã thêm {createdProfile.fullName} vào gia đình
          </h3>
          <p className="max-w-sm text-sm text-on-surface-variant">
            Hồ sơ đã sẵn sàng để đặt lịch ngay. Khi đến khám, vui lòng mang theo CCCD/giấy tờ gốc để xác minh tại quầy.
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <Stepper steps={steps} currentStepIndex={stepIdx} />

          <div className="rounded-xl bg-[#e8f0fe] px-3.5 py-2.5 text-xs text-[#0b57d0] flex items-start gap-2">
            <Info className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
            <span>Nhập đúng như trên CCCD hoặc giấy khai sinh để việc xác minh tại quầy diễn ra nhanh chóng.</span>
          </div>

          {errorMsg ? (
            <Banner tone="danger" title="Không thể lưu hồ sơ">
              {errorMsg}
            </Banner>
          ) : null}

          {currentStepId === 'info' ? (
            <ProfileFormFields
              values={values}
              onChange={(patch) => setValues((prev) => ({ ...prev, ...patch }))}
              fieldErrors={fieldErrors}
              idPrefix={`modal-${mode}`}
              isRelative={!isSelf}
            />
          ) : null}

          {currentStepId === 'relationship' ? (
            <div className="space-y-2.5" role="radiogroup" aria-label="Chọn mối quan hệ">
              {RELATIVE_OPTIONS.map((opt) => {
                const selected = relationship === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    onClick={() => setRelationship(opt.value)}
                    className={`w-full rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                      selected
                        ? 'border-primary bg-secondary-container/45 ring-2 ring-primary/20'
                        : 'border-outline-variant/70 bg-surface-container-lowest hover:border-primary/40'
                    }`}
                  >
                    <p className="font-semibold text-on-surface">{opt.label}</p>
                    <p className="mt-0.5 text-xs text-on-surface-variant">{opt.hint}</p>
                  </button>
                );
              })}
            </div>
          ) : null}

          {currentStepId === 'confirm' ? (
            <dl className="grid gap-3 sm:grid-cols-2 rounded-xl bg-surface-container-low/65 p-4 text-sm">
              <div>
                <dt className="text-xs text-on-surface-variant">Họ và tên</dt>
                <dd className="font-semibold text-on-surface">{values.fullName.trim()}</dd>
              </div>
              <div>
                <dt className="text-xs text-on-surface-variant">Quan hệ</dt>
                <dd className="font-semibold text-on-surface">
                  {formatRelationshipLabel(isSelf ? 'Self' : relationship)}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-on-surface-variant">Ngày sinh &amp; Giới tính</dt>
                <dd className="font-semibold text-on-surface">
                  {values.dateOfBirth} • {genderLabel}
                </dd>
              </div>
              <div>
                <dt className="text-xs text-on-surface-variant">Số CCCD</dt>
                <dd className="font-semibold text-on-surface">{values.nationalId.trim() || 'Chưa cung cấp'}</dd>
              </div>
              <div>
                <dt className="text-xs text-on-surface-variant">Số điện thoại</dt>
                <dd className="font-semibold text-on-surface">{values.phoneNumber.trim()}</dd>
              </div>
              <div>
                <dt className="text-xs text-on-surface-variant">Địa chỉ</dt>
                <dd className="font-semibold text-on-surface">{values.address.trim()}</dd>
              </div>
            </dl>
          ) : null}
        </div>
      )}
    </Dialog>
  );
};
