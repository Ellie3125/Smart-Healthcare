import React, { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { adminOpsApi } from '../../api/adminOpsApi';
import {
  Button,
  Card,
  DataTable,
  Dialog,
  ErrorState,
  FormField,
  Input,
  Select,
  Skeleton,
  StatusPill,
  useToast,
} from '../../shared/ui';
import { extractFriendlyError } from '../../shared/lib/errors';
import { CATALOG_CACHE_OPTIONS } from '../../shared/api/cacheTimes';
import type { MedicalServiceCatalogItem } from '../../types/staffWorkflow';

export const MedicalServicesPage: React.FC = () => {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [category, setCategory] = useState('Laboratory');
  const [roomId, setRoomId] = useState('');
  const [roomTarget, setRoomTarget] = useState<MedicalServiceCatalogItem | null>(null);
  const [extraRoomId, setExtraRoomId] = useState('');
  const roomsQuery = useQuery({
    queryKey: ['admin', 'rooms'],
    queryFn: () => adminOpsApi.listRooms(),
    ...CATALOG_CACHE_OPTIONS.CATALOG,
  });

  const query = useQuery({
    queryKey: ['admin', 'cls-services', { pageSize: 100 }],
    queryFn: () => adminOpsApi.listMedicalServices(),
    ...CATALOG_CACHE_OPTIONS.CATALOG,
  });

  const saveMutation = useMutation({
    mutationFn: () =>
      adminOpsApi.saveMedicalService({
        code: code.trim(),
        name: name.trim(),
        category,
        roomId,
      }),
    onSuccess: () => {
      pushToast('Đã lưu dịch vụ cận lâm sàng.', 'success');
      setOpen(false);
      setCode('');
      setName('');
      queryClient.invalidateQueries({ queryKey: ['admin', 'cls-services'] });
      queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-cls-services'] });
    },
    onError: (err) => pushToast(extractFriendlyError(err).message, 'danger'),
  });

  const toggleServiceMutation = useMutation({
    mutationFn: (svc: MedicalServiceCatalogItem) =>
      adminOpsApi.updateMedicalService(svc.id, {
        name: svc.name,
        category: svc.category,
        roomId: svc.roomId,
        isMandatoryDefault: svc.isMandatoryDefault,
        isActive: !svc.isActive,
      }),
    onSuccess: () => {
      pushToast('Đã cập nhật trạng thái dịch vụ CLS.', 'success');
      queryClient.invalidateQueries({ queryKey: ['admin', 'cls-services'] });
      queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-cls-services'] });
    },
    onError: (err) => pushToast(extractFriendlyError(err).message, 'danger'),
  });

  const setRoomMutation = useMutation({
    mutationFn: ({ serviceId, targetRoomId, isActive }: { serviceId: string; targetRoomId: string; isActive: boolean }) =>
      adminOpsApi.setMedicalServiceRoom(serviceId, targetRoomId, isActive),
    onSuccess: () => {
      pushToast('Đã cập nhật phòng thực hiện dịch vụ CLS.', 'success');
      setExtraRoomId('');
      queryClient.invalidateQueries({ queryKey: ['admin', 'cls-services'] });
      queryClient.invalidateQueries({ queryKey: ['staff', 'doctor-cls-services'] });
    },
    onError: (err) => pushToast(extractFriendlyError(err).message, 'danger'),
  });

  const clsRooms = (roomsQuery.data ?? []).filter((r) => r.isActive && (!r.roomType || r.roomType !== 'Clinical'));
  const roomNameMap = new Map((roomsQuery.data ?? []).map((r) => [r.id, r.name]));
  const activeTarget = roomTarget ? (query.data ?? []).find((x) => x.id === roomTarget.id) ?? roomTarget : null;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-headline-md text-2xl font-extrabold tracking-tight text-on-surface">
            Danh mục dịch vụ Cận lâm sàng (AD08)
          </h1>
          <p className="text-sm text-on-surface-variant">Bác sĩ chỉ được chỉ định dịch vụ gắn phòng máy đang hoạt động.</p>
        </div>
        <Button leftIcon={<Plus className="h-4 w-4" />} onClick={() => setOpen(true)}>
          Thêm dịch vụ CLS
        </Button>
      </div>

      {query.isLoading ? (
        <Card><Skeleton rows={4} /></Card>
      ) : query.isError ? (
        <ErrorState message={extractFriendlyError(query.error).message} onRetry={() => query.refetch()} />
      ) : (
        <DataTable
          rowKey={(r) => r.id}
          rows={query.data ?? []}
          columns={[
            { key: 'code', header: 'Mã DV', render: (r) => <span className="font-mono font-semibold">{r.code}</span> },
            { key: 'name', header: 'Tên dịch vụ CLS', render: (r) => r.name },
            { key: 'room', header: 'Phòng thực hiện', render: (r) => r.roomName },
            {
              key: 'activeRoom',
              header: 'Phòng hoạt động',
              render: (r) => (
                <StatusPill
                  status={r.isActive && r.hasActiveRoom ? 'Active' : 'Inactive'}
                  labelOverride={!r.isActive ? 'Tạm ngưng DV' : r.hasActiveRoom ? 'Phòng đang mở' : 'Ngưng phòng máy'}
                />
              ),
            },
            {
              key: 'act',
              header: 'Thao tác',
              render: (r) => (
                <div className="flex flex-wrap gap-1.5">
                  <Button size="sm" variant="outline" onClick={() => setRoomTarget(r)}>
                    Phòng thực hiện
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    loading={toggleServiceMutation.isPending}
                    onClick={() => toggleServiceMutation.mutate(r)}
                  >
                    {r.isActive ? 'Tạm dừng' : 'Kích hoạt'}
                  </Button>
                </div>
              ),
            },
          ]}
        />
      )}

      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title="Thêm dịch vụ Cận lâm sàng"
        footer={
          <>
            <Button variant="outline" onClick={() => setOpen(false)}>Hủy</Button>
            <Button variant="primary" loading={saveMutation.isPending} disabled={!code || !name || !roomId} onClick={() => saveMutation.mutate()}>
              Lưu dịch vụ
            </Button>
          </>
        }
      >
        <div className="space-y-3">
          <FormField label="Mã dịch vụ" required>
            {(props) => <Input {...props} value={code} onChange={(e) => setCode(e.target.value)} placeholder="VD: XQ-PHOI" />}
          </FormField>
          <FormField label="Tên dịch vụ" required>
            {(props) => <Input {...props} value={name} onChange={(e) => setName(e.target.value)} placeholder="Chụp X-Quang ngực thẳng" />}
          </FormField>
          <FormField label="Nhóm">
            {(props) => (
              <Select
                {...props}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                options={[
                  { value: 'Laboratory', label: 'Xét nghiệm' },
                  { value: 'Radiology', label: 'Chẩn đoán hình ảnh' },
                  { value: 'Ultrasound', label: 'Siêu âm' },
                  { value: 'Endoscopy', label: 'Nội soi' },
                ]}
              />
            )}
          </FormField>
          <FormField label="Phòng thực hiện mặc định" required>
            {(props) => (
              <Select
                {...props}
                value={roomId}
                placeholder="Chọn phòng"
                onChange={(e) => setRoomId(e.target.value)}
                options={clsRooms.map((r) => ({ value: r.id, label: r.name }))}
              />
            )}
          </FormField>
          <p className="text-xs text-on-surface-variant">Đơn giá dịch vụ CLS quản lý trong bảng giá, không nhập ở đây.</p>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(activeTarget)}
        onClose={() => setRoomTarget(null)}
        title={`Phòng thực hiện: ${activeTarget?.code ?? ''} — ${activeTarget?.name ?? ''}`}
        footer={<Button variant="outline" onClick={() => setRoomTarget(null)}>Đóng</Button>}
      >
        {activeTarget ? (
          <div className="space-y-4">
            <div className="space-y-2">
              {(activeTarget.rooms ?? []).map((rm) => {
                const isDefault = rm.roomId === activeTarget.roomId;
                return (
                  <div key={rm.roomId} className="flex items-center justify-between gap-2 rounded-xl bg-surface-container-low/70 p-3 text-xs">
                    <div>
                      <span className="font-semibold text-on-surface">{roomNameMap.get(rm.roomId) || rm.roomId}</span>
                      {isDefault ? <span className="ml-2 text-primary font-semibold">(Mặc định)</span> : null}
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusPill status={rm.isActive ? 'Active' : 'Inactive'} />
                      {!isDefault ? (
                        <Button
                          size="sm"
                          variant="outline"
                          loading={setRoomMutation.isPending}
                          onClick={() =>
                            setRoomMutation.mutate({
                              serviceId: activeTarget.id,
                              targetRoomId: rm.roomId,
                              isActive: !rm.isActive,
                            })
                          }
                        >
                          {rm.isActive ? 'Tắt phòng' : 'Bật phòng'}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex items-end gap-2 border-t border-surface-container-high pt-3">
              <div className="flex-1">
                <FormField label="Thêm phòng CLS thực hiện">
                  {(props) => (
                    <Select
                      {...props}
                      value={extraRoomId}
                      placeholder="Chọn phòng CLS"
                      onChange={(e) => setExtraRoomId(e.target.value)}
                      options={clsRooms
                        .filter((r) => !(activeTarget.rooms ?? []).some((m) => m.roomId === r.id))
                        .map((r) => ({ value: r.id, label: r.name }))}
                    />
                  )}
                </FormField>
              </div>
              <Button
                size="sm"
                variant="primary"
                disabled={!extraRoomId}
                loading={setRoomMutation.isPending}
                onClick={() =>
                  setRoomMutation.mutate({ serviceId: activeTarget.id, targetRoomId: extraRoomId, isActive: true })
                }
              >
                Gán phòng
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
    </div>
  );
};
