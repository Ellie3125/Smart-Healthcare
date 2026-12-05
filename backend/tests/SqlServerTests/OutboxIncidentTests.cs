using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Notifications.Application.Exceptions;
using Notifications.Domain.Entities;
using Notifications.Domain.Enums;
using Notifications.Infrastructure.Exceptions;
using Notifications.Infrastructure.Persistence;
using Shared.Abstractions;
using Shared.Infrastructure;
using Shared.Infrastructure.Outbox;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Entities;
using Shared.Infrastructure.Persistence.Enums;
using Xunit;

namespace SqlServerTests;

// Commit thật rồi dọn theo ID; dispatcher quét toàn bảng nên dùng collection Outbox không chạy song song.
[Collection(OutboxCollection.Name)]
public sealed class OutboxIncidentTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Api_restart_while_worker_is_processing_preserves_the_committed_operation_and_outbox()
    {
        await using var scenario = new Scenario();
        await using var api = scenario.Services();
        await scenario.CommitAsync(api);
        // Worker chưa chạy: transaction của producer đã commit cả nghiệp vụ lẫn Outbox.
        Assert.Equal(("Pending", 0, OperationStatus.Pending, 0, 0), await scenario.SnapshotAsync());

        var control = new HandlerControl { Pause = PauseAt.BeforeEffect };
        await using var worker = scenario.Services(control);
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
        var dispatch = DispatchAsync(worker, stop.Token);
        try
        {
            await control.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10), Ct);
            await api.DisposeAsync(); // API và worker có DI lifetime/connection riêng, cùng DB.
            await using var restartedApi = scenario.Services();
            Assert.Equal(("Processing", 0, OperationStatus.Pending, 0, 0), await scenario.SnapshotAsync(restartedApi));

            control.Continue.TrySetResult();
            Assert.Equal(1, await dispatch);
            Assert.Equal(("Published", 0, OperationStatus.Succeeded, 1, 1), await scenario.SnapshotAsync(restartedApi));
            Assert.Equal(1, control.Calls);
        }
        finally
        {
            await stop.CancelAsync();
            await ObserveStoppedAsync(dispatch);
        }
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Worker_crash_before_or_after_side_effect_commit_is_recovered_after_the_lease(bool afterCommit)
    {
        await using var scenario = new Scenario();
        await using (var api = scenario.Services())
            await scenario.CommitAsync(api);

        var control = new HandlerControl { Pause = afterCommit ? PauseAt.AfterCommit : PauseAt.BeforeCommit };
        await using (var crashedWorker = scenario.Services(control))
        {
            using var stop = CancellationTokenSource.CreateLinkedTokenSource(Ct);
            var dispatch = DispatchAsync(crashedWorker, stop.Token);
            try
            {
                await control.Entered.Task.WaitAsync(TimeSpan.FromSeconds(10), Ct);
                await stop.CancelAsync();
                await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await dispatch);
            }
            finally
            {
                await stop.CancelAsync();
                await ObserveStoppedAsync(dispatch);
            }
        }

        var effects = afterCommit ? 1 : 0;
        var operationStatus = afterCommit ? OperationStatus.Succeeded : OperationStatus.Pending;
        Assert.Equal(("Processing", 0, operationStatus, effects, effects), await scenario.SnapshotAsync());

        var recovery = new HandlerControl();
        await using var restartedWorker = scenario.Services(recovery);
        // Bản ghi vẫn còn lease: worker mới không được nhận sớm, kể cả khi side effect đã commit.
        Assert.Equal(0, await DispatchAsync(restartedWorker, Ct));
        Assert.Equal(0, recovery.Calls);
        scenario.Clock.UtcNow = scenario.Clock.UtcNow.AddSeconds(61);
        Assert.Equal(1, await DispatchAsync(restartedWorker, Ct));

        Assert.Equal(("Published", 1, OperationStatus.Succeeded, 1, 1), await scenario.SnapshotAsync());
        Assert.Equal(1, control.Calls);
        Assert.Equal(1, recovery.Calls);
        Assert.Equal(0, await DispatchAsync(restartedWorker, Ct));
    }

    [Fact]
    public async Task Dead_letter_manual_retry_is_idempotent_and_delivers_the_original_event_once()
    {
        await using var scenario = new Scenario();
        await using (var api = scenario.Services())
            await scenario.CommitAsync(api);
        var original = await scenario.MessageAsync();
        var control = new HandlerControl { Fail = true };
        await using var worker = scenario.Services(control);
        Assert.Equal(3, await DispatchAsync(worker, Ct));
        Assert.Equal(("DeadLetter", 3, OperationStatus.Pending, 0, 0), await scenario.SnapshotAsync());
        Assert.Equal(0, await DispatchAsync(worker, Ct));
        Assert.Equal(3, control.Calls);

        async Task<RetryExceptionResult> RetryAsync()
        {
            await using var scope = worker.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<IWorkflowExceptionMonitor>().RetryOutboxAsync(
                scenario.EventId, scenario.UserId, "Đã khắc phục lỗi thử nghiệm", scenario.EventId.ToString("N"), Ct);
        }

        // Hai yêu cầu admin cùng khóa chỉ reset một lần và chỉ ghi một AuditLog.
        Assert.All(await Task.WhenAll(RetryAsync(), RetryAsync()), result => Assert.Equal(RetryExceptionResult.Retried, result));
        Assert.Equal(("Pending", 0, OperationStatus.Pending, 0, 0), await scenario.SnapshotAsync());
        var pending = await scenario.MessageAsync();
        Assert.Null(pending.ProcessedAtUtc);
        Assert.Equal((original.Id, original.OperationId, original.AggregateId, original.EventType, original.PayloadJson),
            (pending.Id, pending.OperationId, pending.AggregateId, pending.EventType, pending.PayloadJson));

        control.Fail = false;
        Assert.Equal(1, await DispatchAsync(worker, Ct));
        Assert.Equal(("Published", 0, OperationStatus.Succeeded, 1, 1), await scenario.SnapshotAsync());
        // Replay cả sau Published không đưa message trở lại Pending.
        Assert.Equal(RetryExceptionResult.Retried, await RetryAsync());
        Assert.Equal(0, await DispatchAsync(worker, Ct));
        Assert.Equal(("Published", 0, OperationStatus.Succeeded, 1, 1), await scenario.SnapshotAsync());
        Assert.Equal(4, control.Calls);
        await using var read = worker.CreateAsyncScope();
        Assert.Equal(1, await read.ServiceProvider.GetRequiredService<SharedDbContext>().Set<AuditLog>()
            .CountAsync(x => x.RecordId == scenario.EventId, Ct));
    }

    private static async Task<int> DispatchAsync(ServiceProvider services, CancellationToken ct)
    {
        await using var scope = services.CreateAsyncScope();
        return await scope.ServiceProvider.GetRequiredService<OutboxDispatcher>().DispatchPendingAsync(ct);
    }

    private static async Task ObserveStoppedAsync(Task dispatch)
    {
        try { await dispatch; }
        catch (OperationCanceledException) { }
    }

    private enum PauseAt { None, BeforeEffect, BeforeCommit, AfterCommit }

    private sealed class HandlerControl
    {
        public PauseAt Pause { get; init; }
        public bool Fail { get; set; }
        public int Calls;
        public TaskCompletionSource Entered { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public TaskCompletionSource Continue { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public async Task PauseAsync(PauseAt point, CancellationToken ct)
        {
            if (Pause != point) return;
            Entered.TrySetResult();
            await Continue.Task.WaitAsync(ct);
        }
    }

    // Chỉ giả lập handler nghiệp vụ và điểm crash; UoW, ProcessedEvent, Outbox và SQL đều dùng implementation thật.
    private sealed class IncidentHandler(HandlerControl control, WorkflowDbContext workflow, IUnitOfWork uow,
        IProcessedEventStore processed, AuditLogWriter audit, IDbClock clock) : IIntegrationEventHandler<ResultPublished>
    {
        public const string HandlerName = "Tests.OutboxIncident.v1";

        public async Task HandleAsync(ResultPublished e, CancellationToken ct)
        {
            Interlocked.Increment(ref control.Calls);
            if (control.Fail) throw new InvalidOperationException("Lỗi handler thử nghiệm trước side effect.");
            await control.PauseAsync(PauseAt.BeforeEffect, ct);
            await uow.ExecuteAsync(async t =>
            {
                if (!await processed.TryMarkAsync(e.EventId, HandlerName, t)) return;
                var operation = await workflow.Set<Operation>().SingleAsync(x => x.Id == e.OperationId, t);
                operation.Status = OperationStatus.Succeeded;
                operation.CompletedAtUtc = await clock.GetUtcNowAsync(t);
                await workflow.SaveChangesAsync(t);
                await audit.WriteAsync(new AuditLog
                {
                    Id = Guid.CreateVersion7(), OperationId = operation.Id, RecordId = operation.Id,
                    TableName = "workflow.Operation", ActionType = ActionType.UPDATE, ChangedColumns = "Status",
                    OldValuesJson = "\"Pending\"", NewValuesJson = "\"Succeeded\"", TimestampUtc = operation.CompletedAtUtc.Value,
                }, t);
                await control.PauseAsync(PauseAt.BeforeCommit, t);
            }, ct);
            await control.PauseAsync(PauseAt.AfterCommit, ct);
        }
    }

    private sealed class Clock : IDbClock
    {
        public DateTime UtcNow { get; set; } = DateTime.UtcNow;
        public Task<DateTime> GetUtcNowAsync(CancellationToken ct) => Task.FromResult(UtcNow);
    }

    private sealed class Scenario : IAsyncDisposable
    {
        public Guid EventId { get; } = Guid.CreateVersion7();
        public Guid OperationId { get; } = Guid.CreateVersion7();
        public Guid UserId { get; } = Guid.NewGuid();
        public Clock Clock { get; } = new();

        public ServiceProvider Services(HandlerControl? control = null)
        {
            var cs = TestDatabase.RequiredConnectionString();
            return new ServiceCollection().AddSharedInfrastructure(cs)
                .AddDbContext<WorkflowDbContext>(o => o.UseSqlServer(cs))
                .AddUnitOfWorkParticipant<WorkflowDbContext>()
                .AddScoped<IWorkflowExceptionMonitor, WorkflowExceptionMonitor>()
                .AddOutboxDispatcher(new OutboxOptions { MaxAttempts = 3, RetryDelaySeconds = 0, LeaseSeconds = 60 })
                .AddOutboxEvent<ResultPublished>()
                .AddSingleton<IDbClock>(Clock).AddSingleton(control ?? new HandlerControl())
                .AddScoped<IIntegrationEventHandler<ResultPublished>, IncidentHandler>()
                .BuildServiceProvider(validateScopes: true);
        }

        public async Task CommitAsync(ServiceProvider api)
        {
            await using var scope = api.CreateAsyncScope();
            var workflow = scope.ServiceProvider.GetRequiredService<WorkflowDbContext>();
            await scope.ServiceProvider.GetRequiredService<IUnitOfWork>().ExecuteAsync(async t =>
            {
                workflow.Add(new Operation
                {
                    Id = OperationId, InitiatedByUserId = UserId, OperationType = OperationType.HoldSlot,
                    TargetEntityType = TargetEntityType.BookingAttempt, TargetEntityId = Guid.NewGuid(),
                    Status = OperationStatus.Pending, CreatedAtUtc = Clock.UtcNow,
                });
                await workflow.SaveChangesAsync(t);
                await scope.ServiceProvider.GetRequiredService<IIntegrationEventPublisher>().PublishAsync(
                    new ResultPublished(EventId, Clock.UtcNow, OperationId), OperationId, t);
            }, Ct);
        }

        public async Task<OutboxMessage> MessageAsync()
        {
            await using var services = Services();
            await using var scope = services.CreateAsyncScope();
            return await scope.ServiceProvider.GetRequiredService<SharedDbContext>().Set<OutboxMessage>()
                .AsNoTracking().SingleAsync(x => x.Id == EventId, Ct);
        }

        public async Task<(string Status, int Attempts, OperationStatus Operation, int Effects, int Markers)> SnapshotAsync(ServiceProvider? api = null)
        {
            await using var services = api is null ? Services() : null;
            await using var scope = (api ?? services!).CreateAsyncScope();
            var shared = scope.ServiceProvider.GetRequiredService<SharedDbContext>();
            var message = await shared.Set<OutboxMessage>().AsNoTracking().SingleAsync(x => x.Id == EventId, Ct);
            var operation = await scope.ServiceProvider.GetRequiredService<WorkflowDbContext>().Set<Operation>()
                .AsNoTracking().SingleAsync(x => x.Id == OperationId, Ct);
            return (message.Status.ToString(), message.RetryCount, operation.Status,
                await shared.Set<AuditLog>().CountAsync(x => x.RecordId == OperationId, Ct),
                await shared.Set<ProcessedEvent>().CountAsync(x => x.EventId == EventId && x.HandlerName == IncidentHandler.HandlerName, Ct));
        }

        public async ValueTask DisposeAsync()
        {
            await using var services = Services();
            await using var scope = services.CreateAsyncScope();
            var shared = scope.ServiceProvider.GetRequiredService<SharedDbContext>();
            // Cleanup vẫn chạy khi test bị hủy; chỉ đụng ID do scenario này tạo.
            await shared.Set<AuditLog>().Where(x => x.OperationId == OperationId || x.RecordId == EventId).ExecuteDeleteAsync(CancellationToken.None);
            var caller = "AppUser:" + UserId.ToString("D");
            await shared.Set<ApiIdempotencyRecord>().Where(x => x.CallerScope == caller).ExecuteDeleteAsync(CancellationToken.None);
            await shared.Set<ProcessedEvent>().Where(x => x.EventId == EventId).ExecuteDeleteAsync(CancellationToken.None);
            await shared.Set<OutboxMessage>().Where(x => x.Id == EventId).ExecuteDeleteAsync(CancellationToken.None);
            await scope.ServiceProvider.GetRequiredService<WorkflowDbContext>().Set<Operation>()
                .Where(x => x.Id == OperationId).ExecuteDeleteAsync(CancellationToken.None);
        }
    }
}
