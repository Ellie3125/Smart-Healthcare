using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using IdentityPatients.Application.Auth;
using IdentityPatients.Contracts;
using IdentityPatients.Domain.Entities;
using IdentityPatients.Infrastructure.Services;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;
using Shared.Abstractions;
using Shared.Infrastructure.Email;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Entities;
using Xunit;

namespace IdentityPatients.Tests;

[Collection(IdentityDatabaseCollection.Name)]
public sealed class EmailVerificationTests
{
    private sealed class Clock : IDbClock
    {
        public DateTime Now { get; set; } = new(2026, 12, 1, 12, 0, 0, DateTimeKind.Utc);
        public Task<DateTime> GetUtcNowAsync(CancellationToken ct) => Task.FromResult(Now);
    }

    private sealed class FakeSender : IEmailSender
    {
        public List<EmailMessage> Messages { get; } = [];
        public Task SendAsync(EmailMessage message, CancellationToken ct)
        {
            Messages.Add(message);
            return Task.CompletedTask;
        }
    }

    // Test host bọc cả test trong transaction, nên đo "đang trong unit of work" thay cho CurrentTransaction.
    private sealed class TrackingUnitOfWork(IUnitOfWork inner) : IUnitOfWork
    {
        public bool Inside { get; private set; }
        public Task ExecuteAsync(Func<CancellationToken, Task> work, CancellationToken ct) =>
            ExecuteAsync<bool>(async t => { await work(t); return true; }, ct);
        public async Task<T> ExecuteAsync<T>(Func<CancellationToken, Task<T>> work, CancellationToken ct)
        {
            Inside = true;
            try { return await inner.ExecuteAsync(work, ct); }
            finally { Inside = false; }
        }
    }

    private sealed class TransactionProbeSender(TrackingUnitOfWork uow) : IEmailSender
    {
        public List<bool> SentInsideTransaction { get; } = [];
        public Task SendAsync(EmailMessage message, CancellationToken ct)
        {
            SentInsideTransaction.Add(uow.Inside);
            return Task.CompletedTask;
        }
    }

    private sealed class FailingSender : IEmailSender
    {
        public Task SendAsync(EmailMessage message, CancellationToken ct) => throw new InvalidOperationException("SMTP down");
    }

    private sealed class FakeTokens : ITokenService
    {
        public string GenerateAccessToken(AppUser user, string role, string channel, Guid? doctorId = null, Guid? roomId = null) => "jwt";
    }

    private static AuthService Auth(IdentityTestHost host, Clock clock, bool enabled = true)
    {
        var uow = host.Get<IUnitOfWork>();
        var verification = new PatientEmailVerification(host.Context, uow, clock, host.Get<OutboxWriter>(),
            Options.Create(new EmailOptions { Enabled = enabled, FrontendBaseUrl = "https://patient.example" }));
        return new AuthService(host.Context, new FakeTokens(), uow, host.Get<AuditLogWriter>(), verification);
    }

    [Fact]
    public async Task Verification_link_is_delivered_once_and_allows_login_only_after_consumption()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var clock = new Clock();
        var auth = Auth(host, clock);
        var name = IdentityTestData.Unique("verify");
        var email = name + "@example.com";
        var registration = await auth.RegisterPatientAsync(new(name, email, null, IdentityTestData.Password), ct);
        Assert.True(registration.Value!.RequiresEmailVerification);
        Assert.Null(registration.Value.AccessToken);
        var login = new LoginRequest(name, IdentityTestData.Password);
        Assert.Equal("EmailNotConfirmed", (await auth.LoginPatientAsync(login, ct)).ErrorCode);

        var json = await host.Get<SharedDbContext>().Set<OutboxMessage>().Where(o => o.AggregateId == registration.Value.UserId)
            .Select(o => o.PayloadJson).SingleAsync(ct);
        var e = JsonSerializer.Deserialize<EmailVerificationRequestedEvent>(json)!;
        var sender = new FakeSender();
        var handler = new EmailVerificationRequestedHandler(host.Get<IUnitOfWork>(), host.Get<IProcessedEventStore>(), clock, sender);
        await handler.HandleAsync(e, ct);
        await handler.HandleAsync(e, ct);
        var message = Assert.Single(sender.Messages);
        Assert.Equal(email, message.To);
        Assert.Contains(e.VerificationUrl, message.TextBody);
        Assert.Contains($"href=\"{e.VerificationUrl}\"", message.HtmlBody);

        var raw = e.VerificationUrl.Split("?token=").Last();
        Assert.Matches("^[A-Za-z0-9_-]{43}$", raw);
        var stored = await host.Context.EmailVerificationTokens.AsNoTracking().SingleAsync(t => t.AppUserId == registration.Value.UserId, ct);
        Assert.Equal(SHA256.HashData(Encoding.UTF8.GetBytes(raw)), stored.TokenHash);
        Assert.Equal(clock.Now.AddHours(24), stored.ExpiresAtUtc);
        Assert.True((await auth.VerifyEmailAsync(raw, ct)).IsSuccess);
        Assert.True(await host.Context.AppUsers.AnyAsync(u => u.Id == stored.AppUserId && u.EmailConfirmed, ct));
        Assert.Equal("jwt", (await auth.LoginPatientAsync(login, ct)).Response!.AccessToken);
        Assert.Equal("InvalidOrExpiredVerificationToken", (await auth.VerifyEmailAsync(raw, ct)).ErrorCode);
    }

    [Fact]
    public async Task Email_is_sent_outside_the_db_transaction_and_a_failed_send_is_retried()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var clock = new Clock();
        var e = new EmailVerificationRequestedEvent(Guid.NewGuid(), clock.Now, "smtp@example.com", "smtp",
            "https://patient.example/verify?token=abc", clock.Now.AddHours(24));
        var processed = host.Get<IProcessedEventStore>();

        await Assert.ThrowsAsync<InvalidOperationException>(() =>
            new EmailVerificationRequestedHandler(host.Get<IUnitOfWork>(), processed, clock, new FailingSender()).HandleAsync(e, ct));
        Assert.False(await processed.IsProcessedAsync(e.EventId, nameof(EmailVerificationRequestedHandler), ct));

        var uow = new TrackingUnitOfWork(host.Get<IUnitOfWork>());
        var sender = new TransactionProbeSender(uow);
        await new EmailVerificationRequestedHandler(uow, processed, clock, sender).HandleAsync(e, ct);
        Assert.False(Assert.Single(sender.SentInsideTransaction));
        Assert.True(await processed.IsProcessedAsync(e.EventId, nameof(EmailVerificationRequestedHandler), ct));
    }

    [Fact]
    public async Task Resend_enforces_cooldown_revokes_old_link_and_replacement_expires_at_24_hours()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var clock = new Clock();
        var auth = Auth(host, clock);
        var name = IdentityTestData.Unique("resend");
        var email = name + "@example.com";
        var registration = await auth.RegisterPatientAsync(new(name, email, null, IdentityTestData.Password), ct);
        var id = registration.Value!.UserId;
        var events = host.Get<SharedDbContext>().Set<OutboxMessage>().Where(o => o.AggregateId == id);
        var first = await events.SingleAsync(ct);
        clock.Now = clock.Now.AddSeconds(59);
        await auth.ResendVerificationAsync(email, ct);
        Assert.Equal(1, await events.CountAsync(ct));
        clock.Now = clock.Now.AddSeconds(1);
        await auth.ResendVerificationAsync(email.ToUpperInvariant(), ct);
        await auth.ResendVerificationAsync(email, ct);
        Assert.Equal(2, await events.CountAsync(ct));
        Assert.True(await host.Context.EmailVerificationTokens.AnyAsync(t => t.AppUserId == id && t.RevokedAtUtc == clock.Now, ct));
        var second = await events.SingleAsync(o => o.Id != first.Id, ct);
        static string Token(OutboxMessage o) => JsonSerializer.Deserialize<EmailVerificationRequestedEvent>(o.PayloadJson)!.VerificationUrl.Split("?token=").Last();
        Assert.Equal("InvalidOrExpiredVerificationToken", (await auth.VerifyEmailAsync(Token(first), ct)).ErrorCode);
        clock.Now = clock.Now.AddHours(24);
        var expired = await auth.VerifyEmailAsync(Token(second), ct);
        Assert.Equal(400, expired.StatusCode);
        Assert.Equal("InvalidOrExpiredVerificationToken", expired.ErrorCode);
        Assert.False(await host.Context.AppUsers.AnyAsync(u => u.Id == id && u.EmailConfirmed, ct));
    }

    [Fact]
    public async Task Concurrent_resends_issue_one_link_and_concurrent_verifications_consume_it_once()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var live = LiveIdentity.Create(services => services.Configure<EmailOptions>(o => o.Enabled = true));
        await using var scope = live.Scope();
        var db = scope.ServiceProvider.GetRequiredService<IdentityPatients.Infrastructure.Persistence.IdentityPatientsDbContext>();
        var user = db.AddUser(Roles.Patient);
        user.Email = user.UserName + "@example.invalid";
        live.Track(user: user.Id);
        await db.SaveChangesAsync(ct);

        async Task Resend()
        {
            await using var request = live.Scope();
            await request.ServiceProvider.GetRequiredService<PatientEmailVerification>().ResendAsync(user.Email, ct);
        }
        await Task.WhenAll(Resend(), Resend());
        var message = await scope.ServiceProvider.GetRequiredService<SharedDbContext>().Set<OutboxMessage>()
            .SingleAsync(o => o.AggregateId == user.Id, ct);
        var raw = JsonSerializer.Deserialize<EmailVerificationRequestedEvent>(message.PayloadJson)!.VerificationUrl.Split("?token=").Last();

        async Task<int> Verify()
        {
            await using var request = live.Scope();
            var result = await request.ServiceProvider.GetRequiredService<PatientEmailVerification>().VerifyAsync(raw, ct);
            return result.StatusCode;
        }
        Assert.Equal(new[] { 204, 400 }, (await Task.WhenAll(Verify(), Verify())).Order());
    }

    [Fact]
    public async Task Disabled_email_skips_verification_and_allows_login()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var clock = new Clock();
        var auth = Auth(host, clock, enabled: false);
        var name = IdentityTestData.Unique("noverify");
        var email = name + "@example.com";
        var registration = await auth.RegisterPatientAsync(new(name, email, null, IdentityTestData.Password), ct);
        Assert.False(registration.Value!.RequiresEmailVerification);
        Assert.Equal("jwt", registration.Value.AccessToken);
        var login = new LoginRequest(name, IdentityTestData.Password);
        Assert.True((await auth.LoginPatientAsync(login, ct)).IsSuccess);

        await auth.ResendVerificationAsync(email, ct);
        Assert.False(await host.Context.EmailVerificationTokens.AnyAsync(t => t.AppUserId == registration.Value.UserId, ct));
        Assert.False(await host.Get<SharedDbContext>().Set<OutboxMessage>().AnyAsync(o => o.AggregateId == registration.Value.UserId, ct));

        // Bật lại: email chưa từng xác nhận nên phải xác nhận trước khi đăng nhập tiếp.
        Assert.Equal("EmailNotConfirmed", (await Auth(host, clock).LoginPatientAsync(login, ct)).ErrorCode);
    }

    [Fact]
    public async Task Phone_only_registration_still_returns_a_session()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await IdentityTestHost.OpenAsync();
        var auth = Auth(host, new Clock());
        var name = IdentityTestData.Unique("phone");
        var registration = await auth.RegisterPatientAsync(new(name, null,
            $"09{Random.Shared.Next(10_000_000, 99_999_999)}", IdentityTestData.Password), ct);
        Assert.False(registration.Value!.RequiresEmailVerification);
        Assert.Equal("jwt", registration.Value.AccessToken);
        Assert.True((await auth.LoginPatientAsync(new(name, IdentityTestData.Password), ct)).IsSuccess);
    }
}
