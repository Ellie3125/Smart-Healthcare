using System.Text.Json;
using Clinical.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Scheduling.Domain.Entities;
using Scheduling.Domain.Enums;
using Scheduling.Infrastructure.Persistence;
using Shared.Abstractions;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Entities;
using Shared.Infrastructure.Persistence.Enums;

namespace Scheduling.Infrastructure.Queues;

public sealed class StaleVisitDayEndJob(IServiceScopeFactory scopes, IDbClock clock, ILogger<StaleVisitDayEndJob> logger)
{
    public async Task<int> RunAsync(CancellationToken ct)
    {
        List<Guid> ids;
        await using (var scope = scopes.CreateAsyncScope())
        {
            var cutoff = SqlQueueStore.StartOfVietnamDayUtc(await clock.GetUtcNowAsync(ct));
            var db = scope.ServiceProvider.GetRequiredService<SchedulingDbContext>();
            ids = await db.Set<QueueTicket>().AsNoTracking().Where(q => q.IssuedAtUtc < cutoff
                && q.QueueStatus != QueueStatus.Finished && q.QueueStatus != QueueStatus.Cancelled)
                .Select(q => q.EncounterId).Distinct().ToListAsync(ct);
            ids.AddRange(await scope.ServiceProvider.GetRequiredService<IClinicalModule>().FindUnfinishedEncounterIdsBeforeAsync(cutoff, ct));
        }
        var cancelled = 0;
        foreach (var id in ids.Distinct().Order())
        {
            try
            {
                // A failed transaction may leave tracked state; each visit gets fresh contexts and its own UoW.
                await using var scope = scopes.CreateAsyncScope();
                var services = scope.ServiceProvider;
                cancelled += await services.GetRequiredService<IUnitOfWork>().ExecuteAsync(t => CloseAsync(id,
                    services.GetRequiredService<SchedulingDbContext>(), services.GetRequiredService<IClinicalModule>(),
                    services.GetRequiredService<AuditLogWriter>(), t), ct);
            }
            catch (Exception ex) when (!ct.IsCancellationRequested)
            {
                logger.LogError(ex, "Không đóng được lượt khám cũ {EncounterId}; bỏ qua trong lượt quét này.", id);
            }
        }
        return cancelled;
    }

    private async Task<int> CloseAsync(Guid encounterId, SchedulingDbContext db, IClinicalModule clinical, AuditLogWriter audit, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null) throw new InvalidOperationException("Scheduling must participate in IUnitOfWork.");
        var encounter = await clinical.GetEncounterByIdAsync(encounterId, ct)
            ?? throw new InvalidOperationException("Không tìm thấy nguồn lượt khám của vé cũ.");
        await db.AppLockAsync(SqlQueueStore.PatientLock(encounter.PatientId), ct);
        var cutoff = SqlQueueStore.StartOfVietnamDayUtc(await clock.GetUtcNowAsync(ct));
        var pending = await db.Set<QueueTicket>().AsNoTracking().Where(q => q.EncounterId == encounterId && q.IssuedAtUtc < cutoff
            && (q.QueueStatus == QueueStatus.Waiting || q.QueueStatus == QueueStatus.Called || q.QueueStatus == QueueStatus.Deferred)).ToListAsync(ct);
        var pendingIds = pending.Select(q => q.Id).ToArray();
        var stations = await db.Set<ActiveStationAllocation>().AsNoTracking().Where(a => pendingIds.Contains(a.CurrentTicketId))
            .Select(a => a.StationId).ToListAsync(ct);
        stations.AddRange(pending.Where(q => q.TargetStationId.HasValue).Select(q => q.TargetStationId!.Value));
        foreach (var station in stations.Distinct().Order()) await db.AppLockAsync(SqlQueueStore.StationLock(station), ct);
        var tickets = await db.Set<QueueTicket>().FromSql($"SELECT * FROM scheduling.QueueTicket WITH (UPDLOCK,HOLDLOCK) WHERE EncounterId={encounterId}")
            .AsNoTracking().ToListAsync(ct);
        var now = await clock.GetUtcNowAsync(ct);
        cutoff = SqlQueueStore.StartOfVietnamDayUtc(now);
        var cancelled = 0;
        foreach (var ticket in tickets.Where(q => q.IssuedAtUtc < cutoff))
        {
            if (ticket.QueueStatus == QueueStatus.InProgress)
            {
                logger.LogWarning("Giữ vé cũ đang InProgress {TicketId} của lượt khám {EncounterId} để nhân viên xử lý.", ticket.Id, encounterId);
                continue;
            }
            if (ticket.QueueStatus is not (QueueStatus.Waiting or QueueStatus.Called or QueueStatus.Deferred)) continue;
            var changed = await db.Set<QueueTicket>().Where(q => q.Id == ticket.Id && q.IssuedAtUtc < cutoff && q.QueueStatus == ticket.QueueStatus)
                .ExecuteUpdateAsync(s => s.SetProperty(q => q.QueueStatus, QueueStatus.Cancelled).SetProperty(q => q.CompletedAtUtc, now), ct);
            if (changed == 0) continue;
            await db.Set<ActivePatientEngagement>().Where(e => e.CurrentTicketId == ticket.Id).ExecuteDeleteAsync(ct);
            await db.Set<ActiveStationAllocation>().Where(a => a.CurrentTicketId == ticket.Id).ExecuteDeleteAsync(ct);
            await audit.WriteAsync(new AuditLog { Id = Guid.CreateVersion7(), TableName = "scheduling.QueueTicket", RecordId = ticket.Id,
                ActionType = ActionType.UPDATE, ChangedColumns = "QueueStatus,CompletedAtUtc", ChangeReason = "EndOfServiceDay", TimestampUtc = now,
                OldValuesJson = JsonSerializer.Serialize(new { QueueStatus = ticket.QueueStatus.ToString() }),
                NewValuesJson = JsonSerializer.Serialize(new { QueueStatus = "Cancelled", CompletedAtUtc = now }) }, ct);
            cancelled++;
        }
        if (!await db.Set<QueueTicket>().AnyAsync(q => q.EncounterId == encounterId
            && q.QueueStatus != QueueStatus.Finished && q.QueueStatus != QueueStatus.Cancelled, ct))
            await clinical.AbandonEncounterAsync(encounterId, ct);
        return cancelled;
    }
}
