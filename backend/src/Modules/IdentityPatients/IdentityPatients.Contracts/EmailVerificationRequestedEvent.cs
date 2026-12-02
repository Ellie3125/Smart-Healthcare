using Shared.Abstractions;

namespace IdentityPatients.Contracts;

public sealed record EmailVerificationRequestedEvent(Guid EventId, DateTime OccurredAtUtc,
    string Email, string UserName, string VerificationUrl, DateTime ExpiresAtUtc) : IIntegrationEvent
{
    public const int CurrentVersion = 1;
    public int Version => CurrentVersion;
    public Guid? OperationId => null;
}
