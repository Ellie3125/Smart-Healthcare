namespace Shared.Infrastructure.Email;

public sealed class EmailOptions
{
    public const string Section = "Email";
    public bool Enabled { get; set; }
    public string SmtpHost { get; set; } = "smtp.gmail.com";
    public int SmtpPort { get; set; } = 587;
    public bool UseSsl { get; set; }
    public string Username { get; set; } = "";
    public string Password { get; set; } = "";
    public string FromAddress { get; set; } = "";
    public string FromName { get; set; } = "Smart Healthcare";
    public string FrontendBaseUrl { get; set; } = "http://localhost:3000";
}
