using Microsoft.Extensions.DependencyInjection;
using Scheduling.Application.Appointments;
using Scheduling.Application.Holds;
using Scheduling.Application.WalkIn;
using Scheduling.Domain.Entities;
using Xunit;

namespace SqlServerTests;

// W5-01: kịch bản tranh chấp của Giải pháp v2.14 §13.2 chạy qua hai "replica" (BE1, BE2).
// Mỗi replica là một ServiceProvider riêng (singleton, cache, connection pool riêng) trỏ cùng SQL Server primary,
// tương đương hai process Api; quyết định nằm ở khóa và ràng buộc của DB, không ở bộ nhớ của process.
public sealed partial class SchedulingHoldTests
{
    [Fact]
    public async Task Two_replicas_hundred_concurrent_holds_on_thirty_slots_get_exactly_thirty()
    {
        await using var be1 = BuildServices();
        await using var be2 = BuildServices();
        var day = await SeedDayAsync(be1, capacity: 30);
        try
        {
            var patients = Enumerable.Range(0, 100).Select(_ => Guid.NewGuid()).ToArray();
            var attempts = new Guid[patients.Length];
            for (var i = 0; i < patients.Length; i++)
                attempts[i] = await SeedAttemptAsync(be1, patients[i]);
            var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

            var holds = patients.Select((patient, i) => Task.Run(async () =>
            {
                await start.Task.WaitAsync(Ct);
                return await HoldAsync(i % 2 == 0 ? be1 : be2, day, attempts[i], patient);
            }, Ct)).ToArray();
            start.SetResult();
            var results = await Task.WhenAll(holds);

            Assert.Equal(30, results.Count(x => x.Result == HoldResult.Held));
            Assert.Equal(70, results.Count(x => x.Result == HoldResult.Full));
            var quota = await ReadQuotaAsync(be2, day);
            Assert.Equal((30, 0, 0), (quota.HeldCount, quota.AdmittedCount, quota.LockedCancelledCount));
            Assert.Equal(30, await CountAsync($"SELECT COUNT(*) FROM scheduling.Reservation WHERE SessionQuotaId = '{day.Id}' AND Status = 'Held'"));
            Assert.Equal(30, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActiveBookingClaim WHERE SessionQuotaId = '{day.Id}' AND IsActive = 1"));
            Assert.Equal(0, await CountAsync($"""
                SELECT COUNT(*) FROM (SELECT PatientId FROM scheduling.ActiveBookingClaim
                WHERE SessionQuotaId = '{day.Id}' AND IsActive = 1 GROUP BY PatientId HAVING COUNT(*) > 1) d
                """));
        }
        finally
        {
            await CleanupAsync(day);
        }
    }

    [Fact]
    public async Task Same_hold_sent_to_both_replicas_returns_one_result_and_one_operation()
    {
        await using var be1 = BuildServices();
        await using var be2 = BuildServices();
        var day = await SeedDayAsync(be1);
        try
        {
            var patient = Guid.NewGuid();
            var request = Request(day, await SeedAttemptAsync(be1, patient), patient);
            var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

            var sends = Enumerable.Range(0, 6).Select(i => Task.Run(async () =>
            {
                await start.Task.WaitAsync(Ct);
                return await HoldAsync(i % 2 == 0 ? be1 : be2, request);
            }, Ct)).ToArray();
            start.SetResult();
            var results = await Task.WhenAll(sends);

            Assert.All(results, x => Assert.Equal(results[0], x));
            Assert.Equal(HoldResult.Held, results[0].Result);
            Assert.Equal(1, (await ReadQuotaAsync(be2, day)).HeldCount);
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.Reservation WHERE SessionQuotaId = '{day.Id}'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM workflow.Operation WHERE BookingAttemptId = '{request.BookingAttemptId}'"));
        }
        finally
        {
            await CleanupAsync(day);
        }
    }

    [Fact]
    public async Task Replica_dying_after_commit_lets_the_retry_on_the_other_replica_get_the_same_result()
    {
        await using var be2 = BuildServices();
        DoctorDayQuota day;
        HoldRequest request;
        HoldOutcome first;
        // BE1 commit xong rồi chết trước khi trả response (dispose cả provider); client gửi lại cùng key sang BE2.
        await using (var be1 = BuildServices())
        {
            day = await SeedDayAsync(be1);
            var patient = Guid.NewGuid();
            request = Request(day, await SeedAttemptAsync(be1, patient), patient);
            first = await HoldAsync(be1, request);
        }
        try
        {
            var retried = await HoldAsync(be2, request);

            Assert.Equal(HoldResult.Held, first.Result);
            Assert.Equal(first, retried);
            Assert.Equal(1, (await ReadQuotaAsync(be2, day)).HeldCount);
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM scheduling.Reservation WHERE SessionQuotaId = '{day.Id}'"));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM workflow.Operation WHERE BookingAttemptId = '{request.BookingAttemptId}'"));
        }
        finally
        {
            await CleanupAsync(day);
        }
    }

    [Fact]
    public async Task Online_on_one_replica_and_counter_on_the_other_contend_for_the_last_slot_only_one_wins()
    {
        var clock = new BoundaryDbClock(AtIct(8, 0));
        await using var be1 = WalkInServices(clock);
        await using var be2 = WalkInServices(clock);
        var day = await SeedBoundaryDayAsync(be1, clock);
        var actor = Guid.NewGuid();
        var price = await SeedWalkInPriceAsync(day);
        try
        {
            await ExecAsync($"UPDATE scheduling.DoctorDayQuota SET AdmittedCount = 29 WHERE Id = '{day.Id}'");
            var patient = Guid.NewGuid();
            var attempt = await SeedAttemptAsync(be1, patient);
            var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

            var online = Task.Run(async () => { await start.Task.WaitAsync(Ct); return await HoldAsync(be1, day, attempt, patient); }, Ct);
            var counter = Task.Run(async () => { await start.Task.WaitAsync(Ct); return await RegisterWalkInAsync(be2, new(Guid.NewGuid(), day.DoctorId, actor, Key())); }, Ct);
            start.SetResult();
            await Task.WhenAll(online, counter);

            var onlineWon = (await online).Result == HoldResult.Held;
            var counterWon = (await counter).Result == WalkInResult.Registered;
            Assert.NotEqual(onlineWon, counterWon);
            var quota = await ReadQuotaAsync(be2, day);
            Assert.Equal(30, quota.HeldCount + quota.AdmittedCount);
            Assert.Equal(counterWon ? 1 : 0, await CountAsync($"SELECT COUNT(*) FROM billing.PaymentIntent WHERE PayerAppUserId = '{actor}'"));
        }
        finally { await CleanupWalkInAsync(day, actor, price); }
    }

    [Fact]
    public async Task Cancels_for_one_appointment_spread_over_both_replicas_take_effect_once()
    {
        await using var be1 = BuildServices();
        await using var be2 = BuildServices();
        var day = await SeedDayAsync(be1);
        try
        {
            var booked = await BookedAsync(be1, day);
            var replayed = PatientCancel(booked);
            var start = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);

            // Hai bản gửi lặp cùng Idempotency-Key và ba yêu cầu khác key, chia đều cho hai replica.
            var requests = new[] { replayed, replayed, PatientCancel(booked), PatientCancel(booked), PatientCancel(booked) };
            var sends = requests.Select((request, i) => Task.Run(async () =>
            {
                await start.Task.WaitAsync(Ct);
                return await CancelAsync(i % 2 == 0 ? be1 : be2, request);
            }, Ct)).ToArray();
            start.SetResult();
            var results = await Task.WhenAll(sends);

            // Hai bản cùng key là một yêu cầu: cùng kết quả. Trong bốn yêu cầu khác nhau chỉ một hủy được.
            Assert.Equal(results[0].Result, results[1].Result);
            Assert.Equal(1, new[] { results[0], results[2], results[3], results[4] }.Count(x => x.Result == ChangeResult.Cancelled));
            var quota = await ReadQuotaAsync(be2, day);
            Assert.Equal((0, 0), (quota.AdmittedCount, quota.LockedCancelledCount));
            Assert.Equal(1, await CountAsync($"SELECT COUNT(*) FROM shared.OutboxMessage WHERE AggregateId = '{booked.AppointmentId}' AND EventType = 'AppointmentCancelled'"));
            Assert.Equal(0, await CountAsync($"SELECT COUNT(*) FROM scheduling.ActiveBookingClaim WHERE SessionQuotaId = '{day.Id}' AND IsActive = 1"));
        }
        finally
        {
            await CleanupAsync(day);
        }
    }
}
