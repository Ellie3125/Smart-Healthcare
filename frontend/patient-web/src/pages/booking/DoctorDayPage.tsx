import React from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import { getVNDateISO } from '../../shared/lib/datetime';

/**
 * Chuyển hướng từ đường dẫn cũ `/booking/doctors/:doctorId?date=` (chatbot đang dùng)
 * sang wizard đặt lịch `/booking?step=1&doctorId=...&date=...`.
 */
export const DoctorDayPage: React.FC = () => {
  const { doctorId = '' } = useParams<{ doctorId: string }>();
  const [searchParams] = useSearchParams();
  const date = searchParams.get('date') || getVNDateISO();
  const specialtyId = searchParams.get('specialtyId');

  const next = new URLSearchParams();
  next.set('step', '1');
  if (doctorId) next.set('doctorId', doctorId);
  if (date) next.set('date', date);
  if (specialtyId) next.set('specialtyId', specialtyId);

  return <Navigate to={`/booking?${next.toString()}`} replace />;
};
