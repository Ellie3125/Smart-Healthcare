namespace Scheduling.Domain.Entities;

public sealed class ServiceStation
{
    public Guid Id { get; set; }
    // ID chéo module: identity.Room, không FK
    public Guid RoomId { get; set; }
    public string StationCode { get; set; } = null!;
    public string StationName { get; set; } = null!;
    public bool IsActive { get; set; }
    /// <summary>Station chờ người: bác sĩ bấm gọi gặp hàng trống lúc này; null khi không chờ hoặc đã cấp vé (QUE-001).</summary>
    public DateTime? AwaitingCallSinceUtc { get; set; }
    // ID chéo module: identity.AppUser (người bấm gọi), không FK
    public Guid? AwaitingCallByUserId { get; set; }
}
