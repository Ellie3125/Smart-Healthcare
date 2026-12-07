using Billing.Contracts;
using Billing.Infrastructure;
using Clinical.Infrastructure;
using Hangfire;
using Hangfire.SqlServer;
using IdentityPatients.Application.Auth;
using IdentityPatients.Contracts;
using Shared.Abstractions;
using Shared.Infrastructure.Email;
using Shared.Infrastructure.Persistence.Enums;
using IdentityPatients.Infrastructure;
using IdentityPatients.Infrastructure.Services;
using Microsoft.Data.SqlClient;
using Notifications.Api;
using Notifications.Infrastructure;
using Notifications.Infrastructure.Persistence;
using Scheduling.Contracts;
using Scheduling.Infrastructure;
using Scheduling.Infrastructure.Persistence;
using Shared.Infrastructure;
using Shared.Infrastructure.Outbox;

namespace SmartHealthcare.Worker;

public static class WorkerServices
{
    /// <summary>Toàn bộ đăng ký DI của Worker; tách khỏi Program.cs để test dựng host kiểm được (ArchitectureTests).</summary>
    public static IServiceCollection AddWorkerServices(this IServiceCollection services, IConfiguration configuration, string connectionString)
    {
        // Hangfire tự tạo và quản lý schema hangfire; EF không tạo bảng này.
        services.AddHangfire(hangfire => hangfire
            .SetDataCompatibilityLevel(CompatibilityLevel.Version_180)
            .UseSimpleAssemblyNameTypeSerializer()
            .UseRecommendedSerializerSettings()
            .UseSqlServerStorage(connectionString, new SqlServerStorageOptions
            {
                SchemaName = "hangfire",
                PrepareSchemaIfNecessary = true,
                SqlClientFactory = SqlClientFactory.Instance,
            }));
        services.AddHangfireServer();
        services.AddHostedService<OutboxDispatchLoop>();

        return services
            .AddSharedInfrastructure(connectionString)
            .AddSchedulingInfrastructure(connectionString)
            .AddScoped<Scheduling.Infrastructure.Queues.StaleVisitDayEndJob>()
            .AddNotificationsInfrastructure(connectionString)
            // Sau Notifications: handler chạy theo thứ tự đăng ký, thông báo vé quay lại đi trước lệnh tự gọi (QUE-001).
            .AddSchedulingAutoCall()
            // Job cuối ngày CLS và kết thúc phiên đọc trạng thái Encounter qua IClinicalModule.
            .AddClinicalInfrastructure(connectionString)
            .AddUnitOfWorkParticipant<Clinical.Infrastructure.Persistence.ClinicalDbContext>()
            // Handler vé quay lại và gọi số đọc phòng bác sĩ, người nhận thông báo qua IIdentityPatientsModule (chỉ đọc, cùng transaction).
            .AddIdentityPatientsPersistence(connectionString)
            .AddScoped<IIdentityPatientsModule, IdentityPatientsModule>()
            .AddUnitOfWorkParticipant<IdentityPatients.Infrastructure.Persistence.IdentityPatientsDbContext>()
            .AddUnitOfWorkParticipant<SchedulingDbContext>()
            .AddUnitOfWorkParticipant<WorkflowDbContext>()
            // Handler PaymentVerified của Scheduling gọi IPaymentRefunds (PaidUnallocated) trong cùng transaction.
            .AddUnitOfWorkParticipant<Billing.Infrastructure.Persistence.BillingDbContext>()
            // Không gọi AddSchedulingApplication: các service đó phục vụ HTTP, cần danh bạ bác sĩ và Identity mà Worker không có.
            // PaymentVerifiedHandler báo giá lại phí khám qua IBillingModule (W2-06).
            .AddBillingInfrastructure(connectionString)
            .AddOutboxDispatcher(configuration.GetSection(OutboxOptions.Section).Get<OutboxOptions>() ?? new OutboxOptions())
            .Configure<EmailOptions>(configuration.GetSection(EmailOptions.Section))
            .AddScoped<IEmailSender, MailKitEmailSender>()
            .AddScoped<IIntegrationEventHandler<EmailVerificationRequestedEvent>, EmailVerificationRequestedHandler>()
            .AddOutboxEvent<EmailVerificationRequestedEvent>(EventType.EmailVerificationRequested)
            .AddOutboxEvent<PaymentVerified>()
            // Billing gắn phí khám đã thu với lịch hẹn (ExamChargeLinker). Module khác nhận sự kiện này thì chỉ đăng ký handler,
            // không gọi AddOutboxEvent lần nữa.
            .AddOutboxEvent<AppointmentConfirmed>()
            // Billing tạo yêu cầu hoàn phí khám khi hủy lịch được hoàn (RefundService); module khác chỉ đăng ký handler.
            .AddOutboxEvent<AppointmentCancelled>()
            // Check-in phát TicketCheckedIn; Clinical không có handler (Q1). Scheduling tự gọi nếu phòng đang chờ người (QUE-001).
            .AddOutboxEvent<TicketCheckedIn>()
            // Gọi số (W4-02): handler Notifications đẩy QueueUpdated/DisplayBoardUpdated qua SignalR.
            .AddOutboxEvent<QueueCalled>()
            // Vé CLS bị hủy cuối ngày (W3-13); Billing chưa có handler, dispatcher nhận để bản ghi không kẹt Pending.
            .AddOutboxEvent<ClsTicketCancelled>()
            // Phòng CLS trả kết quả: Scheduling kích hoạt vé quay lại khi đủ kết quả của đợt (W3-06).
            .AddOutboxEvent<Clinical.Contracts.ResultPublished>()
            // Vé quay lại đã kích hoạt: Notifications báo bệnh nhân và màn hình phòng; Scheduling tự gọi nếu phòng đang chờ người (QUE-001).
            .AddOutboxEvent<ReturnTicketActivated>()
            // Admin đổi bác sĩ của phiên (W3-12); chưa có handler, dispatcher nhận để bản ghi không kẹt Pending.
            .AddOutboxEvent<AppointmentDoctorChanged>()
            // Handler trong Worker đẩy sự kiện SignalR qua Redis tới kết nối đang mở ở BE1/BE2 (W4-01).
            .AddNotificationsApi()
            .AddNotificationsRedisBackplane(configuration.GetConnectionString("Redis"));
    }
}
