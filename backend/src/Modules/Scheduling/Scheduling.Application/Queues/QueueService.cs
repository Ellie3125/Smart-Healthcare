using Clinical.Contracts;
using IdentityPatients.Contracts;
using Scheduling.Domain.Enums;
using Shared.Abstractions;

namespace Scheduling.Application.Queues;

/// <summary>
/// Lõi hàng đợi (W3-03, Giải pháp §6.1–6.3). Gọi người tiếp theo: chọn ứng viên theo luật trộn nhóm, rồi với từng ứng viên mở
/// một transaction ngắn, khóa bệnh nhân rồi ServiceStation (cùng thứ tự ở mọi lệnh nên không deadlock), kiểm lại trạng thái
/// trên DB và cấp phân bổ. Bệnh nhân đang ở điểm khác thì bỏ qua lượt này, vé giữ Waiting và số gốc.
/// InProgress mất kết nối chỉ cảnh báo phía UI: không có job tự giải phóng.
/// </summary>
public sealed class QueueService(IQueueStore store, IUnitOfWork uow, IClinicalModule clinical, IIdentityPatientsModule identity,
    IDbClock clock, QueuePolicy policy)
{
    public async Task<QueueOutcome> CallNextAsync(CallNext command, CancellationToken ct)
    {
        if (command.RoomId == Guid.Empty || command.PerformedByUserId == Guid.Empty || command.StationId == Guid.Empty)
            return new(QueueResult.InvalidInput);

        // Phòng phải tồn tại và đang hoạt động; tên phòng dùng cho station mặc định.
        if (await identity.GetRoomAsync(command.RoomId, ct) is not { IsActive: true } room)
            return new(QueueResult.StationNotFound);
        var station = await store.ResolveStationAsync(command.RoomId, command.StationId, room.Name, ct);
        if (station.StationId is not { } stationId)
            return new(station.Error);

        // Bấm gọi hai lần: station đã có người thì trả lại đúng vé đó, không cấp vé thứ hai.
        if (await store.GetAllocatedTicketAsync(stationId, ct) is { } current)
            return new(QueueResult.Called, current, AlreadyCalled: true);

        if (await TryCandidatesAsync(command, stationId, ct) is { } called)
            return called;
        // Lần bấm song song có thể đã cấp vé cho station sau lần kiểm ở trên, làm hàng chờ trống: trả đúng vé đó như bấm hai lần.
        if (await store.GetAllocatedTicketAsync(stationId, ct) is { } late)
            return new(QueueResult.Called, late, AlreadyCalled: true);
        if (command.AutoCall)
            return new(QueueResult.QueueEmpty);

        // Bấm gọi mà hàng trống: station chờ người, vé đầu tiên vào hàng sau đó được tự gọi (AutoCallHandler).
        // Đọc lại một lần sau khi đánh dấu để không lỡ vé vào hàng ngay trước lúc đánh dấu.
        await store.ArmAutoCallAsync(stationId, command.PerformedByUserId, ct);
        return await TryCandidatesAsync(command, stationId, ct) ?? new(QueueResult.QueueEmpty);
    }

    private async Task<QueueOutcome?> TryCandidatesAsync(CallNext command, Guid stationId, CancellationToken ct)
    {
        var now = await clock.GetUtcNowAsync(ct);
        var waiting = await store.ListWaitingAsync(command.RoomId, now, ct);
        foreach (var candidate in QueueFairness.Order(waiting, now, policy))
        {
            var patientId = (await clinical.GetEncounterByIdAsync(candidate.EncounterId, ct))?.PatientId;
            if (patientId is null)
                continue;
            var attempt = await uow.ExecuteAsync(t => store.TryAllocateAsync(new Allocate(stationId, command.RoomId,
                candidate.TicketId, patientId.Value, candidate.EncounterId, command.PerformedByUserId), t), ct);
            switch (attempt.Result)
            {
                case QueueResult.Called:
                    return attempt;
                case QueueResult.StationBusy:
                    // Lệnh khác vừa cấp cho station này: trả vé đó như bấm hai lần.
                    return await store.GetAllocatedTicketAsync(stationId, ct) is { } taken
                        ? new(QueueResult.Called, taken, AlreadyCalled: true) : attempt;
            }
            // PatientBusy hoặc vé vừa bị trạm khác nhận: thử ứng viên kế tiếp.
        }
        return null;
    }

    public Task<QueueOutcome> StartAsync(TicketCommand command, CancellationToken ct) =>
        RunAsync(command, TicketTransition.Start, ct);

    public Task<QueueOutcome> FinishAsync(TicketCommand command, CancellationToken ct) =>
        RunAsync(command, TicketTransition.Finish, ct);

    public Task<QueueOutcome> RequeueAsync(TicketCommand command, CancellationToken ct) =>
        RunAsync(command, TicketTransition.Requeue, ct);

    private Task<QueueOutcome> RunAsync(TicketCommand command, TicketTransition transition, CancellationToken ct) =>
        command.TicketId == Guid.Empty || command.PerformedByUserId == Guid.Empty
            ? Task.FromResult(new QueueOutcome(QueueResult.InvalidInput))
            : uow.ExecuteAsync(t => store.TransitionAsync(command, transition, t), ct);
}

/// <summary>Luật trộn nhóm (Phạm vi §5.3, chốt 06/12/2026): nhóm mới trước nhóm quay lại, giữ thứ tự trong nhóm,
/// đầu nhóm chờ quá ngưỡng thì nhóm chờ lâu hơn được trước (chống bỏ đói nhóm quay lại).</summary>
public static class QueueFairness
{
    public static IEnumerable<WaitingTicket> Order(IReadOnlyList<WaitingTicket> waiting, DateTime nowUtc, QueuePolicy policy)
    {
        // Nhóm mới theo số thứ tự cấp; nhóm quay lại theo thời điểm kích hoạt (QueuedAtUtc = ActivatedAtUtc).
        var fresh = waiting.Where(x => x.TicketType != TicketType.ReturnConsultation)
            .OrderBy(x => x.SequenceNumber).ThenBy(x => x.QueuedAtUtc).ThenBy(x => x.TicketId).ToList();
        var back = waiting.Where(x => x.TicketType == TicketType.ReturnConsultation)
            .OrderBy(x => x.QueuedAtUtc).ThenBy(x => x.TicketId).ToList();
        if (fresh.Count == 0 || back.Count == 0)
            return fresh.Concat(back);

        var freshWait = nowUtc - fresh[0].QueuedAtUtc;
        var backWait = nowUtc - back[0].QueuedAtUtc;
        var returnFirst = backWait >= policy.MaxWait && backWait > freshWait;
        return returnFirst ? back.Concat(fresh) : fresh.Concat(back);
    }
}

/// <param name="MaxWait">Ngưỡng chờ: đầu nhóm quay lại chờ quá ngưỡng và lâu hơn đầu nhóm mới thì được trước (mặc định 20 phút).</param>
/// <param name="AutoCallWindow">Station chờ người (bấm gọi gặp hàng trống) chỉ tự gọi trong khoảng này (mặc định 15 phút).</param>
public sealed record QueuePolicy(TimeSpan MaxWait, TimeSpan AutoCallWindow)
{
    public static QueuePolicy Default { get; } = new(TimeSpan.FromMinutes(20), TimeSpan.FromMinutes(15));
}

/// <param name="StationId">Null: dùng station duy nhất của phòng, phòng chưa có station thì tạo station mặc định.</param>
/// <param name="AutoCall">Lệnh do hệ thống gọi thay bác sĩ (station chờ người): hàng trống thì không đánh dấu lại.</param>
public sealed record CallNext(Guid RoomId, Guid? StationId, Guid PerformedByUserId, bool AutoCall = false);

public sealed record TicketCommand(Guid TicketId, Guid PerformedByUserId, Guid? RequiredRoomId);

public enum TicketTransition { Start, Finish, Requeue }

public sealed record StationLookup(Guid? StationId, QueueResult Error = QueueResult.StationNotFound);

/// <param name="QueuedAtUtc">Lúc vào hàng chờ: giờ kích hoạt với vé quay lại, giờ phát với vé khác.</param>
public sealed record WaitingTicket(Guid TicketId, Guid EncounterId, TicketType TicketType, int SequenceNumber, DateTime QueuedAtUtc);

public sealed record Allocate(Guid StationId, Guid RoomId, Guid TicketId, Guid PatientId, Guid EncounterId, Guid PerformedByUserId);

public sealed record CalledTicket(Guid QueueTicketId, string TicketNumber, int SequenceNumber, string TicketType, string QueueStatus,
    Guid TargetRoomId, Guid? StationId, Guid EncounterId, DateTime? CalledAtUtc);

public sealed record QueueOutcome(QueueResult Result, CalledTicket? Ticket = null, bool AlreadyCalled = false,
    Guid? StationId = null);

public enum QueueResult
{
    Called,
    InvalidInput,
    StationNotFound,
    /// <summary>Phòng có nhiều station đang hoạt động: phải chỉ định stationId.</summary>
    StationRequired,
    StationBusy,
    PatientBusy,
    TicketTaken,
    QueueEmpty,
    TicketNotFound,
    /// <summary>Vé thuộc phòng khác với phòng của tài khoản phòng (W3-08).</summary>
    WrongRoom,
    InvalidTicketState,
    PaymentRequired,
}

public interface IQueueStore
{
    /// <summary>Station đang hoạt động của phòng; phòng chưa có station nào thì tạo station mặc định (chốt 17/11/2026).</summary>
    Task<StationLookup> ResolveStationAsync(Guid roomId, Guid? stationId, string roomName, CancellationToken ct);
    Task<CalledTicket?> GetAllocatedTicketAsync(Guid stationId, CancellationToken ct);
    Task<IReadOnlyList<WaitingTicket>> ListWaitingAsync(Guid roomId, DateTime nowUtc, CancellationToken ct);
    /// <summary>Đánh dấu station chờ người (bác sĩ bấm gọi gặp hàng trống); lệnh của tài khoản phòng thì bỏ qua.</summary>
    Task ArmAutoCallAsync(Guid stationId, Guid userId, CancellationToken ct);
    /// <summary>Trong transaction: khóa bệnh nhân rồi station, kiểm lại và cấp phân bổ.</summary>
    Task<QueueOutcome> TryAllocateAsync(Allocate command, CancellationToken ct);
    Task<QueueOutcome> TransitionAsync(TicketCommand command, TicketTransition transition, CancellationToken ct);

    /// <summary>Phòng bác sĩ được phân công hôm nay (giờ Việt Nam theo DB); null nếu không có phiên mở.</summary>
    Task<Guid?> GetDoctorRoomTodayAsync(Guid doctorId, CancellationToken ct);
}
