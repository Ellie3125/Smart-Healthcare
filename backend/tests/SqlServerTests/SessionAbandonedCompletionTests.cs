using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Scheduling.Infrastructure.Queues;
using Scheduling.Infrastructure.Sessions;
using Xunit;

namespace SqlServerTests;

public sealed partial class SchedulingHoldTests
{
    [Theory]
    [InlineData("InProgress")]
    [InlineData("Engagement")]
    [InlineData("StationAllocation")]
    public async Task Abandoned_encounter_does_not_complete_appointment_with_active_ticket_or_resource(string blocker)
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        try
        {
            var station = Guid.NewGuid();
            await SeedStationsAsync(day.AssignedRoomId, [station]);
            var appointment = await BookedAsync(services, day);
            var ticket = await CheckInAsync(services, appointment.AppointmentId);
            clock.NowUtc = AtIct(14, 0);
            await ExecAsync($"""
                UPDATE scheduling.QueueTicket SET QueueStatus='{(blocker == "InProgress" ? "InProgress" : "Finished")}' WHERE Id='{ticket.QueueTicketId}';
                UPDATE clinical.Encounter SET Status='Abandoned' WHERE Id='{ticket.EncounterId}';
                """);
            if (blocker == "Engagement")
                await ExecAsync($"""
                    INSERT INTO scheduling.ActivePatientEngagement (PatientId,EncounterId,CurrentStationId,CurrentTicketId,AcquiredAtUtc)
                    VALUES ('{ticket.PatientId}','{ticket.EncounterId}','{station}','{ticket.QueueTicketId}',SYSUTCDATETIME());
                    """);
            if (blocker == "StationAllocation")
                await ExecAsync($"""
                    INSERT INTO scheduling.ActiveStationAllocation (StationId,CurrentPatientId,CurrentTicketId,AllocatedAtUtc)
                    VALUES ('{station}','{ticket.PatientId}','{ticket.QueueTicketId}',SYSUTCDATETIME());
                    """);
            await using var scope = services.CreateAsyncScope();
            Assert.False(await scope.ServiceProvider.GetRequiredService<SessionCompletionJob>().TryCompleteAsync(day.Id, Ct));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.Appointment WHERE Id='{appointment.AppointmentId}' AND Status='CheckedIn'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActiveBookingClaim WHERE AppointmentId='{appointment.AppointmentId}' AND IsActive=1"));
            Assert.Equal(0, await CountAsync($"SELECT COUNT(*) FROM scheduling.DoctorDayQuota WHERE Id='{day.Id}' AND SessionStatus='Completed'"));
            Assert.Equal(0, await CountAsync($"SELECT COUNT(*) FROM shared.AuditLog WHERE RecordId='{appointment.AppointmentId}' AND ChangedColumns='Status' AND NewValuesJson LIKE '%Completed%'"));
        }
        finally { await CleanupQueueAsync(day); }
    }

    [Fact]
    public async Task Abandoned_appointment_completes_but_session_waits_for_the_remaining_appointment()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        try
        {
            var appointment = await BookedAsync(services, day);
            var ticket = await CheckInAsync(services, appointment.AppointmentId);
            var other = await BookedAsync(services, day);
            clock.NowUtc = AtIct(14, 0);
            await ExecAsync($"""
                UPDATE scheduling.QueueTicket SET QueueStatus='Finished' WHERE Id='{ticket.QueueTicketId}';
                UPDATE clinical.Encounter SET Status='Abandoned' WHERE Id='{ticket.EncounterId}';
                """);
            await using var scope = services.CreateAsyncScope();
            var completion = scope.ServiceProvider.GetRequiredService<SessionCompletionJob>();
            Assert.False(await completion.TryCompleteAsync(day.Id, Ct));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.Appointment WHERE Id='{appointment.AppointmentId}' AND Status='Completed'"));
            Assert.Equal(0, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActiveBookingClaim WHERE AppointmentId='{appointment.AppointmentId}' AND IsActive=1"));
            await ExecAsync($"UPDATE scheduling.Appointment SET Status='Absent' WHERE Id='{other.AppointmentId}'");
            Assert.True(await completion.TryCompleteAsync(day.Id, Ct));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM shared.AuditLog WHERE RecordId='{appointment.AppointmentId}' AND ChangedColumns='Status' AND NewValuesJson LIKE '%Completed%'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.DoctorDayQuota WHERE Id='{day.Id}' AND SessionStatus='Completed' AND AdmittedCount=2"));
        }
        finally
        {
            await CleanupQueueAsync(day);
            await ExecAsync($"DELETE FROM shared.AuditLog WHERE RecordId='{day.Id}'");
        }
    }

    [Fact]
    public async Task Stale_visit_day_end_then_session_completion_closes_the_old_session()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = QueueServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        try
        {
            var appointment = await BookedAsync(services, day);
            var ticket = await CheckInAsync(services, appointment.AppointmentId);
            clock.NowUtc = AtIct(0, 10, dayOffset: 1);
            var dayEnd = new StaleVisitDayEndJob(services.GetRequiredService<IServiceScopeFactory>(), clock, NullLogger<StaleVisitDayEndJob>.Instance);
            Assert.Equal(1, await dayEnd.RunAsync(Ct));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM clinical.Encounter WHERE Id='{ticket.EncounterId}' AND Status='Abandoned'"));
            await using var scope = services.CreateAsyncScope();
            var completion = scope.ServiceProvider.GetRequiredService<SessionCompletionJob>();
            Assert.True(await completion.TryCompleteAsync(day.Id, Ct));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.Appointment WHERE Id='{appointment.AppointmentId}' AND Status='Completed'"));
            Assert.Equal(0, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActiveBookingClaim WHERE AppointmentId='{appointment.AppointmentId}' AND IsActive=1"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.DoctorDayQuota WHERE Id='{day.Id}' AND SessionStatus='Completed' AND IsOpen=0 AND AdmittedCount=1"));
            Assert.False(await completion.TryCompleteAsync(day.Id, Ct));
            Assert.Equal(0, await dayEnd.RunAsync(Ct));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM shared.AuditLog WHERE RecordId='{day.Id}' AND ChangedColumns='SessionStatus,IsOpen'"));
        }
        finally
        {
            await CleanupQueueAsync(day);
            await ExecAsync($"DELETE FROM shared.AuditLog WHERE RecordId='{day.Id}'");
        }
    }
}
