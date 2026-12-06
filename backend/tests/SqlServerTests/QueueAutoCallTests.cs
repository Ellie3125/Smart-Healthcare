using Microsoft.Extensions.DependencyInjection;
using Scheduling.Application.Queues;
using Scheduling.Contracts;
using Scheduling.Infrastructure.Queues;
using Xunit;

namespace SqlServerTests;

// QUE-001: station chờ người. Bác sĩ bấm gọi gặp hàng trống, vé vào hàng sau đó được tự gọi vào đúng station đó.
public sealed partial class SchedulingHoldTests
{
    [Fact]
    public async Task Queue_empty_call_arms_the_station_and_the_next_check_in_is_called_automatically()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        var station = Guid.NewGuid(); var doctor = Guid.NewGuid();
        try
        {
            await SeedStationsAsync(day.AssignedRoomId, [station]);
            await using (var scope = services.CreateAsyncScope())
                Assert.Equal(QueueResult.QueueEmpty, (await scope.ServiceProvider.GetRequiredService<QueueService>()
                    .CallNextAsync(new(day.AssignedRoomId, station, doctor), Ct)).Result);
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.ServiceStation WHERE Id = '{station}' AND AwaitingCallByUserId = '{doctor}' AND AwaitingCallSinceUtc IS NOT NULL"));

            var ticket = await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);
            var checkedIn = new TicketCheckedIn(Guid.NewGuid(), ticket.AppointmentId, ticket.PatientId, ticket.DoctorId, day.AssignedRoomId,
                ticket.ServiceDate, ticket.CheckedInAtUtc, ticket.QueueTicketId, ticket.CheckedInAtUtc, null, ticket.EncounterId);
            await DeliverAutoCallAsync(services, h => h.HandleAsync(checkedIn, Ct));
            await DeliverAutoCallAsync(services, h => h.HandleAsync(checkedIn, Ct)); // gửi lại sự kiện không gọi lần hai

            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.QueueTicket WHERE Id = '{ticket.QueueTicketId}' AND QueueStatus = 'Called' AND TargetStationId = '{station}'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.ServiceStation WHERE Id = '{station}' AND AwaitingCallSinceUtc IS NULL AND AwaitingCallByUserId IS NULL"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM shared.OutboxMessage WHERE AggregateId = '{ticket.QueueTicketId}' AND EventType = 'QueueCalled'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM shared.AuditLog WHERE RecordId = '{ticket.QueueTicketId}' AND PerformedByUserId = '{doctor}'"));
        }
        finally { await CleanupQueueAsync(day); }
    }

    [Theory]
    [InlineData("NotArmed")]
    [InlineData("Expired")]
    [InlineData("Busy")]
    public async Task Queue_return_activation_is_not_auto_called_unless_the_station_still_awaits(string state)
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        var station = Guid.NewGuid();
        try
        {
            await SeedStationsAsync(day.AssignedRoomId, [station]);
            if (state == "Busy")
            {
                // Station đang có người (bấm tay song song lúc đánh dấu): không gọi thêm, bỏ đánh dấu.
                await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);
                Assert.Equal(QueueResult.Called, (await CallNextAsync(services, day, station)).Result);
            }
            var waiting = await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);
            if (state != "NotArmed")
            {
                var since = clock.NowUtc - (state == "Expired" ? QueuePolicy.Default.AutoCallWindow + TimeSpan.FromMinutes(1) : TimeSpan.Zero);
                await ExecAsync($"UPDATE scheduling.ServiceStation SET AwaitingCallSinceUtc = '{since:yyyy-MM-dd HH:mm:ss.fffffff}', AwaitingCallByUserId = '{Guid.NewGuid()}' WHERE Id = '{station}'");
            }

            var activated = new ReturnTicketActivated(Guid.NewGuid(), waiting.EncounterId, waiting.PatientId, Guid.NewGuid(), waiting.QueueTicketId,
                day.AssignedRoomId, waiting.DoctorId, waiting.TicketNumber, clock.NowUtc, null);
            await DeliverAutoCallAsync(services, h => h.HandleAsync(activated, Ct));

            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.QueueTicket WHERE Id = '{waiting.QueueTicketId}' AND QueueStatus = 'Waiting'"));
            if (state == "Busy")
                Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.ServiceStation WHERE Id = '{station}' AND AwaitingCallSinceUtc IS NULL"));
        }
        finally { await CleanupQueueAsync(day); }
    }

    [Fact]
    public async Task Queue_armed_station_calls_the_activated_return_ticket()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        var station = Guid.NewGuid();
        try
        {
            await SeedStationsAsync(day.AssignedRoomId, [station]);
            await using (var scope = services.CreateAsyncScope())
                await scope.ServiceProvider.GetRequiredService<QueueService>().CallNextAsync(new(day.AssignedRoomId, station, Guid.NewGuid()), Ct);
            var waiting = await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);

            var activated = new ReturnTicketActivated(Guid.NewGuid(), waiting.EncounterId, waiting.PatientId, Guid.NewGuid(), waiting.QueueTicketId,
                day.AssignedRoomId, waiting.DoctorId, waiting.TicketNumber, clock.NowUtc, null);
            await DeliverAutoCallAsync(services, h => h.HandleAsync(activated, Ct));

            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.QueueTicket WHERE Id = '{waiting.QueueTicketId}' AND QueueStatus = 'Called' AND TargetStationId = '{station}'"));
        }
        finally { await CleanupQueueAsync(day); }
    }

    private static async Task DeliverAutoCallAsync(ServiceProvider services, Func<AutoCallHandler, Task> deliver)
    {
        await using var scope = services.CreateAsyncScope();
        await deliver(ActivatorUtilities.CreateInstance<AutoCallHandler>(scope.ServiceProvider));
    }
}
