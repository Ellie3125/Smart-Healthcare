using System.Net;
using System.Text;
using DocumentsReporting.Infrastructure.Storage;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace DocumentsReporting.Tests;

public sealed class R2ObjectStorageErrorTests
{
    private const string R2Body = "<Error><Code>AccessDenied</Code><Resource>/secret-bucket/results/key</Resource></Error>";

    private static R2ObjectStorage CreateStorage() =>
        new(new HttpClient(new StubHandler()), new R2Options
        {
            AccountId = "acc", AccessKeyId = "id", SecretAccessKey = "secret", BucketName = "secret-bucket", ServiceUrl = "https://r2.test"
        }, NullLogger<R2ObjectStorage>.Instance);

    [Fact]
    public async Task Upload_error_message_does_not_contain_R2_body()
    {
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() =>
            CreateStorage().UploadAsync("results/key", new MemoryStream(Encoding.UTF8.GetBytes("x")), "application/pdf", TestContext.Current.CancellationToken));
        Assert.DoesNotContain("secret-bucket", ex.Message);
        Assert.Contains("403", ex.Message);
    }

    [Fact]
    public async Task Download_error_message_does_not_contain_R2_body()
    {
        var ex = await Assert.ThrowsAsync<InvalidOperationException>(() => CreateStorage().DownloadAsync("results/key", TestContext.Current.CancellationToken));
        Assert.DoesNotContain("secret-bucket", ex.Message);
        Assert.Contains("403", ex.Message);
    }

    private sealed class StubHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.Forbidden) { Content = new StringContent(R2Body) });
    }
}
