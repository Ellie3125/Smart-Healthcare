using System.Net;
using IdentityPatients.Contracts;
using Shared.Abstractions;

namespace IdentityPatients.Application.Auth;

public sealed class EmailVerificationRequestedHandler(IUnitOfWork unitOfWork, IProcessedEventStore processed,
    IDbClock clock, IEmailSender sender) : IIntegrationEventHandler<EmailVerificationRequestedEvent>
{
    public Task HandleAsync(EmailVerificationRequestedEvent e, CancellationToken ct) =>
        unitOfWork.ExecuteAsync(async token =>
        {
            if (!await processed.TryMarkAsync(e.EventId, nameof(EmailVerificationRequestedHandler), token)
                || e.ExpiresAtUtc <= await clock.GetUtcNowAsync(token))
                return;

            var url = WebUtility.HtmlEncode(e.VerificationUrl);
            var html = $"""
                <p>Xin chào {WebUtility.HtmlEncode(e.UserName)},</p>
                <p>Vui lòng xác nhận địa chỉ email cho tài khoản bệnh nhân Smart Healthcare. Liên kết có hiệu lực 24 giờ kể từ khi yêu cầu.</p>
                <p><a href="{url}" style="background:#006a41;color:white;padding:10px 16px;border-radius:6px">Xác nhận email</a></p>
                <p>Bạn cũng có thể sao chép liên kết này vào trình duyệt:</p><p>{url}</p>
                """;
            await sender.SendAsync(new EmailMessage(e.Email, "Xác nhận email Smart Healthcare",
                $"Xin chào {e.UserName}, hãy xác nhận email trong vòng 24 giờ: {e.VerificationUrl}", html), token);
        }, ct);
}
