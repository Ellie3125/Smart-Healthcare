namespace IdentityPatients.Contracts;

public enum PatientJourneyError { PendingVerification, SelfProfileNotFound, SelfProfileRejected }

/// <summary>Only reports the active patient's own Self profile; foreign/inaccessible profiles remain undisclosed.</summary>
public sealed class PatientJourneyException(PatientJourneyError code, string message) : Exception(message)
{
    public PatientJourneyError Code { get; } = code;
}
