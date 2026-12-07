using System.Reflection;
using Clinical.Contracts;
using Clinical.Domain.Entities;
using Clinical.Domain.Enums;
using Clinical.Infrastructure;
using Clinical.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Scheduling.Domain.Entities;
using Scheduling.Domain.Enums;
using Scheduling.Infrastructure;
using Scheduling.Infrastructure.Persistence;
using Scheduling.Infrastructure.Queues;
using Shared.Abstractions;
using Shared.Infrastructure;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Entities;
using Xunit;

namespace SqlServerTests;

[Collection(nameof(SharedInfrastructureSerialCollection))]
public sealed class StaleVisitDayEndTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Theory]
    [InlineData(QueueStatus.Waiting, TicketType.InitialConsultation)]
    [InlineData(QueueStatus.Called, TicketType.InitialConsultation)]
    [InlineData(QueueStatus.Deferred, TicketType.ReturnConsultation)]
    [InlineData(QueueStatus.Waiting, TicketType.CLS)]
    public async Task Old_pending_tickets_are_cancelled_and_encounter_abandoned_once(QueueStatus status, TicketType type)
    {
        await using var f = await Fixture.Create(status, type);
        Assert.Equal(1, await f.Run());
        Assert.Equal((QueueStatus.Cancelled, EncounterStatus.Abandoned), await f.State());
        await using var scope = f.Services.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<SchedulingDbContext>();
        Assert.False(await db.Set<ActivePatientEngagement>().AnyAsync(x => x.PatientId == f.Patient, Ct));
        Assert.False(await db.Set<ActiveStationAllocation>().AnyAsync(x => x.StationId == f.Station, Ct));
        var ticket = await db.Set<QueueTicket>().AsNoTracking().SingleAsync(x => x.Id == f.Ticket, Ct);
        Assert.Equal(f.Clock.Now, ticket.CompletedAtUtc);
        var encounter = await scope.ServiceProvider.GetRequiredService<ClinicalDbContext>().Set<Encounter>().AsNoTracking().SingleAsync(x => x.Id == f.Encounter, Ct);
        Assert.Equal(f.Clock.Now, encounter.CompletedAtUtc);
        Assert.Equal(2, await f.Audits());
        Assert.Equal(0, await f.Run());
        Assert.Equal(2, await f.Audits());
        Assert.False(await scope.ServiceProvider.GetRequiredService<SharedDbContext>().Set<OutboxMessage>()
            .AnyAsync(x => x.AggregateId == f.Ticket || x.AggregateId == f.Encounter, Ct));
    }

    [Theory]
    [InlineData(-1, true)]
    [InlineData(0, false)]
    [InlineData(1, false)]
    public async Task Vietnam_midnight_is_the_boundary_even_when_UTC_date_is_unchanged(int offsetSeconds, bool old)
    {
        await using var f = await Fixture.Create(issuedAt: Fixture.Cutoff.AddSeconds(offsetSeconds));
        Assert.Equal(old ? 1 : 0, await f.Run());
        Assert.Equal(old ? (QueueStatus.Cancelled, EncounterStatus.Abandoned) : (QueueStatus.Waiting, EncounterStatus.WaitingCLS), await f.State());
    }

    [Fact]
    public async Task In_progress_is_preserved_with_warning_and_keeps_encounter_open()
    {
        await using var f = await Fixture.Create(QueueStatus.InProgress);
        Assert.Equal(0, await f.Run());
        Assert.Equal((QueueStatus.InProgress, EncounterStatus.WaitingCLS), await f.State());
        Assert.Contains(LogLevel.Warning, f.Log.Levels);
        Assert.Equal(0, await f.Audits());
        await using var scope = f.Services.CreateAsyncScope();
        Assert.True(await scope.ServiceProvider.GetRequiredService<SchedulingDbContext>().Set<ActivePatientEngagement>().AnyAsync(x => x.CurrentTicketId == f.Ticket, Ct));
    }

    [Fact]
    public async Task Cancelling_old_ticket_keeps_other_active_ticket_and_its_resources()
    {
        await using var f = await Fixture.Create();
        var other = Guid.NewGuid();
        await using (var scope = f.Services.CreateAsyncScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<SchedulingDbContext>();
            db.Add(new QueueTicket { Id = other, EncounterId = f.Encounter, TargetRoomId = f.Room, TargetStationId = f.Station,
                TicketNumber = "TEST-" + other, TicketType = TicketType.CLS, ServiceOrderItemId = Guid.NewGuid(), SequenceNumber = 2,
                QueueStatus = QueueStatus.InProgress, IssuedAtUtc = Fixture.Cutoff });
            db.Add(new ActivePatientEngagement { PatientId = f.Patient, EncounterId = f.Encounter, CurrentStationId = f.Station, CurrentTicketId = other, AcquiredAtUtc = f.Clock.Now });
            db.Add(new ActiveStationAllocation { StationId = f.Station, CurrentPatientId = f.Patient, CurrentTicketId = other, AllocatedAtUtc = f.Clock.Now });
            await db.SaveChangesAsync(Ct);
        }
        Assert.Equal(1, await f.Run());
        Assert.Equal((QueueStatus.Cancelled, EncounterStatus.WaitingCLS), await f.State());
        await using var check = f.Services.CreateAsyncScope(); var data = check.ServiceProvider.GetRequiredService<SchedulingDbContext>();
        Assert.True(await data.Set<ActivePatientEngagement>().AnyAsync(x => x.CurrentTicketId == other, Ct));
        Assert.True(await data.Set<ActiveStationAllocation>().AnyAsync(x => x.CurrentTicketId == other, Ct));
    }

    [Theory]
    [InlineData(false, EncounterStatus.WaitingCLS, EncounterStatus.Abandoned)]
    [InlineData(true, EncounterStatus.WaitingCLS, EncounterStatus.WaitingCLS)]
    [InlineData(false, EncounterStatus.Completed, EncounterStatus.Completed)]
    [InlineData(false, EncounterStatus.Abandoned, EncounterStatus.Abandoned)]
    public async Task Encounters_without_tickets_are_closed_only_if_old_and_unfinished(bool today, EncounterStatus before, EncounterStatus after)
    {
        await using var f = await Fixture.Create(noTicket: true, encounterAt: today ? Fixture.Cutoff : null, encounterStatus: before);
        Assert.Equal(0, await f.Run());
        await using var scope = f.Services.CreateAsyncScope();
        var state = await scope.ServiceProvider.GetRequiredService<ClinicalDbContext>().Set<Encounter>().AsNoTracking().SingleAsync(x => x.Id == f.Encounter, Ct);
        Assert.Equal(after, state.Status);
        Assert.Equal(before == after ? 0 : 1, await f.Audits());
    }

    [Fact]
    public async Task A_failure_after_clinical_write_rolls_back_that_visit_and_does_not_stop_next_visit()
    {
        await using var failed = await Fixture.Create(QueueStatus.Called, id: new Guid("00000001-0000-0000-0000-000000000001"), failAfterAbandon: true);
        await using var good = await Fixture.Create(id: new Guid("00000002-0000-0000-0000-000000000002"));
        Assert.Equal(1, await failed.Run());
        Assert.Equal((QueueStatus.Called, EncounterStatus.WaitingCLS), await failed.State());
        Assert.Equal(0, await failed.Audits());
        Assert.Equal((QueueStatus.Cancelled, EncounterStatus.Abandoned), await good.State());
        Assert.Contains(LogLevel.Error, failed.Log.Levels);
        await using var scope = failed.Services.CreateAsyncScope();
        Assert.True(await scope.ServiceProvider.GetRequiredService<SchedulingDbContext>().Set<ActiveStationAllocation>().AnyAsync(x => x.CurrentTicketId == failed.Ticket, Ct));
    }

    [Fact]
    public async Task Parallel_replays_change_ticket_and_audit_once()
    {
        await using var f = await Fixture.Create(QueueStatus.Called);
        var counts = await Task.WhenAll(f.Run(), f.Run());
        Assert.Equal(1, counts.Sum());
        Assert.Equal((QueueStatus.Cancelled, EncounterStatus.Abandoned), await f.State());
        Assert.Equal(2, await f.Audits());
    }

    [Fact]
    public async Task Today_encounter_is_not_abandoned_even_if_a_ticket_has_an_old_issue_date()
    {
        await using var f = await Fixture.Create(encounterAt: Fixture.Cutoff);
        Assert.Equal(1, await f.Run());
        Assert.Equal((QueueStatus.Cancelled, EncounterStatus.WaitingCLS), await f.State());
        Assert.Equal(1, await f.Audits());
    }

    [Fact]
    public async Task Clinical_abandon_rejects_calls_without_shared_unit_of_work()
    {
        await using var f = await Fixture.Create(noTicket: true);
        await using var scope = f.Services.CreateAsyncScope();
        await Assert.ThrowsAsync<InvalidOperationException>(() => scope.ServiceProvider.GetRequiredService<IClinicalModule>().AbandonEncounterAsync(f.Encounter, Ct));
        Assert.Equal(0, await f.Audits());
    }

    private sealed class Fixture : IAsyncDisposable
    {
        public static readonly DateTime Cutoff = new(2099, 1, 15, 17, 0, 0, DateTimeKind.Utc);
        public Guid Encounter { get; private init; } = Guid.NewGuid();
        public Guid Patient { get; } = Guid.NewGuid();
        public Guid Room { get; } = Guid.NewGuid();
        public Guid Station { get; } = Guid.NewGuid();
        public Guid Ticket { get; } = Guid.NewGuid();
        public Clock Clock { get; } = new();
        public RecordingLogger Log { get; } = new();
        public ServiceProvider Services { get; private set; } = null!;

        public static async Task<Fixture> Create(QueueStatus status = QueueStatus.Waiting, TicketType type = TicketType.InitialConsultation,
            DateTime? issuedAt = null, DateTime? encounterAt = null, EncounterStatus encounterStatus = EncounterStatus.WaitingCLS,
            bool noTicket = false, Guid? id = null, bool failAfterAbandon = false)
        {
            var f = new Fixture { Encounter = id ?? Guid.NewGuid() };
            var cs = TestDatabase.RequiredConnectionString();
            var services = new ServiceCollection().AddSharedInfrastructure(cs).AddSchedulingInfrastructure(cs).AddClinicalInfrastructure(cs)
                .AddUnitOfWorkParticipant<SchedulingDbContext>().AddUnitOfWorkParticipant<ClinicalDbContext>()
                .AddSingleton<IDbClock>(f.Clock).AddSingleton<ILogger<StaleVisitDayEndJob>>(f.Log);
            if (failAfterAbandon)
            {
                var original = services.Last(x => x.ServiceType == typeof(IClinicalModule)).ImplementationFactory!;
                services.AddScoped(sp => FailingClinical.Create((IClinicalModule)original(sp), f.Encounter));
            }
            f.Services = services.BuildServiceProvider(validateScopes: true);
            await using var scope = f.Services.CreateAsyncScope();
            var clinical = scope.ServiceProvider.GetRequiredService<ClinicalDbContext>();
            clinical.Add(new Encounter { Id = f.Encounter, AppointmentId = Guid.NewGuid(), PatientId = f.Patient,
                OriginalDoctorId = Guid.NewGuid(), OriginalRoomId = f.Room, SpecialtySnapshot = "Test", DoctorRankSnapshot = "BS",
                CheckedInAtUtc = encounterAt ?? Cutoff.AddDays(-2), Status = encounterStatus });
            await clinical.SaveChangesAsync(Ct);
            var db = scope.ServiceProvider.GetRequiredService<SchedulingDbContext>();
            db.Add(new ServiceStation { Id = f.Station, RoomId = f.Room, StationCode = "TEST-" + f.Station, StationName = "Test", IsActive = true });
            if (!noTicket)
            {
                db.Add(new QueueTicket { Id = f.Ticket, EncounterId = f.Encounter, TargetRoomId = f.Room,
                    TargetStationId = status is QueueStatus.Called or QueueStatus.InProgress ? f.Station : null,
                    TicketNumber = "TEST-" + f.Ticket, TicketType = type, SequenceNumber = 1, QueueStatus = status,
                    ServiceOrderId = type == TicketType.ReturnConsultation ? Guid.NewGuid() : null,
                    ServiceOrderItemId = type == TicketType.CLS ? Guid.NewGuid() : null, IssuedAtUtc = issuedAt ?? Cutoff.AddSeconds(-1) });
                if (status is QueueStatus.Called or QueueStatus.InProgress)
                {
                    db.Add(new ActivePatientEngagement { PatientId = f.Patient, EncounterId = f.Encounter, CurrentStationId = f.Station, CurrentTicketId = f.Ticket, AcquiredAtUtc = Cutoff.AddSeconds(-1) });
                    db.Add(new ActiveStationAllocation { StationId = f.Station, CurrentPatientId = f.Patient, CurrentTicketId = f.Ticket, AllocatedAtUtc = Cutoff.AddSeconds(-1) });
                }
            }
            await db.SaveChangesAsync(Ct);
            return f;
        }

        public Task<int> Run() => ActivatorUtilities.CreateInstance<StaleVisitDayEndJob>(Services).RunAsync(Ct);
        public async Task<(QueueStatus, EncounterStatus)> State()
        {
            await using var scope = Services.CreateAsyncScope();
            return (await scope.ServiceProvider.GetRequiredService<SchedulingDbContext>().Set<QueueTicket>().Where(x => x.Id == Ticket).Select(x => x.QueueStatus).SingleAsync(Ct),
                await scope.ServiceProvider.GetRequiredService<ClinicalDbContext>().Set<Encounter>().Where(x => x.Id == Encounter).Select(x => x.Status).SingleAsync(Ct));
        }
        public async Task<int> Audits()
        {
            await using var scope = Services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<SharedDbContext>().Set<AuditLog>().CountAsync(x => x.RecordId == Ticket || x.RecordId == Encounter, Ct);
        }
        public async ValueTask DisposeAsync()
        {
            await using (var scope = Services.CreateAsyncScope())
            {
                var db = scope.ServiceProvider.GetRequiredService<SchedulingDbContext>();
                await db.Set<ActivePatientEngagement>().Where(x => x.PatientId == Patient).ExecuteDeleteAsync(Ct);
                await db.Set<ActiveStationAllocation>().Where(x => x.CurrentPatientId == Patient).ExecuteDeleteAsync(Ct);
                await db.Set<QueueTicket>().Where(x => x.EncounterId == Encounter).ExecuteDeleteAsync(Ct);
                await db.Set<ServiceStation>().Where(x => x.Id == Station).ExecuteDeleteAsync(Ct);
                await scope.ServiceProvider.GetRequiredService<ClinicalDbContext>().Set<Encounter>().Where(x => x.Id == Encounter).ExecuteDeleteAsync(Ct);
                await scope.ServiceProvider.GetRequiredService<SharedDbContext>().Set<AuditLog>().Where(x => x.RecordId == Ticket || x.RecordId == Encounter).ExecuteDeleteAsync(Ct);
            }
            await Services.DisposeAsync();
        }
    }

    private sealed class Clock : IDbClock
    {
        public DateTime Now { get; set; } = Fixture.Cutoff.AddMinutes(10);
        public Task<DateTime> GetUtcNowAsync(CancellationToken ct) => Task.FromResult(Now);
    }

    private sealed class RecordingLogger : ILogger<StaleVisitDayEndJob>
    {
        public System.Collections.Concurrent.ConcurrentBag<LogLevel> Levels { get; } = [];
        public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
        public bool IsEnabled(LogLevel level) => true;
        public void Log<TState>(LogLevel level, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter) => Levels.Add(level);
    }

    public class FailingClinical : DispatchProxy
    {
        private IClinicalModule _inner = null!;
        private Guid _failed;
        public static IClinicalModule Create(IClinicalModule inner, Guid failed)
        {
            var proxy = DispatchProxy.Create<IClinicalModule, FailingClinical>();
            var handler = (FailingClinical)(object)proxy; handler._inner = inner; handler._failed = failed;
            return proxy;
        }
        protected override object? Invoke(MethodInfo? method, object?[]? args) =>
            method!.Name == "AbandonEncounterAsync" && (Guid)args![0]! == _failed
                ? FailAfterWrite(method, args) : method.Invoke(_inner, args);
        private async Task<bool> FailAfterWrite(MethodInfo method, object?[] args)
        {
            await (Task<bool>)method.Invoke(_inner, args)!;
            throw new InvalidOperationException("Simulated failure after Clinical write.");
        }
    }
}
