using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Internal;
using Scheduling.Application.MedicalServiceAdmin;
using Scheduling.Infrastructure.MedicalServiceAdmin;
using Xunit;

namespace Scheduling.Tests.MedicalServiceAdmin;

public sealed class CachedMedicalServiceCatalogTests
{
    private sealed class FakeClock(DateTimeOffset now) : ISystemClock
    {
        public DateTimeOffset UtcNow { get; set; } = now;
    }

    private sealed class StubMedicalServiceCatalog : IMedicalServiceCatalog
    {
        public int GetServicesCalls { get; private set; }
        public int GetStationsCalls { get; private set; }

        public Task<CatalogPage<MedicalServiceView>> GetServicesAsync(bool activeOnly, int page, int pageSize, CancellationToken ct)
        {
            GetServicesCalls++;
            var item = new MedicalServiceView(Guid.NewGuid(), "SVC1", "Service 1", "Consultation", Guid.NewGuid(), true, true, []);
            return Task.FromResult(new CatalogPage<MedicalServiceView>([item], page, pageSize));
        }

        public Task<MedicalServiceView> CreateServiceAsync(CreateMedicalService request, Guid userId, CancellationToken ct) =>
            Task.FromResult(new MedicalServiceView(Guid.NewGuid(), request.ServiceCode, request.ServiceName, request.ServiceCategory,
                request.DefaultRoomId, request.IsMandatoryDefault, request.IsActive, []));

        public Task<MedicalServiceView> UpdateServiceAsync(Guid id, UpdateMedicalService request, Guid userId, CancellationToken ct) =>
            Task.FromResult(new MedicalServiceView(id, "SVC1", request.ServiceName, request.ServiceCategory,
                request.DefaultRoomId, request.IsMandatoryDefault, request.IsActive, []));

        public Task SetRoomAsync(Guid serviceId, Guid roomId, bool active, Guid userId, CancellationToken ct) =>
            Task.CompletedTask;

        public Task<CatalogPage<ServiceStationView>> GetStationsAsync(Guid? roomId, int page, int pageSize, CancellationToken ct)
        {
            GetStationsCalls++;
            var item = new ServiceStationView(Guid.NewGuid(), roomId ?? Guid.NewGuid(), "ST1", "Station 1", true);
            return Task.FromResult(new CatalogPage<ServiceStationView>([item], page, pageSize));
        }

        public Task<ServiceStationView> CreateStationAsync(CreateServiceStation request, Guid userId, CancellationToken ct) =>
            Task.FromResult(new ServiceStationView(Guid.NewGuid(), request.RoomId, request.StationCode, request.StationName, request.IsActive));

        public Task<ServiceStationView> UpdateStationAsync(Guid id, UpdateServiceStation request, Guid userId, CancellationToken ct) =>
            Task.FromResult(new ServiceStationView(id, Guid.NewGuid(), "ST1", request.StationName, request.IsActive));
    }

    [Fact]
    public async Task GetServicesAsync_SameParams_CallsInnerOnce()
    {
        var stub = new StubMedicalServiceCatalog();
        using var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 100 });
        var sut = new CachedMedicalServiceCatalog(stub, cache);

        var first = await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);
        var second = await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);

        Assert.Equal(1, stub.GetServicesCalls);
        Assert.Same(first, second);
    }

    [Fact]
    public async Task GetServicesAsync_DifferentParams_CallsInnerAgain()
    {
        var stub = new StubMedicalServiceCatalog();
        using var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 100 });
        var sut = new CachedMedicalServiceCatalog(stub, cache);

        await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);
        await sut.GetServicesAsync(true, 1, 20, CancellationToken.None);
        await sut.GetServicesAsync(false, 2, 20, CancellationToken.None);

        Assert.Equal(3, stub.GetServicesCalls);
    }

    [Fact]
    public async Task GetServicesAsync_AfterAdminWrite_InvalidatesAndCallsInnerAgain()
    {
        var stub = new StubMedicalServiceCatalog();
        using var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 100 });
        var sut = new CachedMedicalServiceCatalog(stub, cache);

        await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);
        await sut.CreateServiceAsync(new CreateMedicalService("S2", "Svc 2", "Consultation", Guid.NewGuid(), false, true), Guid.NewGuid(), CancellationToken.None);
        await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);

        Assert.Equal(2, stub.GetServicesCalls);
    }

    [Fact]
    public async Task GetServicesAsync_AfterTtlExpires_CallsInnerAgain()
    {
        var clock = new FakeClock(new DateTimeOffset(2026, 12, 5, 12, 0, 0, TimeSpan.Zero));
        var stub = new StubMedicalServiceCatalog();
        using var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 100, Clock = clock });
        var sut = new CachedMedicalServiceCatalog(stub, cache);

        await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);
        clock.UtcNow = clock.UtcNow.Add(CachedMedicalServiceCatalog.Ttl).AddSeconds(1);
        await sut.GetServicesAsync(false, 1, 20, CancellationToken.None);

        Assert.Equal(2, stub.GetServicesCalls);
    }

    [Fact]
    public async Task GetStationsAsync_CachesAndInvalidatesOnAdminWrite()
    {
        var stub = new StubMedicalServiceCatalog();
        using var cache = new MemoryCache(new MemoryCacheOptions { SizeLimit = 100 });
        var sut = new CachedMedicalServiceCatalog(stub, cache);
        var roomId = Guid.NewGuid();

        await sut.GetStationsAsync(roomId, 1, 20, CancellationToken.None);
        await sut.GetStationsAsync(roomId, 1, 20, CancellationToken.None);
        Assert.Equal(1, stub.GetStationsCalls);

        await sut.CreateStationAsync(new CreateServiceStation(roomId, "ST2", "Station 2", true), Guid.NewGuid(), CancellationToken.None);
        await sut.GetStationsAsync(roomId, 1, 20, CancellationToken.None);
        Assert.Equal(2, stub.GetStationsCalls);
    }
}
