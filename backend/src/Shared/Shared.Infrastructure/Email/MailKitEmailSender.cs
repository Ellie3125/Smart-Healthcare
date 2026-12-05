using MailKit.Net.Smtp;
using MailKit.Security;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using MimeKit;
using Shared.Abstractions;

namespace Shared.Infrastructure.Email;

public sealed class MailKitEmailSender(IOptions<EmailOptions> options, ILogger<MailKitEmailSender> logger) : IEmailSender
{
    public async Task SendAsync(EmailMessage message, CancellationToken ct)
    {
        var settings = options.Value;
        if (!settings.Enabled)
        {
            logger.LogWarning("Email:Enabled=false. Bỏ qua gửi email xác nhận.");
            return;
        }

        var host = settings.SmtpHost.Trim();
        var username = settings.Username.Trim();
        var fromAddress = string.IsNullOrWhiteSpace(settings.FromAddress) ? username : settings.FromAddress.Trim();
        if (string.IsNullOrWhiteSpace(host) || string.IsNullOrWhiteSpace(username) ||
            string.IsNullOrWhiteSpace(settings.Password) || string.IsNullOrWhiteSpace(fromAddress))
        {
            throw new InvalidOperationException("Thiếu cấu hình Email (SmtpHost, Username, Password hoặc FromAddress) khi Email:Enabled=true.");
        }

        using var mail = new MimeMessage();
        mail.From.Add(new MailboxAddress(settings.FromName, fromAddress));
        mail.To.Add(MailboxAddress.Parse(message.To.Trim()));
        mail.Subject = message.Subject;
        mail.Body = new BodyBuilder { TextBody = message.TextBody, HtmlBody = message.HtmlBody }.ToMessageBody();

        using var smtp = new SmtpClient { Timeout = 15_000 };
        var socketOptions = settings.UseSsl || settings.SmtpPort == 465
            ? SecureSocketOptions.SslOnConnect
            : SecureSocketOptions.StartTls;

        try
        {
            await smtp.ConnectAsync(host, settings.SmtpPort, socketOptions, ct);
            await smtp.AuthenticateAsync(username, settings.Password, ct);
            await smtp.SendAsync(new SmtpSendRequest(mail), ct);
            await smtp.DisconnectAsync(true, ct);
            logger.LogInformation("Đã gửi email '{Subject}' tới {Recipient}.", message.Subject, message.To);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            logger.LogError(ex, "Gửi email tới {Recipient} qua {Host}:{Port} thất bại.", message.To, host, settings.SmtpPort);
            throw;
        }
    }
}
