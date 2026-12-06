using IdentityPatients.Contracts;
using Notifications.Contracts;
using Scheduling.Contracts;
using Shared.Abstractions;

namespace Notifications.Infrastructure.PatientNotifications;

/// <summary>Vé quay lại kích hoạt (QUE-001): ghi thông báo cho bệnh nhân, đẩy realtime để web bệnh nhân và màn hình phòng tải lại.</summary>
public sealed class ReturnTicketNotificationHandler(IUnitOfWork uow, IProcessedEventStore processed, IPatientNotificationWriter writer,
    IIdentityPatientsModule identity, IRealtimeNotifier realtime) : IIntegrationEventHandler<ReturnTicketActivated>
{
    public async Task HandleAsync(ReturnTicketActivated e, CancellationToken ct)
    {
        var recipients = await uow.ExecuteAsync<IReadOnlyList<Guid>?>(async t =>
        {
            if (!await processed.TryMarkAsync(e.EventId, "Notifications.ReturnTicketActivated.v1", t)) return null;
            await writer.SaveAsync(new(e.EventId, e.PatientId, PatientNotificationKind.ReturnTicketActivated, e.QueueTicketId), t);
            return await identity.GetPatientAppUserIdsAsync(e.PatientId, t);
        }, ct);
        if (recipients is null) return;
        // Cố gắng sau commit như QueueCalled: payload chỉ là tín hiệu, client tải lại hành trình/hàng chờ qua REST.
        var payload = new { e.EventId, e.RoomId, e.QueueTicketId, e.TicketNumber, ActivatedAtUtc = e.OccurredAtUtc };
        await Task.WhenAll(recipients.Distinct().Select(id => realtime.ToPatientUserAsync(id, RealtimeEvents.JourneyUpdated, payload, ct))
            .Append(realtime.ToStaffRoomAsync(e.RoomId, RealtimeEvents.QueueUpdated, payload, ct)));
    }
}
