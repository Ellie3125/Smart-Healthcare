namespace IdentityPatients.Domain.Entities;

public sealed class EmailVerificationToken
{
    public Guid Id { get; set; }
    public Guid AppUserId { get; set; }
    public required string Email { get; set; }
    public required byte[] TokenHash { get; set; }
    public DateTime ExpiresAtUtc { get; set; }
    public DateTime? UsedAtUtc { get; set; }
    public DateTime? RevokedAtUtc { get; set; }
    public DateTime CreatedAtUtc { get; set; }
}
