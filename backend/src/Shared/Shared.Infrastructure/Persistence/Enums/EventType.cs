namespace Shared.Infrastructure.Persistence.Enums;

public enum EventType
{
    PaymentVerified,
    TicketCheckedIn,
    EncounterOpened,
    ResultPublished,
    AppointmentConfirmed,
    AppointmentCancelled,
    QueueCalled,
    ClsTicketCancelled,
    ReturnTicketActivated,
    AppointmentDoctorChanged,
    EmailVerificationRequested
}
