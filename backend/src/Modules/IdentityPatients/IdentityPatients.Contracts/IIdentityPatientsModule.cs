namespace IdentityPatients.Contracts;

public enum AccessLevel
{
    Booking,
    ClinicalRecords
}

public interface IIdentityPatientsModule
{
    /// <summary>Verified ClinicalRecords access; omitted patientId selects exactly one active Self profile. No arbitrary relative fallback.
    /// Throws PatientJourneyException for the active patient account's missing/Pending/Rejected Self; other denied access returns null.</summary>
    Task<PatientJourneyProfile?> GetJourneyPatientAsync(Guid appUserId, Guid? patientId, CancellationToken ct = default) =>
        throw new NotSupportedException();

    /// <summary>Active nurse, account and room, assigned in the current local-day shift [start,end).</summary>
    Task<bool> IsNurseOnDutyAsync(Guid appUserId, Guid roomId, DateTime atUtc, CancellationToken ct = default) =>
        throw new NotSupportedException();

    /// <summary>Active patient-channel accounts with Booking access to this patient; missing patient returns empty.</summary>
    Task<IReadOnlyList<Guid>> GetPatientAppUserIdsAsync(Guid patientId, CancellationToken ct = default) =>
        throw new NotSupportedException();

    /// <summary>Active doctors on duty in this CLS room at a UTC instant; includes the authoritative Staff.Id.</summary>
    Task<IReadOnlyList<RoomReadingDoctorDto>> GetRoomReadingDoctorsAsync(Guid roomId, DateTime atUtc, CancellationToken ct = default) =>
        throw new NotSupportedException();

    Task<bool> CanAccessPatientAsync(Guid userId, Guid patientId, AccessLevel level = AccessLevel.Booking, CancellationToken ct = default);

    /// <summary>Mọi PatientId mà <paramref name="userId"/> được truy cập ở mức <paramref name="level"/> (cùng luật
    /// <see cref="GetAccessiblePatientsAsync"/>); một tài khoản chỉ có vài hồ sơ nên dùng để lọc theo index PatientId.</summary>
    Task<IReadOnlyList<Guid>> ListAccessiblePatientsAsync(Guid userId, AccessLevel level = AccessLevel.Booking, CancellationToken ct = default) =>
        throw new NotSupportedException();

    /// <summary>
    /// Các PatientId trong <paramref name="patientIds"/> mà <paramref name="userId"/> được truy cập ở mức <paramref name="level"/>
    /// (cùng luật <see cref="CanAccessPatientAsync"/>), cho danh sách nhiều hồ sơ trong một request. Bản cài đặt Identity
    /// dùng một truy vấn; bản mặc định gọi lần lượt để các bản giả trong test không phải cài lại.
    /// </summary>
    async Task<IReadOnlySet<Guid>> GetAccessiblePatientsAsync(Guid userId, IReadOnlyCollection<Guid> patientIds,
        AccessLevel level = AccessLevel.Booking, CancellationToken ct = default)
    {
        var allowed = new HashSet<Guid>();
        foreach (var patientId in patientIds.Distinct())
        {
            if (await CanAccessPatientAsync(userId, patientId, level, ct))
                allowed.Add(patientId);
        }

        return allowed;
    }
    Task<DoctorDto?> GetDoctorAsync(Guid doctorId, CancellationToken ct = default);
    Task<IReadOnlyList<DoctorDto>> SearchDoctorsAsync(DoctorSearch query, CancellationToken ct = default);
    Task<IReadOnlyList<SpecialtyDto>> GetSpecialtiesAsync(CancellationToken ct = default);
    Task<IReadOnlyList<DoctorRankDto>> GetDoctorRanksAsync(CancellationToken ct = default);
    Task<RoomDto?> GetRoomAsync(Guid roomId, CancellationToken ct = default);
    Task<IReadOnlyList<RoomDto>> GetRoomsAsync(string? roomType = null, bool? isActive = null, CancellationToken ct = default);
    Task<StaffDutyLeaderDto?> GetRoomShiftLeaderAsync(Guid roomId, DateOnly date, string shiftName, CancellationToken ct = default);

    /// <summary>Verified room session + exactly one active shift leader at UTC DB time supplied by caller, inside its IUnitOfWork.
    /// Holds read locks to commit; invalid/missing/ambiguous context returns null. Token/hash never leaves Identity.</summary>
    Task<RoomOperationContext?> GetRoomOperationContextAsync(Guid appUserId, Guid roomId, string roomSessionToken, DateTime atUtc,
        CancellationToken ct = default) => throw new NotSupportedException();

    // Bản mặc định ném lỗi để các bản giả trong test không phải cài lại; bản Identity cài đặt thật.

    /// <summary>Staff call-list reads contacts for at most 100 patient IDs on the current page; missing IDs omitted, phone keeps only last 3 characters.</summary>
    Task<IReadOnlyList<PatientContactDto>> GetPatientContactsAsync(IReadOnlyCollection<Guid> patientIds, CancellationToken ct = default) =>
        throw new NotSupportedException();

    /// <summary>Tiếp tân tra hồ sơ: khớp chính xác số điện thoại hoặc CCCD (bỏ khoảng trắng), tối đa 20 hồ sơ.</summary>
    Task<IReadOnlyList<ReceptionPatientDto>> FindPatientsForReceptionAsync(string keyword, CancellationToken ct = default) =>
        throw new NotSupportedException();

    /// <summary>Hồ sơ bệnh nhân tồn tại (tiếp tân đăng ký tại quầy cho PatientId đã tra).</summary>
    Task<bool> PatientExistsAsync(Guid patientId, CancellationToken ct = default) => throw new NotSupportedException();

    /// <summary>Nhân viên đang hoạt động của tài khoản <paramref name="appUserId"/> (sub trong JWT); null nếu không phải nhân viên hoặc đã khóa.</summary>
    Task<ActiveStaffDto?> GetActiveStaffAsync(Guid appUserId, CancellationToken ct = default) => throw new NotSupportedException();

    /// <summary>Các phòng (không trùng) bác sĩ <paramref name="doctorId"/> (Doctor.Id) có ca trực ngày <paramref name="date"/>.</summary>
    Task<IReadOnlyList<Guid>> GetDoctorShiftRoomIdsAsync(Guid doctorId, DateOnly date, CancellationToken ct = default) =>
        throw new NotSupportedException();
}
