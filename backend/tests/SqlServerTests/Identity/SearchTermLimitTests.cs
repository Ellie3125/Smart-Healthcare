using IdentityPatients.Application.Verifications;
using IdentityPatients.Infrastructure.Services;
using Shared.Abstractions;
using Shared.Infrastructure.Persistence;
using Xunit;

namespace IdentityPatients.Tests;

[Collection(IdentityDatabaseCollection.Name)]
public sealed class SearchTermLimitTests
{
    private static readonly string TooLong = new('a', StaffAdminService.MaxSearchTermLength + 1);
    private static readonly string AtLimit = "  " + new string('a', StaffAdminService.MaxSearchTermLength) + "  ";

    [Fact]
    public async Task Staff_search_rejects_terms_over_the_limit_and_accepts_the_limit()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var service = new StaffAdminService(host.Context, host.Get<IUnitOfWork>(), host.Get<AuditLogWriter>());

        Assert.Equal(400, (await service.GetStaffListAsync(searchTerm: TooLong, ct: ct)).StatusCode);
        Assert.True((await service.GetStaffListAsync(searchTerm: AtLimit, ct: ct)).IsSuccess);
    }

    [Fact]
    public async Task Verification_search_rejects_terms_over_the_limit_and_accepts_the_limit()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var service = new VerificationService(host.Context, host.Get<IUnitOfWork>(), host.Get<AuditLogWriter>());

        Assert.Equal(400, (await service.SearchVerificationsAsync(new VerificationSearchQuery(SearchTerm: TooLong), ct)).StatusCode);
        Assert.True((await service.SearchVerificationsAsync(new VerificationSearchQuery(SearchTerm: AtLimit), ct)).IsSuccess);
    }
}
