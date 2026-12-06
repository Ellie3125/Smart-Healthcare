using Clinical.Contracts;
using IdentityPatients.Contracts;
using Microsoft.EntityFrameworkCore;
using Scheduling.Application.Queues;
using Scheduling.Contracts;
using Scheduling.Domain.Entities;
using Scheduling.Infrastructure.Persistence;
using Shared.Abstractions;

namespace Scheduling.Infrastructure.Queues;

/// <summary>
/// Station chờ người (QUE-001): bác sĩ bấm gọi gặp hàng trống, sau đó có vé vào hàng của phòng (check-in, vé quay lại kích hoạt)
/// thì hệ thống gọi thay bác sĩ bằng đúng luật gọi số. QueueCalled phát ra như bấm tay nên bệnh nhân nhận "đến lượt".
/// Gửi lại sự kiện không gọi hai lần: station đã có người thì CallNext trả vé đang gọi.
/// </summary>
public sealed class AutoCallHandler(SchedulingDbContext db, IDbClock clock, IQueueStore store, IUnitOfWork uow,
    IClinicalModule clinical, IIdentityPatientsModule identity, QueuePolicy? policy = null)
    : IIntegrationEventHandler<TicketCheckedIn>, IIntegrationEventHandler<ReturnTicketActivated>
{
    private readonly QueuePolicy _policy = policy ?? QueuePolicy.Default;

    public Task HandleAsync(TicketCheckedIn e, CancellationToken ct) => CallAsync(e.AssignedRoomId, ct);

    public Task HandleAsync(ReturnTicketActivated e, CancellationToken ct) => CallAsync(e.RoomId, ct);

    private async Task CallAsync(Guid roomId, CancellationToken ct)
    {
        var since = await clock.GetUtcNowAsync(ct) - _policy.AutoCallWindow;
        var stations = await db.Set<ServiceStation>().AsNoTracking()
            .Where(s => s.RoomId == roomId && s.IsActive && s.AwaitingCallSinceUtc >= since && s.AwaitingCallByUserId != null)
            .OrderBy(s => s.AwaitingCallSinceUtc)
            .Select(s => new { s.Id, UserId = s.AwaitingCallByUserId!.Value }).ToListAsync(ct);
        if (stations.Count == 0) return;

        var queue = new QueueService(store, uow, clinical, identity, clock, _policy);
        foreach (var station in stations)
        {
            var outcome = await queue.CallNextAsync(new CallNext(roomId, station.Id, station.UserId, AutoCall: true), ct);
            if (outcome.Result == QueueResult.QueueEmpty) return;
            // Station đã có người từ trước (bấm tay song song): bỏ đánh dấu để không tự gọi sau khi khám xong người đó.
            if (outcome.AlreadyCalled)
                await db.Set<ServiceStation>().Where(s => s.Id == station.Id)
                    .ExecuteUpdateAsync(s => s.SetProperty(x => x.AwaitingCallSinceUtc, (DateTime?)null)
                        .SetProperty(x => x.AwaitingCallByUserId, (Guid?)null), ct);
        }
    }
}
