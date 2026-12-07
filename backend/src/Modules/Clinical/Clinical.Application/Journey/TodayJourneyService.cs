using Billing.Contracts;
using IdentityPatients.Contracts;
using Scheduling.Contracts;
using Shared.Abstractions;

namespace Clinical.Application.Journey;

/// <param name="ResultStatus">Chỉ chặng CLS: trạng thái kết quả (Draft/Approved/Published/Cancelled), null khi chưa có kết quả.</param>
/// <param name="Detail">Câu giải thích cho bệnh nhân (chờ trả kết quả, đang chờ kết quả CLS nào); không chứa nội dung kết quả.</param>
public sealed record JourneyStep(string Id, string Title, string Location, string Status, string? QueueNumber, DateTime? UpdatedAt,
    string? DisplayNumber = null, string? ResultStatus = null, string? Detail = null);
public sealed record TodayJourneyDto(Guid PatientProfileId, string PatientName, DateOnly ServiceDate, Guid? AppointmentId,
    string? EncounterStatus, string? CurrentCallText, int UnpaidClsCount, IReadOnlyList<JourneyStep> Steps);

public sealed class TodayJourneyService(IIdentityPatientsModule identity, IEncounterStore encounters, ISchedulingModule scheduling,
    IBillingModule billing, IServiceOrderStore orders, IDbClock clock)
{
    public async Task<TodayJourneyDto?> ReadAsync(Guid actor, Guid? patientId, CancellationToken ct)
    {
        var profile = await identity.GetJourneyPatientAsync(actor, patientId, ct);
        if (profile is null) return null;
        var now = await clock.GetUtcNowAsync(ct);
        var date = DateOnly.FromDateTime(now.AddHours(7));
        var start = DateTime.SpecifyKind(date.ToDateTime(TimeOnly.MinValue).AddHours(-7), DateTimeKind.Utc);
        var encounter = await encounters.GetForPatientDayAsync(profile.PatientId, start, start.AddDays(1), ct);
        var snapshot = await scheduling.GetPatientJourneyAsync(profile.PatientId, encounter?.AppointmentId, encounter?.Id, now, ct);
        var rooms = snapshot.RoomId.HasValue || snapshot.Tickets.Count > 0
            ? (await identity.GetRoomsAsync(ct: ct)).ToDictionary(r => r.Id) : [];
        string? Display(JourneyQueueTicket ticket) => TicketDisplayNumber.Format(rooms.GetValueOrDefault(ticket.RoomId)?.Code, ticket.TicketType, ticket.SequenceNumber);
        var charges = encounter is null ? [] : (await billing.GetEncounterCostSummaryAsync(encounter.Id, ct)).Charges;
        var unpaid = charges.Count(c => c.ChargeType == ChargeType.CLSService && c.Status is ChargeStatus.Pending or ChargeStatus.PartiallyPaid
            && c.TotalAmount > c.PaidAmount);
        var names = charges.Where(c => c.ChargeType == ChargeType.CLSService && c.ServiceOrderItemId.HasValue)
            .GroupBy(c => c.ServiceOrderItemId!.Value).ToDictionary(g => g.Key, g => g.First().ItemNameSnapshot);
        var items = snapshot.Tickets.Where(t => t.ServiceOrderItemId.HasValue).Select(t => t.ServiceOrderItemId!.Value).Distinct().ToList();
        var results = items.Count == 0 ? new Dictionary<Guid, string>()
            : (await orders.GetResultsByOrderItemIdsAsync(items, ct)).ToDictionary(r => r.ServiceOrderItemId, r => r.ResultStatus.ToString());
        string Title(JourneyQueueTicket t) => t.TicketType switch
        {
            "InitialConsultation" => "Khám ban đầu", "ReturnConsultation" => "Quay lại bác sĩ",
            _ => t.ServiceOrderItemId is { } id && names.TryGetValue(id, out var name) ? name : "Cận lâm sàng"
        };
        string? Result(JourneyQueueTicket t) => t.ServiceOrderItemId is { } id ? results.GetValueOrDefault(id) : null;
        // Vé quay lại chỉ được kích hoạt khi mọi kết quả CLS đã Published (ReturnTicketRules), nên liệt kê chặng CLS chưa Published.
        var awaiting = snapshot.Tickets.Where(t => t.ServiceOrderItemId.HasValue && Result(t) != "Published").Select(Title).Distinct().ToList();
        string? Detail(JourneyQueueTicket t) => t.TicketType switch
        {
            "ReturnConsultation" when t.QueueStatus == "Deferred" => awaiting.Count > 0
                ? "Đang chờ kết quả: " + string.Join(", ", awaiting) + ". Khi đủ kết quả, hệ thống tự xếp bạn vào hàng chờ gặp lại bác sĩ."
                : "Đang chờ hệ thống xếp lượt gặp lại bác sĩ.",
            "InitialConsultation" or "ReturnConsultation" => null,
            _ when Result(t) == "Published" => "Đã có kết quả.",
            _ when t.QueueStatus == "Finished" => "Đã thực hiện, đang chờ trả kết quả.",
            _ => null
        };
        var steps = snapshot.Tickets.Select(t => new JourneyStep(t.QueueTicketId.ToString(), Title(t),
            rooms.GetValueOrDefault(t.RoomId)?.Name ?? "", t.QueueStatus == "Finished" ? "Completed" : t.QueueStatus,
            t.TicketNumber, t.CompletedAtUtc ?? t.ServedAtUtc ?? t.CalledAtUtc ?? t.QueuedAtUtc, Display(t), Result(t), Detail(t))).ToList();
        if (encounter is null && snapshot.AppointmentId is { } appointment && snapshot.AppointmentStatus == "Scheduled")
            steps.Add(new("check-in-" + appointment, "Tiếp nhận tại quầy", snapshot.RoomId is { } room ? rooms.GetValueOrDefault(room)?.Name ?? "" : "", "Waiting", null, null));
        var called = snapshot.Tickets.Where(t => t.QueueStatus == "Called").OrderByDescending(t => t.CalledAtUtc).ThenBy(t => t.QueueTicketId).FirstOrDefault();
        var callText = called is null ? null : "Đang gọi số " + (Display(called) ?? called.TicketNumber)
            + (rooms.TryGetValue(called.RoomId, out var location) ? " tại " + location.Name : "");
        return new(profile.PatientId, profile.FullName, date, encounter?.AppointmentId ?? snapshot.AppointmentId,
            encounter?.Status.ToString(), callText, unpaid, steps);
    }
}
