using System.Text.Json;
using Clinical.Contracts;
using IdentityPatients.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Logging;
using Scheduling.Application.Queues;
using Scheduling.Contracts;
using Scheduling.Domain.Entities;
using Scheduling.Domain.Enums;
using Scheduling.Infrastructure.Persistence;
using Shared.Abstractions;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Entities;
using Shared.Infrastructure.Persistence.Enums;

namespace Scheduling.Infrastructure.Queues;

public sealed class ReturnTicketActivationDeferredException(string code) : Exception(code);

public sealed class ReturnTicketActivationHandler(SchedulingDbContext db, IClinicalModule clinical, IIdentityPatientsModule identity,
    IUnitOfWork uow, IProcessedEventStore processed, IDbClock clock, IIntegrationEventPublisher publisher, AuditLogWriter audit)
    : IIntegrationEventHandler<ResultPublished>
{
    public Task HandleAsync(ResultPublished e, CancellationToken ct)
    {
        if (e.EventId == Guid.Empty || e.EncounterId == Guid.Empty || e.ServiceOrderId == Guid.Empty)
            throw new ArgumentException("Missing event, encounter or service-order identifier.");
        return uow.ExecuteAsync(async t =>
        {
            if (!await processed.TryMarkAsync(e.EventId, "Scheduling.ResultPublished.v1", t)) return;
            await ActivateAsync(e.EncounterId, e.ServiceOrderId, e.OperationId, t);
        }, ct);
    }

    /// <summary>
    /// Kích hoạt vé quay lại (Deferred → Waiting) khi đợt chỉ định đủ điều kiện; chưa đủ thì ném
    /// <see cref="ReturnTicketActivationDeferredException"/>. Phải chạy trong IUnitOfWork. Dùng chung cho sự kiện ResultPublished
    /// và <see cref="ReturnTicketActivationJob"/> (điều kiện có thể đủ sau khi sự kiện đã hết lượt thử lại).
    /// </summary>
    public async Task ActivateAsync(Guid encounterId, Guid serviceOrderId, Guid? operationId, CancellationToken t)
    {
        if (db.Database.CurrentTransaction is null) throw new InvalidOperationException("Scheduling must participate in IUnitOfWork.");
        var encounter = await clinical.GetEncounterByIdAsync(encounterId, t)
            ?? throw new ReturnTicketActivationDeferredException("EncounterNotFound");
        if (encounter.Status is not ("InProgress" or "WaitingCLS" or "ReturningDoctor")) return;
        await db.AppLockAsync(SqlQueueStore.PatientLock(encounter.PatientId), t);
        await db.AppLockAsync($"scheduling:service-order:{serviceOrderId:N}", t);
        var ticket = await db.Set<QueueTicket>().AsNoTracking().SingleOrDefaultAsync(q => q.ServiceOrderId == serviceOrderId
            && q.EncounterId == encounterId && q.TicketType == TicketType.ReturnConsultation, t)
            ?? throw new ReturnTicketActivationDeferredException("ReturnTicketNotFound");
        if (ticket.QueueStatus != QueueStatus.Deferred) return;
        var readiness = ReturnTicketRules.Check(encounterId, serviceOrderId, await clinical.GetServiceOrdersByEncounterIdAsync(encounterId, t));
        if (readiness == ReturnTicketReadiness.Superseded) return;
        if (readiness != ReturnTicketReadiness.Ready) throw new ReturnTicketActivationDeferredException("RequiredResultsNotPublished");
        if (ticket.TargetRoomId != encounter.OriginalRoomId) throw new ReturnTicketActivationDeferredException("OriginalRoomMismatch");
        if (await identity.GetDoctorAsync(encounter.OriginalDoctorId, t) is not { IsActive: true }
            || await identity.GetRoomAsync(encounter.OriginalRoomId, t) is not { IsActive: true })
            throw new ReturnTicketActivationDeferredException("OriginalDoctorOrRoomUnavailable");
        if (await db.Set<ServiceStation>().AnyAsync(x => x.RoomId == ticket.TargetRoomId, t)
            && !await db.Set<ServiceStation>().AnyAsync(x => x.RoomId == ticket.TargetRoomId && x.IsActive, t))
            throw new ReturnTicketActivationDeferredException("OriginalDoctorOrRoomUnavailable");
        var now = await clock.GetUtcNowAsync(t);
        // Engagement của ngày trước (vé gọi mà không bấm Xong) không tính là đang bận (FIX-034).
        var dayStart = SqlQueueStore.StartOfVietnamDayUtc(now);
        if (await db.Set<ActivePatientEngagement>().AnyAsync(x => x.PatientId == encounter.PatientId && x.AcquiredAtUtc >= dayStart, t))
            throw new ReturnTicketActivationDeferredException("PatientBusy");
        var updated = await db.Set<QueueTicket>().Where(q => q.Id == ticket.Id && q.QueueStatus == QueueStatus.Deferred)
            .ExecuteUpdateAsync(s => s.SetProperty(q => q.QueueStatus, QueueStatus.Waiting).SetProperty(q => q.ActivatedAtUtc, now), t);
        if (updated == 0) return;
        await audit.WriteAsync(new AuditLog { Id = Guid.CreateVersion7(), TableName = "scheduling.QueueTicket", RecordId = ticket.Id,
            ActionType = ActionType.UPDATE, ChangedColumns = "QueueStatus,ActivatedAtUtc", TimestampUtc = now, OperationId = operationId,
            OldValuesJson = JsonSerializer.Serialize(new { QueueStatus = "Deferred" }),
            NewValuesJson = JsonSerializer.Serialize(new { QueueStatus = "Waiting", ActivatedAtUtc = now }) }, t);
        await publisher.PublishAsync(new ReturnTicketActivated(Guid.CreateVersion7(), encounterId, encounter.PatientId, serviceOrderId,
            ticket.Id, ticket.TargetRoomId, encounter.OriginalDoctorId, ticket.TicketNumber, now, operationId), ticket.Id, t);
    }
}

/// <summary>
/// Quét mỗi phút các vé quay lại còn Deferred phát hành từ đầu ngày hôm qua (giờ Việt Nam) và thử kích hoạt lại, cùng phạm vi
/// mà sự kiện ResultPublished kích hoạt được. Sự kiện chỉ thử lại theo Outbox (5 lần, khoảng 7,5 phút) rồi DeadLetter; điều kiện
/// thường đủ muộn hơn (bấm Xong vé CLS sau khi xuất bản kết quả, bệnh nhân vừa rời station khác), nên trước đây vé kẹt Deferred mãi.
/// Vé cũ hơn thuộc lượt khám đã qua, không quét.
/// </summary>
public sealed class ReturnTicketActivationJob(ReturnTicketActivationHandler handler, SchedulingDbContext db, IUnitOfWork uow, IDbClock clock,
    ILogger<ReturnTicketActivationJob> logger)
{
    public async Task<int> RunAsync(CancellationToken ct)
    {
        var from = SqlQueueStore.StartOfVietnamDayUtc(await clock.GetUtcNowAsync(ct)).AddDays(-1);
        var due = await db.Set<QueueTicket>().AsNoTracking()
            .Where(q => q.TicketType == TicketType.ReturnConsultation && q.QueueStatus == QueueStatus.Deferred
                && q.ServiceOrderId != null && q.IssuedAtUtc >= from)
            .OrderBy(q => q.IssuedAtUtc).ThenBy(q => q.Id)
            .Select(q => new { q.Id, q.EncounterId, ServiceOrderId = q.ServiceOrderId!.Value }).ToListAsync(ct);
        var activated = 0;
        foreach (var ticket in due)
        {
            try { await uow.ExecuteAsync(t => handler.ActivateAsync(ticket.EncounterId, ticket.ServiceOrderId, null, t), ct); }
            catch (ReturnTicketActivationDeferredException) { continue; }
            // Một vé lỗi (dữ liệu, module khác) không chặn các vé sau; lượt quét kế tiếp thử lại.
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                logger.LogError(ex, "Không kích hoạt được vé quay lại {TicketId}; bỏ qua trong lượt quét này.", ticket.Id);
                continue;
            }
            if (await db.Set<QueueTicket>().AsNoTracking().AnyAsync(q => q.Id == ticket.Id && q.QueueStatus == QueueStatus.Waiting, ct))
                activated++;
        }
        return activated;
    }
}
