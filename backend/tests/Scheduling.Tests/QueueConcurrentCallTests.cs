using System.Reflection;
using Clinical.Contracts;
using IdentityPatients.Contracts;
using Scheduling.Application.Queues;
using Shared.Abstractions;
using Xunit;

namespace Scheduling.Tests;

public sealed class QueueConcurrentCallTests
{
    // Hai lần bấm gọi cùng lúc: lần này kiểm station còn trống, lần kia commit cấp vé trước khi lần này đọc hàng chờ.
    // Hàng chờ đã trống nhưng station có vé của lần bấm kia: phải trả lại đúng vé đó, không báo QueueEmpty.
    [Fact]
    public async Task Call_that_finds_the_queue_emptied_by_a_concurrent_call_returns_the_station_ticket()
    {
        var ports = DispatchProxy.Create<IQueueStore, Ports>();
        var identity = DispatchProxy.Create<IIdentityPatientsModule, Ports>();
        var service = new QueueService(ports, DispatchProxy.Create<IUnitOfWork, Ports>(), DispatchProxy.Create<IClinicalModule, Ports>(),
            identity, new Clock(), QueuePolicy.Default);

        var outcome = await service.CallNextAsync(new CallNext(Ports.Room, null, Guid.NewGuid()), TestContext.Current.CancellationToken);

        Assert.Equal(QueueResult.Called, outcome.Result);
        Assert.True(outcome.AlreadyCalled);
        Assert.Equal(Ports.Ticket, outcome.Ticket!.QueueTicketId);
    }

    // Bấm gọi gặp hàng trống: đánh dấu station chờ người rồi đọc lại hàng một lần; lệnh tự gọi không đánh dấu lại.
    [Theory]
    [InlineData(false, 1, 2)]
    [InlineData(true, 0, 1)]
    public async Task Empty_queue_arms_the_station_only_for_a_manual_call(bool autoCall, int arms, int listings)
    {
        var store = DispatchProxy.Create<IQueueStore, EmptyPorts>();
        var service = new QueueService(store, DispatchProxy.Create<IUnitOfWork, EmptyPorts>(), DispatchProxy.Create<IClinicalModule, EmptyPorts>(),
            DispatchProxy.Create<IIdentityPatientsModule, EmptyPorts>(), new Clock(), QueuePolicy.Default);

        var outcome = await service.CallNextAsync(new CallNext(Ports.Room, null, Guid.NewGuid(), autoCall), TestContext.Current.CancellationToken);

        Assert.Equal(QueueResult.QueueEmpty, outcome.Result);
        Assert.Equal(arms, ((EmptyPorts)(object)store).Arms);
        Assert.Equal(listings, ((EmptyPorts)(object)store).Listings);
    }

    public class EmptyPorts : DispatchProxy
    {
        public int Arms { get; private set; }
        public int Listings { get; private set; }

        protected override object? Invoke(MethodInfo? method, object?[]? args) => method!.Name switch
        {
            nameof(IIdentityPatientsModule.GetRoomAsync) => Task.FromResult<RoomDto?>(new(Ports.Room, "P1", "Test room", "Clinical", true)),
            nameof(IQueueStore.ResolveStationAsync) => Task.FromResult(new StationLookup(Guid.NewGuid())),
            nameof(IQueueStore.GetAllocatedTicketAsync) => Task.FromResult<CalledTicket?>(null),
            nameof(IQueueStore.ListWaitingAsync) => Count(() => Listings++, Task.FromResult<IReadOnlyList<WaitingTicket>>([])),
            nameof(IQueueStore.ArmAutoCallAsync) => Count(() => Arms++, Task.CompletedTask),
            _ => throw new NotSupportedException(method.Name)
        };

        private static T Count<T>(Action increment, T result)
        {
            increment();
            return result;
        }
    }

    private sealed class Clock : IDbClock
    {
        public Task<DateTime> GetUtcNowAsync(CancellationToken ct) => Task.FromResult(new DateTime(2099, 1, 15, 1, 0, 0, DateTimeKind.Utc));
    }

    public class Ports : DispatchProxy
    {
        public static readonly Guid Room = Guid.NewGuid();
        public static readonly Guid Ticket = Guid.NewGuid();
        private int _allocatedReads;

        protected override object? Invoke(MethodInfo? method, object?[]? args) => method!.Name switch
        {
            nameof(IIdentityPatientsModule.GetRoomAsync) => Task.FromResult<RoomDto?>(new(Room, "P1", "Test room", "Clinical", true)),
            nameof(IQueueStore.ResolveStationAsync) => Task.FromResult(new StationLookup(Guid.NewGuid())),
            // Lần đọc đầu: station trống. Sau đó lần bấm song song đã cấp vé.
            nameof(IQueueStore.GetAllocatedTicketAsync) => Task.FromResult(++_allocatedReads == 1 ? null
                : new CalledTicket(Ticket, "001", 1, "InitialConsultation", "Called", Room, null, Guid.NewGuid(), null)),
            nameof(IQueueStore.ListWaitingAsync) => Task.FromResult<IReadOnlyList<WaitingTicket>>([]),
            _ => throw new NotSupportedException(method.Name)
        };
    }
}
