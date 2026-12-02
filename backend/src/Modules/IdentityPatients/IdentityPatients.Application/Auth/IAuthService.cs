using IdentityPatients.Application.Common;

namespace IdentityPatients.Application.Auth;

public sealed record LoginRequest(string UserName, string Password, string? DeviceId = null, string? DeviceIpAddress = null);

public sealed record LoginResponse(
    string AccessToken,
    string Role,
    string UserName,
    Guid UserId,
    Guid? DoctorId,
    Guid? RoomId);

public sealed record CurrentUserDto(
    Guid UserId,
    string UserName,
    string Role,
    Guid? DoctorId,
    Guid? RoomId);

public sealed class AuthResult
{
    public bool IsSuccess { get; private init; }
    public LoginResponse? Response { get; private init; }
    public int StatusCode { get; private init; }
    public string? ErrorTitle { get; private init; }
    public string? ErrorDetail { get; private init; }
    public string? ErrorCode { get; private init; }

    public static AuthResult Success(LoginResponse response) =>
        new() { IsSuccess = true, Response = response, StatusCode = 200 };

    public static AuthResult Failure(int statusCode, string title, string detail, string code) =>
        new() { IsSuccess = false, StatusCode = statusCode, ErrorTitle = title, ErrorDetail = detail, ErrorCode = code };
}

public sealed record RegisterPatientProfileRequest(
    string FullName,
    DateOnly DateOfBirth,
    string Gender,
    string? NationalId,
    string PhoneNumber,
    string Address);

public sealed record RegisterPatientRequest(
    string UserName,
    string? Email,
    string? PhoneNumber,
    string Password,
    bool CreateSelfProfile = false,
    RegisterPatientProfileRequest? SelfProfile = null);

public sealed record PatientRegistrationResponse(string? AccessToken, string Role, string UserName, Guid UserId,
    bool RequiresEmailVerification, string? Email, Guid? DoctorId = null, Guid? RoomId = null);

public sealed record VerifyEmailRequest(string? Token);
public sealed record ResendVerificationRequest(string? Email);

public interface IAuthService
{
    Task<AuthResult> LoginStaffAsync(LoginRequest request, CancellationToken ct = default);
    Task<AuthResult> LoginPatientAsync(LoginRequest request, CancellationToken ct = default);
    Task<ServiceResult> VerifyEmailAsync(string? token, CancellationToken ct = default);
    Task ResendVerificationAsync(string? email, CancellationToken ct = default);
    Task<ServiceResult<PatientRegistrationResponse>> RegisterPatientAsync(RegisterPatientRequest request, CancellationToken ct = default);
    Task<IdentityPatients.Application.Common.ServiceResult> LogoutRoomAsync(Guid userId, string? rawSessionToken, CancellationToken ct = default);
}

