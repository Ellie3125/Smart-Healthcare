using System.Text.Json;
using Clinical.Application.Encounters;
using Clinical.Domain.Entities;
using Clinical.Domain.Enums;
using Microsoft.EntityFrameworkCore;
using Shared.Infrastructure.Persistence;
using Shared.Infrastructure.Persistence.Entities;
using Shared.Infrastructure.Persistence.Enums;

namespace Clinical.Infrastructure.Persistence.Stores;

public sealed class EfEncounterProgressStore(ClinicalDbContext db, AuditLogWriter audit) : IEncounterProgressStore
{
    public async Task<IReadOnlyList<Guid>> FindUnfinishedBeforeAsync(DateTime cutoffUtc, CancellationToken ct) =>
        await db.Set<Encounter>().AsNoTracking().Where(e => e.CheckedInAtUtc < cutoffUtc
            && e.Status != EncounterStatus.Completed && e.Status != EncounterStatus.Abandoned)
            .OrderBy(e => e.CheckedInAtUtc).ThenBy(e => e.Id).Select(e => e.Id).ToListAsync(ct);

    public async Task<bool> AbandonBeforeAsync(Guid encounterId, DateTime cutoffUtc, DateTime nowUtc, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Đóng lượt khám cần ClinicalDbContext trong IUnitOfWork của bên gọi.");
        var encounter = await db.Set<Encounter>().FromSql($"SELECT * FROM clinical.Encounter WITH (UPDLOCK,HOLDLOCK) WHERE Id={encounterId}")
            .AsNoTracking().SingleOrDefaultAsync(ct);
        if (encounter is null || encounter.CheckedInAtUtc >= cutoffUtc
            || encounter.Status is EncounterStatus.Completed or EncounterStatus.Abandoned) return false;
        var changed = await db.Set<Encounter>().Where(e => e.Id == encounterId && e.CheckedInAtUtc < cutoffUtc
            && e.Status != EncounterStatus.Completed && e.Status != EncounterStatus.Abandoned)
            .ExecuteUpdateAsync(s => s.SetProperty(e => e.Status, EncounterStatus.Abandoned).SetProperty(e => e.CompletedAtUtc, nowUtc), ct);
        if (changed == 0) return false;
        await audit.WriteAsync(new AuditLog { Id = Guid.CreateVersion7(), TableName = "clinical.Encounter", RecordId = encounterId,
            ActionType = ActionType.UPDATE, ChangedColumns = "Status,CompletedAtUtc", ChangeReason = "EndOfServiceDay", TimestampUtc = nowUtc,
            OldValuesJson = JsonSerializer.Serialize(new { Status = encounter.Status.ToString() }),
            NewValuesJson = JsonSerializer.Serialize(new { Status = "Abandoned", CompletedAtUtc = nowUtc }) }, ct);
        return true;
    }

    public async Task<Encounter?> LockAsync(Guid encounterId, CancellationToken ct)
    {
        if (db.Database.CurrentTransaction is null)
            throw new InvalidOperationException("Tiến trình lượt khám cần ClinicalDbContext trong IUnitOfWork của bên gọi.");
        return await db.Set<Encounter>().FromSql($"SELECT * FROM clinical.Encounter WITH (UPDLOCK,HOLDLOCK) WHERE Id={encounterId}")
            .SingleOrDefaultAsync(ct);
    }

    public Task<bool> IsRecordPublishedAsync(Guid encounterId, CancellationToken ct) =>
        db.Set<EncounterClinicalRecord>().AnyAsync(r => r.EncounterId == encounterId && r.Status == EncounterClinicalRecordStatus.Published, ct);

    public async Task SaveAsync(Encounter encounter, EncounterStatus from, Guid performedByUserId, DateTime nowUtc, CancellationToken ct)
    {
        await db.SaveChangesAsync(ct);
        await audit.WriteAsync(new AuditLog
        {
            Id = Guid.CreateVersion7(), PerformedByUserId = performedByUserId, TableName = "clinical.Encounter", RecordId = encounter.Id,
            ActionType = ActionType.UPDATE, ChangedColumns = encounter.CompletedAtUtc is null ? "Status" : "Status,CompletedAtUtc",
            OldValuesJson = JsonSerializer.Serialize(new { Status = from.ToString() }),
            NewValuesJson = JsonSerializer.Serialize(new { Status = encounter.Status.ToString(), encounter.CompletedAtUtc }), TimestampUtc = nowUtc,
        }, ct);
    }
}
