using System.Buffers.Text;
using System.Security.Cryptography;
using System.Text;
using IdentityPatients.Application.Common;
using IdentityPatients.Contracts;
using IdentityPatients.Domain.Entities;
using IdentityPatients.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using Shared.Abstractions;
using Shared.Infrastructure.Email;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Enums;

namespace IdentityPatients.Infrastructure.Services;

public sealed class PatientEmailVerification(IdentityPatientsDbContext db, IUnitOfWork unitOfWork,
    IDbClock clock, OutboxWriter outbox, IOptions<EmailOptions> options)
{
    // Email:Enabled=false: không gửi được thư nên không bắt xác nhận, tránh khóa tài khoản đăng ký bằng email.
    internal bool IsRequired => options.Value.Enabled;

    internal async Task IssueAsync(AppUser user, string email, CancellationToken ct)
    {
        var now = await clock.GetUtcNowAsync(ct);
        var rawToken = Base64Url.EncodeToString(RandomNumberGenerator.GetBytes(32));
        var expires = now.AddHours(24);
        db.EmailVerificationTokens.Add(new EmailVerificationToken
        {
            Id = Guid.NewGuid(), AppUserId = user.Id, Email = email, TokenHash = Hash(rawToken),
            CreatedAtUtc = now, ExpiresAtUtc = expires
        });

        var frontend = new Uri(options.Value.FrontendBaseUrl.TrimEnd('/') + "/");
        if (frontend.Scheme != Uri.UriSchemeHttps && frontend.Scheme != Uri.UriSchemeHttp
            || frontend.Query.Length != 0 || frontend.Fragment.Length != 0)
            throw new InvalidOperationException("Email:FrontendBaseUrl phải là địa chỉ HTTP(S) của cổng bệnh nhân.");
        var url = new Uri(frontend, $"verify-email?token={rawToken}").AbsoluteUri;
        await db.SaveChangesAsync(ct);
        await outbox.EnqueueAsync(db, new EmailVerificationRequestedEvent(Guid.NewGuid(), now, email, user.UserName, url, expires),
            EventType.EmailVerificationRequested, AggregateType.AppUser, user.Id, ct);
    }

    public async Task<ServiceResult> VerifyAsync(string? rawToken, CancellationToken ct)
    {
        if (rawToken is not { Length: 43 })
            return InvalidToken();

        var hash = Hash(rawToken);
        var tokens = db.EmailVerificationTokens.Where(t => t.TokenHash == hash);
        var userId = await tokens.Select(t => (Guid?)t.AppUserId).SingleOrDefaultAsync(ct);
        if (userId is null)
            return InvalidToken();

        return await unitOfWork.ExecuteAsync(async token =>
        {
            var user = await LockUserAsync(userId.Value, token);
            if (user?.Email is null || user.EmailConfirmed)
                return InvalidToken();

            var now = await clock.GetUtcNowAsync(token);
            var consumed = await tokens.Where(t => t.Email == user.Email && t.UsedAtUtc == null &&
                    t.RevokedAtUtc == null && t.ExpiresAtUtc > now)
                .ExecuteUpdateAsync(update => update.SetProperty(t => t.UsedAtUtc, now), token);
            if (consumed == 0)
                return InvalidToken();

            await db.AppUsers.Where(u => u.Id == user.Id)
                .ExecuteUpdateAsync(update => update.SetProperty(u => u.EmailConfirmed, true), token);
            return ServiceResult.Success(204);
        }, ct);
    }

    public async Task ResendAsync(string? email, CancellationToken ct)
    {
        if (!IsRequired)
            return;

        var normalized = email?.Trim().ToLowerInvariant();
        if (string.IsNullOrEmpty(normalized) || normalized.Length > 256)
            return;

        var id = await db.AppUsers.Where(u => u.Email == normalized && !u.EmailConfirmed)
            .Select(u => (Guid?)u.Id).SingleOrDefaultAsync(ct);
        if (id is null)
            return;

        await unitOfWork.ExecuteAsync(async token =>
        {
            var user = await LockUserAsync(id.Value, token);
            if (user?.Email is null || !user.IsActive || user.EmailConfirmed ||
                !string.Equals(user.Email, normalized, StringComparison.OrdinalIgnoreCase) ||
                (await AccountRoles.ResolveAsync(db, user.Id, token))?.Role != Roles.Patient)
                return;

            var now = await clock.GetUtcNowAsync(token);
            var tokens = db.EmailVerificationTokens.Where(t => t.AppUserId == user.Id);
            if (await tokens.AnyAsync(t => t.CreatedAtUtc > now.AddSeconds(-60), token))
                return;

            await tokens.Where(t => t.UsedAtUtc == null && t.RevokedAtUtc == null)
                .ExecuteUpdateAsync(update => update.SetProperty(t => t.RevokedAtUtc, now), token);
            await IssueAsync(user, user.Email, token);
        }, ct);
    }

    private Task<AppUser?> LockUserAsync(Guid id, CancellationToken ct) =>
        db.AppUsers.FromSql($"SELECT * FROM [identity].[AppUser] WITH (UPDLOCK, HOLDLOCK) WHERE Id = {id}")
            .AsNoTracking().SingleOrDefaultAsync(ct);

    private static byte[] Hash(string token) => SHA256.HashData(Encoding.UTF8.GetBytes(token));

    private static ServiceResult InvalidToken() => ServiceResult.Failure(400, "Liên kết không hợp lệ",
        "Liên kết xác nhận đã hết hạn hoặc không còn hiệu lực.", code: "InvalidOrExpiredVerificationToken");
}
