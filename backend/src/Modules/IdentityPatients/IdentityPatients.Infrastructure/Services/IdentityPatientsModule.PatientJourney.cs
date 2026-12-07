using IdentityPatients.Contracts;
using IdentityPatients.Domain.Enums;
using Microsoft.EntityFrameworkCore;

namespace IdentityPatients.Infrastructure.Services;

public sealed partial class IdentityPatientsModule
{
    public async Task<PatientJourneyProfile?> GetJourneyPatientAsync(Guid appUserId, Guid? patientId, CancellationToken ct = default)
    {
        if (appUserId == Guid.Empty || patientId == Guid.Empty) return null;
        if (!await _dbContext.AppUsers.AnyAsync(u => u.Id == appUserId && u.IsActive
            && !_dbContext.Staffs.Any(s => s.AppUserId == u.Id)
            && !_dbContext.RoomAccounts.Any(r => r.AppUserId == u.Id), ct)) return null;
        var links = await _dbContext.PatientRepresentatives.AsNoTracking()
            .Where(r => r.AppUserId == appUserId && r.IsActive
                && (patientId == null ? r.Relationship == Relationship.Self : r.PatientId == patientId))
            .Select(r => new { r.PatientId, r.Relationship, r.VerificationStatus }).Take(2).ToListAsync(ct);
        if (links.Count == 0 && patientId is null)
            throw new PatientJourneyException(PatientJourneyError.SelfProfileNotFound,
                "Tài khoản chưa có hồ sơ chính chủ. Vui lòng tạo hồ sơ hoặc liên hệ quầy tiếp nhận.");
        if (links.Count != 1) return null;
        var link = links[0];
        if (link.Relationship == Relationship.Self)
        {
            if (link.VerificationStatus == VerificationStatus.Pending)
                throw new PatientJourneyException(PatientJourneyError.PendingVerification,
                    "Hồ sơ đang chờ tiếp tân xác minh. Vui lòng đến quầy tiếp nhận để được xác minh.");
            if (link.VerificationStatus == VerificationStatus.Rejected)
                throw new PatientJourneyException(PatientJourneyError.SelfProfileRejected,
                    "Hồ sơ chính chủ đã bị từ chối xác minh. Vui lòng liên hệ quầy tiếp nhận.");
        }
        patientId = link.PatientId;
        if (!await CanAccessPatientAsync(appUserId, patientId.Value, AccessLevel.ClinicalRecords, ct)) return null;
        return await _dbContext.Patients.AsNoTracking().Where(p => p.Id == patientId.Value)
            .Select(p => new PatientJourneyProfile(p.Id, p.FullName)).SingleOrDefaultAsync(ct);
    }
}
