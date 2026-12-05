using System.Threading.RateLimiting;
using IdentityPatients.Api.Controllers;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc.Infrastructure;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;

namespace IdentityPatients.Api;

public static class DependencyInjection
{
    public const string Tag = "IdentityPatients";
    public const string PatientResendRateLimitPolicy = "patient-email-resend";
    public const string PatientRegisterRateLimitPolicy = "patient-register";
    public const string LoginRateLimitPolicy = "auth-login";

    public static IMvcBuilder AddIdentityPatientsApi(this IMvcBuilder builder) =>
        builder.AddApplicationPart(typeof(AuthController).Assembly);

    public static IServiceCollection AddIdentityPatientsApi(this IServiceCollection services) => services;

    /// <summary>Cấu hình rate limit fixed-window cho endpoint đăng ký tài khoản bệnh nhân.</summary>
    public static IServiceCollection AddPatientRegisterRateLimiter(
        this IServiceCollection services,
        int permitLimit = 10,
        TimeSpan? window = null,
        int loginPermitLimit = 20)
    {
        var resolvedWindow = window ?? TimeSpan.FromMinutes(1);
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = async (context, token) =>
            {
                var problemDetails = context.HttpContext.RequestServices
                    .GetRequiredService<ProblemDetailsFactory>()
                    .CreateProblemDetails(
                        context.HttpContext,
                        statusCode: StatusCodes.Status429TooManyRequests,
                        title: "Quá nhiều yêu cầu",
                        detail: "Bạn đã gửi quá nhiều yêu cầu trong thời gian ngắn. Vui lòng thử lại sau ít phút.");
                problemDetails.Extensions["code"] = "TooManyRequests";
                context.HttpContext.Response.StatusCode = StatusCodes.Status429TooManyRequests;
                await context.HttpContext.Response.WriteAsJsonAsync(problemDetails, token);
            };
            options.AddPolicy(PatientRegisterRateLimitPolicy, PartitionByIp);
            options.AddPolicy(PatientResendRateLimitPolicy, PartitionByIp);
            // Chống dò mật khẩu; ngưỡng cao hơn đăng ký vì nhiều nhân viên một bệnh viện ra Internet chung một IP.
            options.AddPolicy(LoginRateLimitPolicy, http => PartitionByIpWith(http, loginPermitLimit));

            RateLimitPartition<string> PartitionByIp(HttpContext httpContext) => PartitionByIpWith(httpContext, permitLimit);

            RateLimitPartition<string> PartitionByIpWith(HttpContext httpContext, int limit)
            {
                var ip = httpContext.Connection.RemoteIpAddress?.ToString() ?? "unknown";
                return RateLimitPartition.GetFixedWindowLimiter(
                    partitionKey: ip,
                    factory: _ => new FixedWindowRateLimiterOptions
                    {
                        PermitLimit = limit,
                        Window = resolvedWindow,
                        QueueLimit = 0,
                        AutoReplenishment = true
                    });
            }
        });

        return services;
    }

    public static RouteGroupBuilder MapIdentityPatientsEndpoints(this IEndpointRouteBuilder app)
    {
        AdminReadEndpoints.MapAdminReads(app);
        return app.MapGroup("/api/identity-patients").WithTags(Tag);
    }
}
