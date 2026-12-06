using Billing.Domain.Entities;
using Billing.Infrastructure.Persistence;
using Microsoft.EntityFrameworkCore;
using Scheduling.Application.DoctorDays;
using Scheduling.Domain.Entities;
using Scheduling.Infrastructure.DoctorDays;
using Scheduling.Infrastructure.Persistence;
using SmartHealthcare.Api;
using Xunit;

namespace SqlServerTests;

public sealed class SeedCommandTests
{
    private static readonly DateOnly Today = new(2031, 3, 10);
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    // SEED-003: seed mở giờ đặt lịch, check-in và ca trực cả ngày trong 7 ngày; ngày đã đóng và ngày ngoài khoảng giữ nguyên.
    [Fact]
    public async Task Test_week_opens_booking_check_in_and_shifts_all_day_for_seven_days()
    {
        await using var database = await TestDatabase.OpenAsync();
        await using var scheduling = database.CreateContext<SchedulingDbContext>(options => new(options));
        await using var identity = database.CreateContext<IdentityPatients.Infrastructure.Persistence.IdentityPatientsDbContext>(options => new(options));
        var store = new SqlDoctorDayStore(scheduling);
        var days = new DoctorDayService(new Rooms(), store, new(new TimeOnly(11, 0)));
        var doctorIds = SeedCommand.DoctorRooms.Select(x => x.DoctorId).ToArray();
        await SeedCommand.OpenDoctorDaysAsync(scheduling, days, Today, Ct);
        await days.OpenAsync(doctorIds[0], Today.AddDays(SeedCommand.DaysAhead), SeedCommand.DoctorRooms[0].RoomId, Ct);
        Assert.Equal(DoctorDayResult.Closed, await store.CloseAsync(doctorIds[1], Today, Ct));

        var now = DateTime.UtcNow; var userId = Guid.NewGuid(); var staffId = Guid.NewGuid(); var roomId = Guid.NewGuid();
        identity.Add(new IdentityPatients.Domain.Entities.AppUser { Id = userId, UserName = "seed-test-" + userId, PasswordHash = "test-only", IsActive = true, CreatedAtUtc = now });
        identity.Add(new IdentityPatients.Domain.Entities.Staff { Id = staffId, AppUserId = userId, StaffCode = staffId.ToString(), FullName = "Ca test",
            StaffType = IdentityPatients.Domain.Enums.StaffType.Doctor, IsActive = true, CreatedAtUtc = now });
        identity.Add(new IdentityPatients.Domain.Entities.Room { Id = roomId, RoomNumber = roomId.ToString("N")[..10], RoomName = "Test", DepartmentName = "Test",
            RoomType = IdentityPatients.Domain.Enums.RoomType.Laboratory, IsActive = true });
        identity.Add(new IdentityPatients.Domain.Entities.StaffShiftAssignment { Id = Guid.NewGuid(), StaffId = staffId, RoomId = roomId, ShiftDate = Today,
            ShiftName = IdentityPatients.Domain.Enums.ShiftName.Morning, StartsAtUtc = IctUtc(Today, 7), EndsAtUtc = IctUtc(Today, 12), IsShiftLeader = true });
        await identity.SaveChangesAsync(Ct);

        for (var run = 0; run < 2; run++)
            await SeedCommand.OpenAllDayForTestingAsync(scheduling, identity, Today, Ct);

        var quotas = await scheduling.Set<DoctorDayQuota>().AsNoTracking().Where(x => doctorIds.Contains(x.DoctorId)).ToListAsync(Ct);
        foreach (var q in quotas.Where(x => x.IsOpen && x.ServiceDate < Today.AddDays(SeedCommand.DaysAhead)))
        {
            Assert.Equal(IctUtc(q.ServiceDate.AddDays(1), 0), q.BookingCutoffTimeUtc);
            Assert.Equal(IctUtc(q.ServiceDate.AddDays(1), 0), q.CheckInDeadlineUtc);
        }
        Assert.Equal(IctUtc(Today, 9, 30), quotas.Single(x => !x.IsOpen).BookingCutoffTimeUtc);
        Assert.Equal(IctUtc(Today.AddDays(SeedCommand.DaysAhead), 9, 30),
            quotas.Single(x => x.ServiceDate == Today.AddDays(SeedCommand.DaysAhead)).BookingCutoffTimeUtc);

        var shifts = await identity.StaffShiftAssignments.AsNoTracking().Where(x => x.StaffId == staffId).OrderBy(x => x.ShiftDate).ToListAsync(Ct);
        Assert.Equal(SeedCommand.DaysAhead, shifts.Count);
        Assert.All(shifts, s =>
        {
            Assert.Equal((roomId, IdentityPatients.Domain.Enums.ShiftName.FullDay, true), (s.RoomId, s.ShiftName, s.IsShiftLeader));
            Assert.Equal((IctUtc(s.ShiftDate, 0), IctUtc(s.ShiftDate.AddDays(1), 0)), (s.StartsAtUtc, s.EndsAtUtc));
        });
    }

    private static DateTime IctUtc(DateOnly date, int hour, int minute = 0) =>
        DateTime.SpecifyKind(date.ToDateTime(new TimeOnly(hour, minute)).AddHours(-7), DateTimeKind.Utc);

    [Fact]
    public async Task Seeds_price_list_and_doctor_days_once_and_keeps_closed_days_closed()
    {
        await using var database = await TestDatabase.OpenAsync();
        await using var billing = database.CreateContext<BillingDbContext>(options => new(options));
        await using var scheduling = database.CreateContext<SchedulingDbContext>(options => new(options));
        var store = new SqlDoctorDayStore(scheduling);
        var days = new DoctorDayService(new Rooms(), store, new(new TimeOnly(11, 0)));
        var doctorIds = SeedCommand.DoctorRooms.Select(x => x.DoctorId).ToArray();

        scheduling.Add(new MedicalService { Id = Guid.NewGuid(), ServiceCode = "DEV-XN-CTM", ServiceName = "Tổng phân tích tế bào máu",
            ServiceCategory = Scheduling.Domain.Enums.ServiceCategory.Laboratory, DefaultRoomId = Guid.NewGuid(), IsActive = true });
        await scheduling.SaveChangesAsync(Ct);

        for (var run = 0; run < 2; run++)
        {
            await SeedCommand.SeedPricesAsync(billing, scheduling, Ct);
            await SeedCommand.OpenDoctorDaysAsync(scheduling, days, Today, Ct);
            if (run == 0)
                Assert.Equal(DoctorDayResult.Closed, await store.CloseAsync(doctorIds[0], Today, Ct));
        }

        var priceList = await billing.Set<PriceList>().AsNoTracking().SingleAsync(x => x.PriceListCode == SeedCommand.PriceListCode, Ct);
        Assert.True(priceList.IsEffectiveAt(DateTime.UtcNow));
        Assert.Equal(6, await billing.Set<PriceListItem>().CountAsync(
            x => x.PriceListId == priceList.Id && x.ItemType == Billing.Domain.Enums.ItemType.ConsultationFee, Ct));
        // Chỉ dịch vụ CLS đã có trong Scheduling mới được định giá, mỗi dịch vụ một dòng dù seed chạy hai lần.
        var cls = await billing.Set<PriceListItem>().AsNoTracking()
            .Where(x => x.PriceListId == priceList.Id && x.ItemType == Billing.Domain.Enums.ItemType.CLSService).ToListAsync(Ct);
        Assert.Equal(90_000m, Assert.Single(cls).UnitPrice);

        var quotas = await scheduling.Set<DoctorDayQuota>().AsNoTracking()
            .Where(x => doctorIds.Contains(x.DoctorId) && x.ServiceDate >= Today).ToListAsync(Ct);
        Assert.Equal(doctorIds.Length * SeedCommand.DaysAhead, quotas.Count);
        Assert.Equal(Today.AddDays(SeedCommand.DaysAhead - 1), quotas.Max(x => x.ServiceDate));
        var closed = Assert.Single(quotas, x => !x.IsOpen);
        Assert.Equal((doctorIds[0], Today), (closed.DoctorId, closed.ServiceDate));
    }

    // DB đã có bảng giá DEV-2026 (seed cũ hoặc nhập tay): chỉ thêm phí còn thiếu, không ghi đè giá đã có.
    [Fact]
    public async Task Adds_only_missing_fees_when_the_dev_price_list_already_exists()
    {
        await using var database = await TestDatabase.OpenAsync();
        await using var billing = database.CreateContext<BillingDbContext>(options => new(options));
        await using var scheduling = database.CreateContext<SchedulingDbContext>(options => new(options));
        var listId = Guid.NewGuid();
        billing.Add(new PriceList { Id = listId, PriceListCode = SeedCommand.PriceListCode, PriceListName = "có sẵn", Currency = "VND",
            EffectiveFromUtc = new DateTime(2025, 12, 31, 17, 0, 0, DateTimeKind.Utc), IsActive = true });
        billing.Add(new PriceListItem { Id = Guid.NewGuid(), PriceListId = listId, ItemType = Billing.Domain.Enums.ItemType.ConsultationFee,
            DoctorRankId = IdentityPatients.Application.Common.SeedConstants.RankProfessorId, UnitPrice = 999_000m, IsActive = true });
        await billing.SaveChangesAsync(Ct);

        await SeedCommand.SeedPricesAsync(billing, scheduling, Ct);

        Assert.Equal(1, await billing.Set<PriceList>().CountAsync(x => x.PriceListCode == SeedCommand.PriceListCode, Ct));
        var fees = await billing.Set<PriceListItem>().AsNoTracking().Where(x => x.PriceListId == listId).ToListAsync(Ct);
        Assert.Equal(6, fees.Count);
        Assert.Equal(999_000m, fees.Single(x => x.DoctorRankId == IdentityPatients.Application.Common.SeedConstants.RankProfessorId).UnitPrice);
    }

    private sealed class Rooms : IDoctorDirectory
    {
        public Task<bool> IsActiveDoctorAsync(Guid doctorId, CancellationToken ct) =>
            Task.FromResult(SeedCommand.DoctorRooms.Any(x => x.DoctorId == doctorId));
        public Task<bool> IsActiveClinicalRoomAsync(Guid roomId, CancellationToken ct) =>
            Task.FromResult(SeedCommand.DoctorRooms.Any(x => x.RoomId == roomId));
    }
}
