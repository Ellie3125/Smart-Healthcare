using System.Text.Json;
using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Shared.Abstractions;
using Shared.Infrastructure.Outbox;
using Shared.Infrastructure.Persistence.Entities;
using Shared.Infrastructure.Persistence.Enums;

namespace Shared.Infrastructure.Persistence;

public sealed record OutboxException(Guid Id, Guid AggregateId, Guid? OperationId, string Status, DateTime CreatedAtUtc,
    int RetryCount, bool CanRetry, DateTime? NextRetryAtUtc);
public enum OutboxRetryResult { Retried, NotFound, NotDeadLetter }

public sealed class OutboxAdministration(SharedDbContext shared, AuditLogWriter audit, IDbClock clock, IConfiguration? configuration = null)
{
    private readonly OutboxOptions _options = new() { RetryDelaySeconds = int.Parse(
        configuration?[$"{OutboxOptions.Section}:RetryDelaySeconds"] ?? "30", CultureInfo.InvariantCulture) };

    public async Task<IReadOnlyList<OutboxException>> ListExceptionsAsync(DateTime staleBeforeUtc, int take, CancellationToken ct)
    {
        _options.Validate();
        var delay = _options.RetryDelaySeconds;
        // Tính tại SQL Server để CHECKSUM(Id) và hạn retry khớp chính xác với dispatcher.
        return await shared.Database.SqlQuery<OutboxException>($"""
            SELECT TOP ({take}) [o].[Id], [o].[AggregateId], [o].[OperationId], [o].[Status], [o].[CreatedAtUtc], [o].[RetryCount],
                CAST(CASE WHEN [o].[Status] = N'DeadLetter' THEN 1 ELSE 0 END AS bit) AS [CanRetry],
                CASE WHEN [o].[Status] = N'Pending' THEN
                    DATEADD(SECOND, {delay} * POWER(2, IIF([o].[RetryCount] > 10, 10, [o].[RetryCount]) - 1)
                        + COALESCE(ABS(CONVERT(bigint, CHECKSUM([o].[Id]))) % NULLIF({delay}, 0), 0), [o].[ProcessedAtUtc])
                END AS [NextRetryAtUtc]
            FROM [shared].[OutboxMessage] AS [o]
            WHERE [o].[Status] IN (N'Pending', N'Processing', N'DeadLetter')
                AND ([o].[Status] = N'DeadLetter'
                    OR ([o].[Status] = N'Pending' AND [o].[RetryCount] > 0)
                    OR ([o].[Status] = N'Processing' AND COALESCE([o].[ProcessedAtUtc], [o].[CreatedAtUtc]) <= {staleBeforeUtc}))
            ORDER BY [o].[CreatedAtUtc], [o].[Id]
            """).ToListAsync(ct);
    }

    public async Task<OutboxRetryResult> RetryAsync(Guid id, Guid userId, string note, CancellationToken ct)
    {
        shared.RequireTransaction("Retry Outbox");
        var entry = await shared.Set<OutboxMessage>().FromSql($"SELECT * FROM shared.OutboxMessage WITH (UPDLOCK,HOLDLOCK) WHERE Id={id}")
            .AsNoTracking().SingleOrDefaultAsync(ct);
        if (entry is null) return OutboxRetryResult.NotFound;
        if (entry.Status != OutboxMessageStatus.DeadLetter) return OutboxRetryResult.NotDeadLetter;
        await shared.Set<OutboxMessage>().Where(x => x.Id == id).ExecuteUpdateAsync(s => s
            .SetProperty(x => x.Status, OutboxMessageStatus.Pending).SetProperty(x => x.RetryCount, 0)
            .SetProperty(x => x.ProcessedAtUtc, (DateTime?)null), ct);
        await audit.WriteAsync(new AuditLog { Id = Guid.CreateVersion7(), PerformedByUserId = userId, OperationId = entry.OperationId,
            TableName = "shared.OutboxMessage", RecordId = id, ActionType = ActionType.UPDATE,
            ChangedColumns = "Status,RetryCount,ProcessedAtUtc", ChangeReason = note,
            OldValuesJson = JsonSerializer.Serialize(new { Status = entry.Status.ToString(), entry.RetryCount, entry.ProcessedAtUtc }),
            NewValuesJson = """{"Status":"Pending","RetryCount":0,"ProcessedAtUtc":null}""",
            TimestampUtc = await clock.GetUtcNowAsync(ct) }, ct);
        return OutboxRetryResult.Retried;
    }
}
