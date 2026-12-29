import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { clinicalApi } from '../../api/clinicalApi';
import { extractPatientError } from '../../shared/lib/errors';

/**
 * Kết quả khám đã công bố, hiện ngay trong khung chat. Web đọc thẳng từ .NET bằng phiên của bệnh nhân: nội dung bệnh án
 * không đi qua dịch vụ chatbot, không tới model và không lưu cùng đoạn chat (contract docs/api/chatbot.md §5.1).
 */
export const EncounterResult: React.FC<{ encounterId: string }> = ({ encounterId }) => {
  const { data, isLoading, error } = useQuery({
    queryKey: ['patient', 'encounter-detail', encounterId],
    queryFn: () => clinicalApi.getEncounterDetail(encounterId),
  });

  if (isLoading) return <p className="mt-2">Đang tải kết quả...</p>;
  if (error || !data) {
    return (
      <p role="alert" className="mt-2 font-medium text-error">
        {extractPatientError(error).message}
      </p>
    );
  }
  const diagnoses = data.diagnoses ?? [];
  return (
    <section aria-label="Kết quả khám" className="mt-2 space-y-2 border-t border-outline-variant/30 pt-2">
      <div>
        <h3 className="font-semibold">Chẩn đoán của bác sĩ</h3>
        {diagnoses.length ? (
          <ul>
            {diagnoses.map((dx, i) => (
              <li key={`${dx.icdCode}-${i}`}>
                {dx.description} ({dx.icdCode}){dx.isPrimary ? ', chẩn đoán chính' : ''}
              </li>
            ))}
          </ul>
        ) : (
          <p>Bác sĩ không ghi chẩn đoán.</p>
        )}
      </div>
      {data.conclusion ? (
        <div>
          <h3 className="font-semibold">Kết luận</h3>
          <p className="whitespace-pre-wrap break-words">{data.conclusion}</p>
        </div>
      ) : null}
      {data.followUpInstruction ? (
        <div>
          <h3 className="font-semibold">Hướng dẫn theo dõi</h3>
          <p className="whitespace-pre-wrap break-words">{data.followUpInstruction}</p>
        </div>
      ) : null}
      {(data.clsResults ?? []).map((result) => (
        <div key={result.id}>
          <h3 className="font-semibold">{result.serviceName}</h3>
          {result.summaryText ? <p className="whitespace-pre-wrap break-words">{result.summaryText}</p> : null}
          {result.technicalConclusion ? <p className="whitespace-pre-wrap break-words">{result.technicalConclusion}</p> : null}
        </div>
      ))}
      <div className="flex flex-wrap gap-3 font-semibold text-primary underline">
        <Link to={`/records/${encounterId}`}>Xem đầy đủ và tệp kết quả</Link>
        {data.hasPrescription ? <Link to={`/records/${encounterId}/prescription`}>Xem đơn thuốc</Link> : null}
      </div>
    </section>
  );
};
