using Clinical.Contracts;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using Scheduling.Contracts;
using Scheduling.Domain.Entities;
using Scheduling.Domain.Enums;
using Scheduling.Infrastructure.Persistence;
using Scheduling.Infrastructure.Queues;
using Xunit;

namespace SqlServerTests;

public sealed partial class SchedulingHoldTests
{
    [Fact]
    public async Task CheckIn_succeeds_after_day_end_closes_the_patients_unfinished_old_visit()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var services = AttendanceServices(clock);
        var day = await SeedBoundaryDayAsync(services, clock);
        Guid oldEncounter = Guid.Empty;
        var oldTicket = Guid.NewGuid();
        try
        {
            var appointment = await BookedAsync(services, day);
            await using (var scope = services.CreateAsyncScope())
            {
                oldEncounter = await Uow(scope).ExecuteAsync(async ct => (await scope.ServiceProvider.GetRequiredService<IClinicalModule>()
                    .StartEncounterAsync(new(Guid.NewGuid(), appointment.PatientId, day.DoctorId, day.AssignedRoomId, "TEST", "BS"), ct)).Id, Ct);
                await ExecAsync($"UPDATE clinical.Encounter SET CheckedInAtUtc='{AtIct(8, 0, dayOffset: -2):yyyy-MM-ddTHH:mm:ss}' WHERE Id='{oldEncounter}'");
                var db = scope.ServiceProvider.GetRequiredService<SchedulingDbContext>();
                db.Add(new QueueTicket { Id = oldTicket, EncounterId = oldEncounter, TargetRoomId = day.AssignedRoomId,
                    TicketNumber = "TEST-" + oldTicket, TicketType = TicketType.InitialConsultation, SequenceNumber = 1,
                    QueueStatus = QueueStatus.Waiting, IssuedAtUtc = AtIct(8, 0, dayOffset: -2) });
                await db.SaveChangesAsync(Ct);
            }
            var before = await Assert.ThrowsAsync<SchedulingException>(() => CheckInAsync(services, appointment.AppointmentId));
            Assert.Equal("Bệnh nhân đang có lượt khám chưa kết thúc.", before.Message);
            var job = new StaleVisitDayEndJob(services.GetRequiredService<IServiceScopeFactory>(), clock, NullLogger<StaleVisitDayEndJob>.Instance);
            Assert.Equal(1, await job.RunAsync(Ct));
            Assert.Equal(0, await job.RunAsync(Ct));
            var checkIn = await CheckInAsync(services, appointment.AppointmentId);
            Assert.False(checkIn.AlreadyCheckedIn);
            Assert.NotEqual(oldEncounter, checkIn.EncounterId);
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM clinical.Encounter WHERE Id='{oldEncounter}' AND Status='Abandoned'"));
        }
        finally
        {
            await ExecAsync($"""
                DELETE FROM shared.AuditLog WHERE RecordId IN ('{oldTicket}','{oldEncounter}');
                DELETE FROM scheduling.QueueTicket WHERE Id='{oldTicket}';
                DELETE FROM clinical.EncounterClinicalRecord WHERE EncounterId='{oldEncounter}';
                DELETE FROM clinical.Encounter WHERE Id='{oldEncounter}';
                """);
            await CleanupAttendanceAsync(day);
        }
    }
}
