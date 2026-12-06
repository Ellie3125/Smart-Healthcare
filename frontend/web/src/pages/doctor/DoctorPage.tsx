import React, { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FilePlus2, FlaskConical, PhoneForwarded, Save, Send } from 'lucide-react';
import { clinicalStaffApi } from '../../api/clinicalStaffApi';
import {
  Banner,
  Button,
  Card,
  ConfirmDialog,
  DateTimeText,
  Dialog,
  ErrorState,
  FormField,
  Input,
  Skeleton,
  StatusPill,
  Tabs,
  Textarea,
  VersionConflictDialog,
  useToast,
} from '../../shared/ui';
import { createIdempotencyKey } from '../../shared/lib/idempotency';
import { ApiHttpError, extractFriendlyError } from '../../shared/lib/errors';
import { CATALOG_CACHE_OPTIONS } from '../../shared/api/cacheTimes';
import type {
  DoctorEncounterWorkspaceDto,
  Icd10CodeOption,
} from '../../types/staffWorkflow';

/**
 * DR01–DR08 & DR10 — Bàn làm việc Bác sĩ:
 * - Một nút "Gọi bệnh nhân tiếp theo" duy nhất, server tự chọn bệnh nhân theo luật điều phối (Scheduling v0.18).
 * - Bấm khi hàng trống (204) đặt phòng chờ tự gọi trong 15 phút và tự cập nhật khi nhận QueueUpdated qua SignalR.
 * - Auto-draft, ICD-10 search, chỉ định CLS (chỉ phòng đang hoạt động), Phát hành + Bổ sung có Diff.
 * - Kê đơn Full-Text Search (không tồn kho, không nút mua, không tương tác thuốc giả lập).
 * - Optimistic concurrency 409 qua VersionConflictDialog.
 */
const EMPTY_QUEUE_MESSAGE =
  'Chưa có bệnh nhân chờ. Hệ thống sẽ tự gọi người đầu tiên vào hàng trong 15 phút.';
const ICD10_PATTERN = /^[A-Z][0-9]{2}(\.[0-9A-Z]{1,4})?$/;

export const DoctorPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const [activeEncounterId, setActiveEncounterId] = useState<string>('');
  const [awaitingAutoCall, setAwaitingAutoCall] = useState(false);
  const [tab, setTab] = useState<'exam' | 'cls' | 'rx' | 'amend'>('exam');
  const [draft, setDraft] = useState<DoctorEncounterWorkspaceDto | null>(null);
  const [draftSavedHint, setDraftSavedHint] = useState<string>('');
  // Chưa có danh mục ICD-10 chuẩn: nhập tay mã + tên, kiểm định dạng như backend.
  const [icdQuery, setIcdQuery] = useState('');
  const [icdName, setIcdName] = useState('');
  const [selectedClsIds, setSelectedClsIds] = useState<string[]>([]);
  const [publishConfirmOpen, setPublishConfirmOpen] = useState(false);
  const [amendModalOpen, setAmendModalOpen] = useState(false);
  const [amendConclusion, setAmendConclusion] = useState('');
  const [amendReason, setAmendReason] = useState('');
  const [conflictState, setConflictState] = useState<{ open: boolean; currentVersion?: number; detail?: string }>({
    open: false,
  });

  const queuesQuery = useQuery({
    queryKey: ['staff', 'doctor-queues'],
    queryFn: () => clinicalStaffApi.getDoctorQueues(),
  });

  const wsQuery = useQuery({
    queryKey: ['staff', 'doctor-workspace', activeEncounterId],
    queryFn: () => clinicalStaffApi.getDoctorWorkspace(activeEncounterId),
    enabled: Boolean(activeEncounterId),
  });


  const clsServicesQuery = useQuery({
    queryKey: ['staff', 'doctor-cls-services', { pageSize: 100 }],
    queryFn: () => clinicalStaffApi.listOrderableClsServices(),
    ...CATALOG_CACHE_OPTIONS.CATALOG,
  });

  // Mở lượt đang khám của phòng khi vào trang hoặc khi hệ thống tự gọi qua SignalR (QueueUpdated -> invalidate ['staff']).
  useEffect(() => {
    const active = queuesQuery.data?.activeEncounterId;
    if (active && active !== activeEncounterId) {
      setDraft(null);
      setDraftSavedHint('');
      setSelectedClsIds([]);
      setTab('exam');
      setActiveEncounterId(active);
    }
    if (active && awaitingAutoCall) {
      setAwaitingAutoCall(false);
      const ticketNumber = queuesQuery.data?.activeTicket?.ticketNumber;
      pushToast(
        ticketNumber
          ? `Đang mời bệnh nhân vé ${ticketNumber} vào phòng khám.`
          : 'Hệ thống đã tự gọi bệnh nhân vào phòng khám.',
        'success',
      );
    }
  }, [
    queuesQuery.data?.activeEncounterId,
    queuesQuery.data?.activeTicket?.ticketNumber,
    activeEncounterId,
    awaitingAutoCall,
    pushToast,
  ]);

  useEffect(() => {
    if (wsQuery.data) {
      setDraft(wsQuery.data);
      setAmendConclusion(wsQuery.data.conclusion || '');
    }
  }, [wsQuery.data]);

  const handleEmptyQueue = () => {
    setAwaitingAutoCall(true);
    pushToast(EMPTY_QUEUE_MESSAGE, 'info');
  };

  const callNextMutation = useMutation({
    mutationFn: () =>
      clinicalStaffApi.callNextDoctorPatient('Initial', createIdempotencyKey('doc-call-next')),
    onSuccess: (res: { encounterId: string; ticketNumber: string } | null | undefined) => {
      if (!res) {
        handleEmptyQueue();
        return;
      }
      setAwaitingAutoCall(false);
      if (res.encounterId) {
        setDraft(null);
        setDraftSavedHint('');
        setSelectedClsIds([]);
        setTab('exam');
        setActiveEncounterId(res.encounterId);
      }
      pushToast(`Đang mời bệnh nhân vé ${res.ticketNumber} vào phòng khám.`, 'success');
      queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-queues'] });
    },
    onError: (err) => {
      // clinicalStaffApi trên dev ném QUEUE_EMPTY (409) khi API trả 204; xử lý thống nhất như null.
      if (err instanceof ApiHttpError && err.code === 'QUEUE_EMPTY') {
        handleEmptyQueue();
        return;
      }
      pushToast(extractFriendlyError(err).message, 'danger');
    },
  });

  const activeTicket = queuesQuery.data?.activeTicket;
  const ticketMutation = useMutation({
    mutationFn: (action: 'start' | 'finish') =>
      action === 'start'
        ? clinicalStaffApi.startTicket(activeTicket!.queueTicketId)
        : clinicalStaffApi.finishTicket(activeTicket!.queueTicketId),
    onSuccess: (_res, action) => {
      pushToast(action === 'start' ? 'Đã bắt đầu khám.' : 'Đã xong lượt khám tại phòng.', 'success');
      if (action === 'finish') {
        queryClient.setQueryData<Awaited<ReturnType<typeof clinicalStaffApi.getDoctorQueues>> | undefined>(
          ['staff', 'doctor-queues'],
          (prev) => (prev ? { ...prev, activeEncounterId: undefined, activeTicket: undefined } : prev),
        );
        setActiveEncounterId('');
        setDraft(null);
        setDraftSavedHint('');
        setSelectedClsIds([]);
        setTab('exam');
        setPublishConfirmOpen(false);
        setAmendModalOpen(false);
      }
      queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-queues'] });
      if (activeEncounterId) {
        queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-workspace', activeEncounterId] });
      }
    },
    onError: (err) => pushToast(extractFriendlyError(err).message, 'danger'),
  });

  const saveDraftMutation = useMutation({
    mutationFn: (payload: DoctorEncounterWorkspaceDto) => {
      if (autoDraftTimerRef.current !== null) {
        window.clearTimeout(autoDraftTimerRef.current);
        autoDraftTimerRef.current = null;
      }
      return clinicalStaffApi.saveDoctorDraft(payload.encounterId, {
        symptoms: payload.symptoms,
        clinicalNotes: payload.clinicalNotes,
        diagnoses: payload.diagnoses,
        conclusion: payload.conclusion,
        followUpInstruction: payload.followUpInstruction,
        version: payload.version,
      });
    },
    // Chỉ lấy version/trạng thái/CLS mới từ server; nội dung form giữ bản bác sĩ đang gõ.
    onSuccess: (updated) => {
      setDraft((prev) => (prev ? { ...prev, version: updated.version, status: updated.status, clsOrders: updated.clsOrders } : updated));
      setDraftSavedHint(`Đã lưu nháp lúc ${new Date().toLocaleTimeString('vi-VN')}`);
    },
    onError: (err) => {
      const parsed = extractFriendlyError(err);
      if (parsed.isConflict) {
        setConflictState({ open: true, currentVersion: parsed.currentVersion, detail: parsed.message });
      } else {
        pushToast(parsed.message, 'danger');
      }
    },
  });

  const orderClsMutation = useMutation({
    mutationFn: () =>
      clinicalStaffApi.orderClsServices(
        activeEncounterId,
        selectedClsIds,
        createIdempotencyKey(`cls-ord-${activeEncounterId}`),
      ),
    onSuccess: (updated) => {
      setDraft(updated);
      setSelectedClsIds([]);
      pushToast('Đã phát sinh đợt chỉ định CLS cho bệnh nhân.', 'success');
    },
    onError: (err) => pushToast(extractFriendlyError(err).message, 'danger'),
  });

  const publishMutation = useMutation({
    mutationFn: () => {
      if (autoDraftTimerRef.current !== null) {
        window.clearTimeout(autoDraftTimerRef.current);
        autoDraftTimerRef.current = null;
      }
      return clinicalStaffApi.publishEncounter(
        activeEncounterId,
        draft!.version,
        createIdempotencyKey(`pub-${activeEncounterId}`),
      );
    },
    onSuccess: (updated) => {
      setDraft(updated);
      setPublishConfirmOpen(false);
      pushToast('Đã phát hành hồ sơ bệnh án cho bệnh nhân.', 'success');
      queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-queues'] });
    },
    onError: (err) => {
      const parsed = extractFriendlyError(err);
      if (parsed.isConflict) {
        setPublishConfirmOpen(false);
        setConflictState({ open: true, currentVersion: parsed.currentVersion, detail: parsed.message });
      } else {
        pushToast(parsed.message, 'danger');
      }
    },
  });

  const amendMutation = useMutation({
    mutationFn: () =>
      clinicalStaffApi.amendEncounter(
        activeEncounterId,
        {
          version: draft!.version,
          amendedConclusion: amendConclusion,
          amendReason,
        },
        createIdempotencyKey(`amend-${activeEncounterId}`),
      ),
    onSuccess: (updated) => {
      setDraft(updated);
      setAmendModalOpen(false);
      setAmendReason('');
      pushToast('Đã bổ sung hồ sơ sau phát hành.', 'success');
    },
    onError: (err) => pushToast(extractFriendlyError(err).message, 'danger'),
  });

  // Auto-draft nhẹ sau khi ngừng gõ 1.8 giây; hủy timer nếu đã lưu/phát hành để tránh 409 conflict giả.
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const autoDraftTimerRef = useRef<number | null>(null);
  useEffect(() => {
    if (!draft || !wsQuery.data || draft.status === 'Published' || draft.status === 'Amended') return;
    if (draft.symptoms === wsQuery.data.symptoms && draft.conclusion === wsQuery.data.conclusion) return;
    const t = window.setTimeout(() => {
      autoDraftTimerRef.current = null;
      const cur = draftRef.current;
      if (cur && cur.status !== 'Published' && cur.status !== 'Amended') {
        saveDraftMutation.mutate(cur);
      }
    }, 1800);
    autoDraftTimerRef.current = t;
    return () => {
      window.clearTimeout(t);
      if (autoDraftTimerRef.current === t) autoDraftTimerRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft?.symptoms, draft?.conclusion, draft?.status]);

  const addIcd = (codeObj: Icd10CodeOption) => {
    setDraft((prev) => {
      if (!prev || prev.diagnoses.some((d) => d.code === codeObj.code)) return prev;
      return { ...prev, diagnoses: [...prev.diagnoses, codeObj] };
    });
  };

  const isPublished = draft?.status === 'Published' || draft?.status === 'Amended';

  return (
    <div className="space-y-5">
      <div>
        <h1 className="font-headline-md text-2xl font-extrabold tracking-tight text-on-surface">
          Bàn làm việc Bác sĩ (DR01–DR10)
        </h1>
      </div>

      {/* Bố cục: cột trái một nút gọi duy nhất (server chọn vé), cột phải là ca đang xử lý */}
      <div className="grid gap-5 lg:grid-cols-12 items-start">
        {/* Một nút "Gọi bệnh nhân tiếp theo" duy nhất, không khóa khi hàng trống để kích hoạt tự gọi 15 phút */}
        <div className="space-y-3 lg:col-span-3">
          <Card title="Điều phối phòng khám">
            <div className="space-y-3">
              <Button
                size="sm"
                variant="primary"
                className="w-full justify-center"
                leftIcon={<PhoneForwarded className="h-3.5 w-3.5" />}
                loading={callNextMutation.isPending}
                disabled={callNextMutation.isPending || Boolean(activeTicket)}
                onClick={() => callNextMutation.mutate()}
              >
                Gọi bệnh nhân tiếp theo
              </Button>
              {activeTicket ? (
                <p className="text-xs text-on-surface-variant">
                  Đang phục vụ vé <strong className="font-mono text-primary">{activeTicket.ticketNumber}</strong>. Bấm Xong lượt để gọi tiếp.
                </p>
              ) : awaitingAutoCall ? (
                <Banner tone="info">{EMPTY_QUEUE_MESSAGE}</Banner>
              ) : (
                <p className="text-xs text-on-surface-variant">
                  Phòng đang sẵn sàng; hệ thống tự chọn bệnh nhân tiếp theo theo thứ tự ưu tiên.
                </p>
              )}
            </div>
          </Card>
        </div>

        <div className="lg:col-span-9">
          {!activeEncounterId && (queuesQuery.isLoading || queuesQuery.data?.activeEncounterId) ? (
            <Card><Skeleton rows={5} /></Card>
          ) : !activeEncounterId && activeTicket ? (
            <Card
              title={`Ca đang xử lý: ${activeTicket.ticketNumber} — ${activeTicket.patientName || 'Bệnh nhân'}`}
              actions={
                <div className="flex flex-wrap items-center gap-2">
                  {activeTicket.status === 'Called' ? (
                    <Button size="sm" variant="secondary" loading={ticketMutation.isPending} onClick={() => ticketMutation.mutate('start')}>
                      Bắt đầu khám
                    </Button>
                  ) : null}
                  {activeTicket.status === 'InProgress' ? (
                    <Button size="sm" variant="outline" loading={ticketMutation.isPending} onClick={() => ticketMutation.mutate('finish')}>
                      Xong lượt tại phòng
                    </Button>
                  ) : null}
                </div>
              }
            >
              <Banner tone="warning">
                Đã gọi vé {activeTicket.ticketNumber} nhưng hàng đợi phòng chưa trả mã lượt khám (encounterId). Vui lòng tải lại hoặc kiểm tra API hàng đợi.
              </Banner>
            </Card>
          ) : !activeEncounterId ? (
            <Card title="Ca đang xử lý">
              <p className="text-sm text-on-surface-variant">
                Chưa có bệnh nhân đang khám tại phòng. Bấm <strong>Gọi bệnh nhân tiếp theo</strong> để mời người tiếp theo hoặc bật chế độ chờ tự gọi.
              </p>
            </Card>
          ) : wsQuery.isLoading || !draft ? (
            <Card><Skeleton rows={5} /></Card>
          ) : wsQuery.isError ? (
            <ErrorState message={extractFriendlyError(wsQuery.error).message} onRetry={() => wsQuery.refetch()} />
          ) : (
            <Card
              title={activeTicket ? `Ca đang xử lý: ${activeTicket.ticketNumber} — ${activeTicket.patientName}` : `Lượt khám ${draft.encounterCode}`}
              subtitle={`${draft.encounterCode} • ${draft.vitalsSummary || 'Chưa có sinh hiệu'}${draftSavedHint ? ` • ${draftSavedHint}` : ''}`}
              actions={
                <div className="flex flex-wrap items-center gap-2 max-w-full">
                  <StatusPill status={draft.status} />
                  {activeTicket?.status === 'Called' ? (
                    <Button size="sm" variant="secondary" loading={ticketMutation.isPending} onClick={() => ticketMutation.mutate('start')}>
                      Bắt đầu khám
                    </Button>
                  ) : null}
                  {activeTicket?.status === 'InProgress' ? (
                    <Button size="sm" variant="outline" loading={ticketMutation.isPending} onClick={() => ticketMutation.mutate('finish')}>
                      Xong lượt tại phòng
                    </Button>
                  ) : null}
                  <Button
                    size="sm"
                    variant="outline"
                    leftIcon={<Save className="h-3.5 w-3.5" />}
                    loading={saveDraftMutation.isPending}
                    disabled={isPublished}
                    onClick={() => saveDraftMutation.mutate(draft)}
                  >
                    Lưu nháp
                  </Button>
                  {!isPublished ? (
                    <Button
                      size="sm"
                      variant="primary"
                      leftIcon={<Send className="h-3.5 w-3.5" />}
                      onClick={() => setPublishConfirmOpen(true)}
                    >
                      Phát hành hồ sơ
                    </Button>
                  ) : (
                    <Button size="sm" variant="warning" onClick={() => setAmendModalOpen(true)}>
                      Bổ sung sau phát hành
                    </Button>
                  )}
                </div>
              }
            >
          <Tabs
            activeId={tab}
            onChange={(id) => setTab(id as typeof tab)}
            tabs={[
              { id: 'exam', label: 'Khám & ICD-10' },
              { id: 'cls', label: 'Chỉ định & KQ CLS', count: draft.clsOrders.length },
              { id: 'rx', label: 'Kê đơn thuốc', count: draft.prescriptionItems.length },
              { id: 'amend', label: 'Lịch sử bổ sung', count: draft.amendmentHistory.length },
            ]}
          />

          {tab === 'exam' ? (
            <div className="mt-4 space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <FormField label="Triệu chứng cơ năng">
                  {(props) => (
                    <Textarea
                      {...props}
                      disabled={isPublished}
                      value={draft.symptoms}
                      onChange={(e) => setDraft((p) => (p ? { ...p, symptoms: e.target.value } : p))}
                    />
                  )}
                </FormField>
                <FormField label="Khám thực thể lâm sàng">
                  {(props) => (
                    <Textarea
                      {...props}
                      disabled={isPublished}
                      value={draft.clinicalNotes}
                      onChange={(e) => setDraft((p) => (p ? { ...p, clinicalNotes: e.target.value } : p))}
                    />
                  )}
                </FormField>
              </div>

              <div className="space-y-2">
                <div className="grid gap-2 sm:grid-cols-[160px_1fr_auto] sm:items-end">
                  <FormField label="Mã ICD-10">
                    {(props) => (
                      <Input
                        {...props}
                        disabled={isPublished}
                        value={icdQuery}
                        onChange={(e) => setIcdQuery(e.target.value.toUpperCase())}
                        placeholder="VD: I10"
                      />
                    )}
                  </FormField>
                  <FormField label="Tên chẩn đoán">
                    {(props) => (
                      <Input
                        {...props}
                        disabled={isPublished}
                        value={icdName}
                        onChange={(e) => setIcdName(e.target.value)}
                        placeholder="VD: Tăng huyết áp vô căn"
                      />
                    )}
                  </FormField>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={isPublished || !ICD10_PATTERN.test(icdQuery.trim()) || !icdName.trim()}
                    onClick={() => {
                      addIcd({ code: icdQuery.trim(), name: icdName.trim() });
                      setIcdQuery('');
                      setIcdName('');
                    }}
                  >
                    + Thêm chẩn đoán
                  </Button>
                </div>
                <div className="flex flex-wrap gap-2 pt-1">
                  {draft.diagnoses.map((d) => (
                    <span
                      key={d.code}
                      className="rounded-full bg-[#d4f7e2] px-3 py-1 text-xs font-medium text-[#005231]"
                    >
                      {d.code} — {d.name}
                    </span>
                  ))}
                </div>
              </div>

              <div className="grid gap-4 md:grid-cols-2">
                <FormField label="Kết luận chẩn đoán">
                  {(props) => (
                    <Textarea
                      {...props}
                      disabled={isPublished}
                      value={draft.conclusion}
                      onChange={(e) => setDraft((p) => (p ? { ...p, conclusion: e.target.value } : p))}
                    />
                  )}
                </FormField>
                <FormField label="Lời dặn theo dõi / tái khám">
                  {(props) => (
                    <Textarea
                      {...props}
                      disabled={isPublished}
                      value={draft.followUpInstruction}
                      onChange={(e) => setDraft((p) => (p ? { ...p, followUpInstruction: e.target.value } : p))}
                    />
                  )}
                </FormField>
              </div>
            </div>
          ) : null}

          {tab === 'cls' ? (
            <div className="mt-4 space-y-5">
              <div>
                <h3 className="mb-2 text-sm font-semibold text-[#0f1f18]">Chỉ định Cận lâm sàng mới (chỉ dịch vụ có phòng mở)</h3>
                <div className="grid gap-2 sm:grid-cols-2">
                  {(clsServicesQuery.data ?? []).map((svc) => {
                    const checked = selectedClsIds.includes(svc.id);
                    return (
                      <label
                        key={svc.id}
                        className={`flex items-center justify-between gap-2 rounded-xl p-3 text-xs transition-colors ${
                          svc.hasActiveRoom
                            ? checked
                              ? 'bg-primary-container/50 ring-1 ring-primary'
                              : 'bg-surface-container-low/70 hover:bg-surface-container-low'
                            : 'bg-error-container/60 text-[#93000a] opacity-75'
                        }`}
                      >
                        <div className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            disabled={!svc.hasActiveRoom || isPublished}
                            checked={checked}
                            onChange={(e) =>
                              setSelectedClsIds((prev) =>
                                e.target.checked ? [...prev, svc.id] : prev.filter((id) => id !== svc.id),
                              )
                            }
                          />
                          <span>
                            <strong>{svc.code}</strong> — {svc.name}
                          </span>
                        </div>
                        {!svc.hasActiveRoom ? <span className="text-[#ba1a1a]">Ngưng phòng</span> : null}
                      </label>
                    );
                  })}
                </div>
                <div className="mt-3 flex justify-end">
                  <Button
                    variant="primary"
                    size="sm"
                    leftIcon={<FlaskConical className="h-4 w-4" />}
                    disabled={selectedClsIds.length === 0 || isPublished}
                    loading={orderClsMutation.isPending}
                    onClick={() => orderClsMutation.mutate()}
                  >
                    Tạo chỉ định CLS ({selectedClsIds.length})
                  </Button>
                </div>
              </div>

              <div className="space-y-2.5">
                <h3 className="text-sm font-semibold text-on-surface">Theo dõi &amp; Kết quả CLS</h3>
                {draft.clsOrders.map((ord) => (
                  <div key={ord.id} className="rounded-xl bg-surface-container-low/70 p-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <strong className="text-on-surface">{ord.serviceName}</strong>
                      <StatusPill status={ord.status} />
                    </div>
                    {ord.summaryText ? <p className="mt-1.5 text-on-surface">{ord.summaryText}</p> : null}
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'rx' ? (
            <div className="mt-4 space-y-4">
              <Banner tone="info">
                Hệ thống chỉ lập đơn, không bán hay cấp phát thuốc — Chỉ hiển thị hoạt chất y khoa chuẩn.
              </Banner>
              <Banner tone="warning" title="Chưa lưu được đơn thuốc trên hệ thống">
                Backend chưa có API kê đơn; mục này chỉ hiển thị đơn đã có của lượt khám.
              </Banner>

              <div className="space-y-2">
                {draft.prescriptionItems.map((line, idx) => (
                  <div key={`${line.drugId}-${idx}`} className="rounded-xl bg-surface-container-low/75 p-3.5 text-xs">
                    <div className="flex items-center justify-between">
                      <strong className="text-on-surface">{idx + 1}. {line.drugName} ({line.activeIngredient})</strong>
                      <span className="font-data-tabular font-semibold text-primary">{line.quantity} {line.unit}</span>
                    </div>
                    <p className="mt-1 text-on-surface-variant">{line.dosage} • {line.frequency} • {line.durationDays} ngày</p>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {tab === 'amend' ? (
            <div className="mt-4 space-y-3">
              {draft.amendmentHistory.length === 0 ? (
                <p className="text-xs text-on-surface-variant">Chưa có bổ sung nào sau phát hành.</p>
              ) : (
                draft.amendmentHistory.map((h) => (
                  <div key={h.version} className="rounded-xl border-l-4 border-l-[#f59e0b] bg-[#fef3c7]/50 p-3.5 text-xs">
                    <p className="font-semibold text-on-surface">
                      Phiên bản v{h.version} • <DateTimeText value={h.amendedAt} />
                    </p>
                    <p className="mt-1 font-mono text-on-surface">{h.summaryDiff}</p>
                  </div>
                ))
              )}
            </div>
          ) : null}
        </Card>
      )}
        </div>
      </div>

      <ConfirmDialog
        open={publishConfirmOpen}
        onClose={() => setPublishConfirmOpen(false)}
        onConfirm={() => publishMutation.mutate()}
        loading={publishMutation.isPending}
        title="Xác nhận phát hành hồ sơ bệnh án"
        confirmLabel="Phát hành chính thức"
        message={
          <div className="flex items-start gap-2">
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-[#006a41]" aria-hidden="true" />
            <span>
              Sau khi phát hành, kết luận khám và đơn thuốc sẽ hiển thị ngay cho bệnh nhân trên cổng thông tin. Mọi chỉnh sửa tiếp theo sẽ được ghi nhận thành bản bổ sung có vết.
            </span>
          </div>
        }
      />

      <Dialog
        open={amendModalOpen}
        onClose={() => setAmendModalOpen(false)}
        title="Bổ sung hồ sơ sau phát hành (DR08)"
        footer={
          <>
            <Button variant="outline" onClick={() => setAmendModalOpen(false)}>Hủy</Button>
            <Button
              variant="warning"
              leftIcon={<FilePlus2 className="h-4 w-4" />}
              loading={amendMutation.isPending}
              disabled={!amendConclusion.trim() || !amendReason.trim()}
              onClick={() => amendMutation.mutate()}
            >
              Lưu bản bổ sung
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <Banner tone="info">Bản kết luận trước: {draft?.conclusion || '—'}</Banner>
          <FormField label="Kết luận cập nhật mới" required>
            {(props) => <Textarea {...props} value={amendConclusion} onChange={(e) => setAmendConclusion(e.target.value)} />}
          </FormField>
          <FormField label="Lý do bổ sung" required>
            {(props) => <Textarea {...props} value={amendReason} onChange={(e) => setAmendReason(e.target.value)} placeholder="Ghi rõ lý do y khoa..." />}
          </FormField>
        </div>
      </Dialog>

      <VersionConflictDialog
        open={conflictState.open}
        onClose={() => setConflictState({ open: false })}
        onReloadLatest={() => {
          setConflictState({ open: false });
          wsQuery.refetch();
        }}
        entityName="Hồ sơ khám bệnh"
        currentVersion={conflictState.currentVersion}
        serverDetail={conflictState.detail}
      />
    </div>
  );
};
