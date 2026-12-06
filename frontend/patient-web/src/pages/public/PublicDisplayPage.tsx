import React, { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { bookingApi } from '../../api/bookingApi';
import { createPatientRealtimeConnection } from '../../shared/lib/signalr';
import { BrandLogo, Button, DateTimeText, ErrorState, Skeleton } from '../../shared/ui';
import { extractPatientError, PatientApiError } from '../../shared/lib/errors';

const PRESET_ROOMS = [
  { id: '33333333-3333-3333-3333-333333330011', code: 'PK01', label: 'PK01 — Phòng khám Tiêu hóa 01' },
  { id: '33333333-3333-3333-3333-333333330012', code: 'PK02', label: 'PK02 — Phòng khám Tai Mũi Họng 02' },
  { id: '33333333-3333-3333-3333-333333330013', code: 'PK03', label: 'PK03 — Phòng khám Da liễu 03' },
  { id: '33333333-3333-3333-3333-333333330014', code: 'PK04', label: 'PK04 — Phòng khám Nội tổng quát 04' },
  { id: '33333333-3333-3333-3333-333333330015', code: 'PK05', label: 'PK05 — Phòng khám Tim mạch 05' },
  { id: '33333333-3333-3333-3333-333333330016', code: 'PK06', label: 'PK06 — Phòng khám Hô hấp 06' },
  { id: '33333333-3333-3333-3333-333333330020', code: 'PK10', label: 'PK10 — Phòng khám Nhi 10' },
  { id: '33333333-3333-3333-3333-333333330003', code: 'XN01', label: 'XN01 — Phòng Xét nghiệm Y học 01' },
  { id: '33333333-3333-3333-3333-333333330004', code: 'SA01', label: 'SA01 — Phòng Siêu âm Tổng quát 01' },
  { id: '33333333-3333-3333-3333-333333330001', code: 'XQ01', label: 'XQ01 — Phòng Chụp X-Quang 01' },
  { id: '33333333-3333-3333-3333-333333330006', code: 'NS01', label: 'NS01 — Phòng Nội soi Tiêu hóa 01' },
];

/**
 * TV01 (`/display?roomId=...`) — Màn hình gọi số công khai tại sảnh chờ.
 * NGUYÊN TẮC BẢO MẬT CỨNG: Chỉ hiển thị số vé và phòng/quầy, TUYỆT ĐỐI KHÔNG chứa tên hoặc bất kỳ PII nào của bệnh nhân.
 */
export const PublicDisplayPage: React.FC = () => {
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const roomId = searchParams.get('roomId')?.trim() || '';
  const [manualRoomId, setManualRoomId] = useState('');
  const preset = PRESET_ROOMS.find((r) => r.id.toLowerCase() === roomId.toLowerCase());

  const boardQuery = useQuery({
    queryKey: ['public', 'display-board', roomId],
    queryFn: () => bookingApi.getPublicDisplayBoard(roomId || undefined, preset?.label),
    refetchInterval: 10000,
  });

  useEffect(() => {
    const hubPath = roomId ? `/hubs/public-display?roomId=${encodeURIComponent(roomId)}` : '/hubs/public-display';
    const conn = createPatientRealtimeConnection(
      hubPath,
      () => null,
      ['DisplayBoardUpdated'],
      {
        onReconnected: () => {
          queryClient.invalidateQueries({ queryKey: ['public', 'display-board'] });
        },
        onEvent: () => {
          queryClient.invalidateQueries({ queryKey: ['public', 'display-board'] });
        },
      },
    );
    conn.start();
    return () => {
      conn.stop();
    };
  }, [queryClient, roomId]);

  if (boardQuery.isLoading) {
    return (
      <div className="min-h-screen bg-[#0f1f18] p-8 text-white">
        <Skeleton rows={6} />
      </div>
    );
  }

  const isMissingRoomError =
    !roomId && boardQuery.isError && boardQuery.error instanceof PatientApiError && boardQuery.error.status === 400;

  if (isMissingRoomError) {
    return (
      <main className="min-h-screen bg-[#0f1f18] p-6 text-white sm:p-10">
        <header className="mb-8 flex items-center gap-3 border-b border-white/15 pb-5">
          <BrandLogo size="xl" surface="dark" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">Smart Healthcare</h1>
            <p className="text-sm text-[#8ef8bb]">Chọn phòng để hiển thị bảng gọi số công khai</p>
          </div>
        </header>
        <div className="mx-auto max-w-3xl space-y-6 rounded-3xl border border-white/15 bg-[#182d23] p-6 shadow-xl">
          <p className="text-sm text-white/80">Chọn nhanh phòng khám / cận lâm sàng hoặc nhập mã định danh phòng (`roomId`):</p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {PRESET_ROOMS.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setSearchParams({ roomId: r.id })}
                className="rounded-xl border border-white/15 bg-white/5 px-4 py-3 text-left text-sm font-semibold text-white transition-colors hover:bg-[#006a41]"
              >
                {r.label}
              </button>
            ))}
          </div>
          <form
            className="flex flex-wrap gap-2 pt-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (manualRoomId.trim()) setSearchParams({ roomId: manualRoomId.trim() });
            }}
          >
            <input
              type="text"
              value={manualRoomId}
              onChange={(e) => setManualRoomId(e.target.value)}
              placeholder="Nhập GUID roomId..."
              aria-label="Mã định danh phòng"
              className="flex-1 rounded-xl border border-white/20 bg-black/25 px-3.5 py-2 text-sm text-white placeholder:text-white/50"
            />
            <Button type="submit" variant="primary" disabled={!manualRoomId.trim()}>
              Mở bảng gọi số
            </Button>
          </form>
        </div>
      </main>
    );
  }

  if (boardQuery.isError || !boardQuery.data) {
    return (
      <div className="min-h-screen bg-[#ebfef2] p-8">
        <ErrorState message={extractPatientError(boardQuery.error).message} onRetry={() => boardQuery.refetch()} />
      </div>
    );
  }

  const board = boardQuery.data;

  return (
    <main className="min-h-screen bg-[#0f1f18] p-6 text-white sm:p-10">
      <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-white/15 pb-5">
        <div className="flex items-center gap-3">
          <BrandLogo size="xl" surface="dark" />
          <div>
            <h1 className="text-2xl font-bold tracking-tight sm:text-3xl">{board.hospitalName}</h1>
            <p className="text-sm text-[#8ef8bb]">Bảng gọi số thứ tự công khai tại sảnh chờ</p>
          </div>
        </div>
        <div className="text-right text-sm text-white/80">
          <span>Cập nhật: </span>
          <DateTimeText value={board.generatedAt} />
        </div>
      </header>

      <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3" aria-live="polite">
        {board.rooms.map((room) => (
          <section
            key={room.roomCode}
            className="flex flex-col justify-between rounded-3xl border border-white/15 bg-[#182d23] p-6 shadow-xl"
          >
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[#8ef8bb]">{room.roomCode}</p>
              <h2 className="mt-1 text-xl font-semibold text-white">{room.roomName}</h2>
            </div>

            <div className="my-6 rounded-2xl bg-[#006a41] px-5 py-6 text-center">
              <p className="text-xs uppercase tracking-widest text-[#d4f7e2]">Đang mời số</p>
              <p className="mt-2 text-5xl font-bold tracking-tight tabular-nums text-white sm:text-6xl">
                {room.currentTicketNumber || '—'}
              </p>
            </div>

            <div>
              <p className="text-xs uppercase tracking-wider text-white/70">Chuẩn bị kế tiếp</p>
              <div className="mt-2 flex flex-wrap gap-2">
                {room.waitingTicketNumbers.length > 0 ? (
                  room.waitingTicketNumbers.map((ticket) => (
                    <span
                      key={ticket}
                      className="rounded-xl bg-white/10 px-3.5 py-1.5 text-lg font-semibold tabular-nums text-[#8ef8bb]"
                    >
                      {ticket}
                    </span>
                  ))
                ) : (
                  <span className="text-sm text-white/60">Chưa có lượt kế tiếp</span>
                )}
              </div>
            </div>
          </section>
        ))}
      </div>
    </main>
  );
};
