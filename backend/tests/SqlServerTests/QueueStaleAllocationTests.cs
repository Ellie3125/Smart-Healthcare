using Microsoft.Extensions.DependencyInjection;
using Scheduling.Application.Queues;
using Xunit;

namespace SqlServerTests;

// FIX-034: vé đã gọi từ ngày trước mà không bấm Xong không được giữ station hay bệnh nhân sang ngày sau.
public sealed partial class SchedulingHoldTests
{
    [Fact]
    public async Task Queue_station_held_by_a_previous_day_ticket_calls_today_waiting_ticket()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        var station = Guid.NewGuid(); var doctor = Guid.NewGuid();
        try
        {
            await SeedStationsAsync(day.AssignedRoomId, [station]);
            var stale = await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);
            Assert.Equal(stale.QueueTicketId, (await CallAsync(services, day.AssignedRoomId, station, doctor)).Ticket!.QueueTicketId);
            await BackdateHoldsAsync(stale.QueueTicketId);

            var today = await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);
            var outcome = await CallAsync(services, day.AssignedRoomId, station, doctor);

            Assert.Equal(QueueResult.Called, outcome.Result);
            Assert.False(outcome.AlreadyCalled);
            Assert.Equal(today.QueueTicketId, outcome.Ticket!.QueueTicketId);
            Assert.Equal(0, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActivePatientEngagement WHERE CurrentTicketId = '{stale.QueueTicketId}'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActiveStationAllocation WHERE StationId = '{station}' AND CurrentTicketId = '{today.QueueTicketId}'"));
        }
        finally { await CleanupQueueAsync(day); }
    }

    [Fact]
    public async Task Queue_patient_still_engaged_from_a_previous_day_can_be_called_today()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        var station = Guid.NewGuid(); var doctor = Guid.NewGuid();
        try
        {
            await SeedStationsAsync(day.AssignedRoomId, [station]);
            var ticket = await CheckInAsync(services, (await BookedAsync(services, day)).AppointmentId);
            await CallAsync(services, day.AssignedRoomId, station, doctor);
            // Station đã được trả, nhưng bệnh nhân còn engagement của hôm qua; vé của bệnh nhân lại đang chờ hôm nay.
            await BackdateHoldsAsync(ticket.QueueTicketId);
            await ExecAsync($"DELETE FROM scheduling.ActiveStationAllocation WHERE CurrentTicketId = '{ticket.QueueTicketId}'");
            await ExecAsync($"UPDATE scheduling.QueueTicket SET QueueStatus = 'Waiting', TargetStationId = NULL, CalledAtUtc = NULL WHERE Id = '{ticket.QueueTicketId}'");

            var outcome = await CallAsync(services, day.AssignedRoomId, station, doctor);

            Assert.Equal(QueueResult.Called, outcome.Result);
            Assert.Equal(ticket.QueueTicketId, outcome.Ticket!.QueueTicketId);
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActivePatientEngagement WHERE CurrentTicketId = '{ticket.QueueTicketId}' AND AcquiredAtUtc >= '{AtIct(0, 0):yyyy-MM-ddTHH:mm:ss}'"));
        }
        finally { await CleanupQueueAsync(day); }
    }

    private static async Task<QueueOutcome> CallAsync(ServiceProvider services, Guid roomId, Guid station, Guid doctor)
    {
        await using var scope = services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<QueueService>().CallNextAsync(new(roomId, station, doctor), Ct);
    }

    // Giả lập vé được gọi từ hôm qua: lùi mốc giữ station và giữ bệnh nhân về trước đầu ngày (giờ Việt Nam).
    private static Task BackdateHoldsAsync(Guid ticketId) => ExecAsync(
        $"UPDATE scheduling.ActiveStationAllocation SET AllocatedAtUtc = DATEADD(day, -1, AllocatedAtUtc) WHERE CurrentTicketId = '{ticketId}'; " +
        $"UPDATE scheduling.ActivePatientEngagement SET AcquiredAtUtc = DATEADD(day, -1, AcquiredAtUtc) WHERE CurrentTicketId = '{ticketId}'");
}
