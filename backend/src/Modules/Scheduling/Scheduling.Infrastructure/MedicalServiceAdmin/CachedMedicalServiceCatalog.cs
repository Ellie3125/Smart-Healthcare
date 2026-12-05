using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Primitives;
using Scheduling.Application.MedicalServiceAdmin;

namespace Scheduling.Infrastructure.MedicalServiceAdmin;

// shortcut: cache theo replica, cũ tối đa TTL; đổi sang thông báo invalidate nếu cần nhất quán ngay
public sealed class MedicalServiceCatalogCacheInvalidator
{
    private readonly object _servicesLock = new();
    private CancellationTokenSource _servicesReset = new();

    private readonly object _stationsLock = new();
    private CancellationTokenSource _stationsReset = new();

    public CancellationToken ServicesToken
    {
        get { lock (_servicesLock) return _servicesReset.Token; }
    }

    public CancellationToken StationsToken
    {
        get { lock (_stationsLock) return _stationsReset.Token; }
    }

    public void InvalidateServices()
    {
        CancellationTokenSource old;
        lock (_servicesLock)
        {
            old = _servicesReset;
            _servicesReset = new CancellationTokenSource();
        }
        old.Cancel();
        old.Dispose();
    }

    public void InvalidateStations()
    {
        CancellationTokenSource old;
        lock (_stationsLock)
        {
            old = _stationsReset;
            _stationsReset = new CancellationTokenSource();
        }
        old.Cancel();
        old.Dispose();
    }
}

// shortcut: cache theo replica, cũ tối đa TTL; đổi sang thông báo invalidate nếu cần nhất quán ngay
public sealed class CachedMedicalServiceCatalog(
    IMedicalServiceCatalog inner,
    IMemoryCache cache,
    MedicalServiceCatalogCacheInvalidator? invalidator = null) : IMedicalServiceCatalog
{
    public static readonly TimeSpan Ttl = TimeSpan.FromMinutes(5);
    private readonly MedicalServiceCatalogCacheInvalidator _invalidator = invalidator ?? new();

    public Task<CatalogPage<MedicalServiceView>> GetServicesAsync(bool activeOnly, int page, int pageSize, CancellationToken ct)
    {
        var key = $"scheduling:medical-services:{activeOnly}:{page}:{pageSize}";
        return cache.GetOrCreateAsync(key, entry =>
        {
            entry.SetAbsoluteExpiration(Ttl);
            entry.SetSize(1);
            entry.AddExpirationToken(new CancellationChangeToken(_invalidator.ServicesToken));
            return inner.GetServicesAsync(activeOnly, page, pageSize, ct);
        })!;
    }

    public async Task<MedicalServiceView> CreateServiceAsync(CreateMedicalService request, Guid userId, CancellationToken ct)
    {
        var result = await inner.CreateServiceAsync(request, userId, ct);
        _invalidator.InvalidateServices();
        return result;
    }

    public async Task<MedicalServiceView> UpdateServiceAsync(Guid id, UpdateMedicalService request, Guid userId, CancellationToken ct)
    {
        var result = await inner.UpdateServiceAsync(id, request, userId, ct);
        _invalidator.InvalidateServices();
        return result;
    }

    public async Task SetRoomAsync(Guid serviceId, Guid roomId, bool active, Guid userId, CancellationToken ct)
    {
        await inner.SetRoomAsync(serviceId, roomId, active, userId, ct);
        _invalidator.InvalidateServices();
    }

    public Task<CatalogPage<ServiceStationView>> GetStationsAsync(Guid? roomId, int page, int pageSize, CancellationToken ct)
    {
        var key = $"scheduling:service-stations:{roomId?.ToString() ?? "all"}:{page}:{pageSize}";
        return cache.GetOrCreateAsync(key, entry =>
        {
            entry.SetAbsoluteExpiration(Ttl);
            entry.SetSize(1);
            entry.AddExpirationToken(new CancellationChangeToken(_invalidator.StationsToken));
            return inner.GetStationsAsync(roomId, page, pageSize, ct);
        })!;
    }

    public async Task<ServiceStationView> CreateStationAsync(CreateServiceStation request, Guid userId, CancellationToken ct)
    {
        var result = await inner.CreateStationAsync(request, userId, ct);
        _invalidator.InvalidateStations();
        return result;
    }

    public async Task<ServiceStationView> UpdateStationAsync(Guid id, UpdateServiceStation request, Guid userId, CancellationToken ct)
    {
        var result = await inner.UpdateStationAsync(id, request, userId, ct);
        _invalidator.InvalidateStations();
        return result;
    }
}
