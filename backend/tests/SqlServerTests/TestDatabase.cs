using System.Data;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Xunit;

namespace SqlServerTests;

// DB test: SmartHealthcare_Test của trưởng nhóm (giữ dữ liệu), mỗi agent một DB riêng xóa sạch dữ liệu đầu mỗi lần chạy.
// Test dùng OpenAsync chạy trong transaction bị rollback; test mở kết nối riêng thì commit thật và tự dọn.
public sealed class TestDatabase : IAsyncDisposable
{
    public const string DatabaseName = "SmartHealthcare_Test";
    public const string ClaudeDatabaseName = "SmartHealthcare_Test_Claude";
    public const string CodexDatabaseName = "SmartHealthcare_Test_Codex";
    // Giai đoạn 2 (QA-06): DB trong SQL container của stack tạm, tạo mới mỗi lần chạy nên không cần reset.
    public const string DockerDatabaseName = "SmartHealthcare_Test_Docker";
    public const string DatabaseOverrideVariable = "SMARTHEALTHCARE_TEST_DB";
    public const int CheckViolation = 547;
    public const int UniqueIndexViolation = 2601;

    private static readonly string? ConfiguredConnectionString =
        Environment.GetEnvironmentVariable("ConnectionStrings__SmartHealthcareTest")
        ?? new ConfigurationBuilder().AddUserSecrets<TestDatabase>(optional: true).Build().GetConnectionString("SmartHealthcareTest");

    private static readonly Lazy<string?> ConnectionString = new(PrepareConnectionString);
    // Giữ mở suốt tiến trình: applock Shared báo "đang có tiến trình test dùng DB này", chặn tiến trình khác reset giữa chừng.
    internal static SqlConnection? RunLock { get; private set; }

    private readonly SqlConnection _connection;
    private readonly SqlTransaction _transaction;

    private TestDatabase(SqlConnection connection, SqlTransaction transaction) =>
        (_connection, _transaction) = (connection, transaction);

    /// <summary>Connection string tới DB test; bỏ qua test khi chưa đặt, báo lỗi khi trỏ sang DB khác.</summary>
    public static string RequiredConnectionString()
    {
        Assert.SkipWhen(string.IsNullOrWhiteSpace(ConfiguredConnectionString), "Chưa đặt ConnectionStrings:SmartHealthcareTest (user-secrets của project test)");
        return ConnectionString.Value!;
    }

    /// <summary>Tên DB theo người chạy: biến SMARTHEALTHCARE_TEST_DB, rồi Claude Code (CLAUDECODE=1), rồi DB trong chuỗi kết nối.</summary>
    public static string SelectDatabase(string? overrideName, string? claudeCode, string configuredName) =>
        !string.IsNullOrWhiteSpace(overrideName) ? overrideName.Trim()
        : claudeCode == "1" ? ClaudeDatabaseName
        : configuredName;

    public static bool ResetsOnEachRun(string name) => name is ClaudeDatabaseName or CodexDatabaseName;

    public static void EnsureTestDatabase(string name)
    {
        // Chặn chạy nhầm lên DB khác, nhất là DB SmartHealthcare.
        if (name is not (DatabaseName or ClaudeDatabaseName or CodexDatabaseName or DockerDatabaseName))
            throw new InvalidOperationException($"Chỉ được chạy SQL test trên {DatabaseName}, {ClaudeDatabaseName}, {CodexDatabaseName} hoặc {DockerDatabaseName}.");
    }

    private static string? PrepareConnectionString()
    {
        if (string.IsNullOrWhiteSpace(ConfiguredConnectionString))
            return null;
        var builder = new SqlConnectionStringBuilder(ConfiguredConnectionString);
        builder.InitialCatalog = SelectDatabase(Environment.GetEnvironmentVariable(DatabaseOverrideVariable),
            Environment.GetEnvironmentVariable("CLAUDECODE"), builder.InitialCatalog);
        EnsureTestDatabase(builder.InitialCatalog);
        if (ResetsOnEachRun(builder.InitialCatalog))
            ResetIfAloneAndHoldRunLock(builder.ConnectionString);
        return builder.ConnectionString;
    }

    // Lần chạy đầu tiên trên DB của agent xóa sạch dữ liệu, giữ bảng và lịch sử migration (migration không chèn dữ liệu).
    // Đang có tiến trình khác giữ applock Shared thì không reset, chỉ dùng chung.
    private static void ResetIfAloneAndHoldRunLock(string connectionString)
    {
        var connection = new SqlConnection(connectionString);
        connection.Open();
        if (GetAppLock(connection, "Exclusive", timeoutMs: 0))
        {
            using (var wipe = new SqlCommand(WipeSql, connection) { CommandTimeout = 300 })
                wipe.ExecuteNonQuery();
            ReleaseAppLock(connection);
        }
        if (!GetAppLock(connection, "Shared", timeoutMs: 300_000))
            throw new InvalidOperationException("Không lấy được khóa chạy test trên DB test sau 5 phút.");
        RunLock = connection;
    }

    private static bool GetAppLock(SqlConnection connection, string mode, int timeoutMs)
    {
        using var command = new SqlCommand("sp_getapplock", connection) { CommandType = CommandType.StoredProcedure, CommandTimeout = 0 };
        command.Parameters.AddWithValue("@Resource", "SmartHealthcare.TestRun");
        command.Parameters.AddWithValue("@LockMode", mode);
        command.Parameters.AddWithValue("@LockOwner", "Session");
        command.Parameters.AddWithValue("@LockTimeout", timeoutMs);
        var result = command.Parameters.Add("@Result", SqlDbType.Int);
        result.Direction = ParameterDirection.ReturnValue;
        command.ExecuteNonQuery();
        return (int)result.Value >= 0;
    }

    private static void ReleaseAppLock(SqlConnection connection)
    {
        using var command = new SqlCommand("sp_releaseapplock", connection) { CommandType = CommandType.StoredProcedure };
        command.Parameters.AddWithValue("@Resource", "SmartHealthcare.TestRun");
        command.Parameters.AddWithValue("@LockOwner", "Session");
        command.ExecuteNonQuery();
    }

    private const string WipeSql = """
        DECLARE @sql nvarchar(max) = N'';
        SELECT @sql += N'ALTER TABLE ' + QUOTENAME(s.name) + N'.' + QUOTENAME(t.name) + N' NOCHECK CONSTRAINT ALL;'
        FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id;
        SELECT @sql += N'DELETE FROM ' + QUOTENAME(s.name) + N'.' + QUOTENAME(t.name) + N';'
        FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id WHERE t.name <> N'__EFMigrationsHistory';
        SELECT @sql += N'ALTER TABLE ' + QUOTENAME(s.name) + N'.' + QUOTENAME(t.name) + N' WITH CHECK CHECK CONSTRAINT ALL;'
        FROM sys.tables t JOIN sys.schemas s ON s.schema_id = t.schema_id;
        EXEC sys.sp_executesql @sql;
        """;

    public static async Task<TestDatabase> OpenAsync()
    {
        var connection = new SqlConnection(RequiredConnectionString());
        await connection.OpenAsync(TestContext.Current.CancellationToken);
        try
        {
            EnsureTestDatabase(connection.Database);
        }
        catch
        {
            await connection.DisposeAsync();
            throw;
        }

        return new TestDatabase(connection, (SqlTransaction)await connection.BeginTransactionAsync(TestContext.Current.CancellationToken));
    }

    /// <summary>Chèn một dòng; cột NOT NULL không truyền vào được điền giá trị mặc định theo kiểu. Trả về Id.</summary>
    public async Task<Guid> InsertAsync(string table, object? values = null)
    {
        var row = (values?.GetType().GetProperties() ?? []).ToDictionary(p => p.Name, p => p.GetValue(values));
        foreach (var (column, type) in await RequiredColumnsAsync(table))
        {
            if (!row.ContainsKey(column)) row[column] = DefaultValue(column, type);
        }

        await using var command = Command(
            $"INSERT INTO {string.Join(".", table.Split('.').Select(part => $"[{part}]"))} ({string.Join(", ", row.Keys.Select(k => $"[{k}]"))}) VALUES ({string.Join(", ", row.Keys.Select(k => $"@{k}"))})");
        foreach (var (column, value) in row)
        {
            command.Parameters.AddWithValue($"@{column}", value ?? DBNull.Value);
        }

        await command.ExecuteNonQueryAsync(TestContext.Current.CancellationToken);
        return row.TryGetValue("Id", out var id) && id is Guid guid ? guid : Guid.Empty;
    }

    /// <summary>Lệnh phải bị SQL Server từ chối với đúng mã lỗi.</summary>
    public async Task RejectsAsync(int errorNumber, string table, object values)
    {
        var error = await Assert.ThrowsAsync<SqlException>(() => InsertAsync(table, values));
        Assert.Equal(errorNumber, error.Number);
    }

    public async Task<List<string>> QueryAsync(string sql)
    {
        await using var command = Command(sql);
        await using var reader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
        var rows = new List<string>();
        while (await reader.ReadAsync(TestContext.Current.CancellationToken))
        {
            rows.Add(string.Join("|", Enumerable.Range(0, reader.FieldCount).Select(reader.GetValue)));
        }

        return rows;
    }

    /// <summary>
    /// DbContext dùng chung kết nối và transaction của test, nên dữ liệu EF ghi cũng bị rollback khi dispose.
    /// </summary>
    public TContext CreateContext<TContext>(Func<DbContextOptions<TContext>, TContext> create) where TContext : DbContext
    {
        var context = create(new DbContextOptionsBuilder<TContext>().UseSqlServer(_connection).Options);
        context.Database.UseTransaction(_transaction);
        return context;
    }

    public async ValueTask DisposeAsync()
    {
        await _transaction.RollbackAsync();
        await _connection.DisposeAsync();
    }

    private SqlCommand Command(string sql) => new(sql, _connection, _transaction);

    private async Task<List<(string Column, string Type)>> RequiredColumnsAsync(string table)
    {
        await using var command = Command("""
            SELECT c.name, t.name
            FROM sys.columns c JOIN sys.types t ON t.user_type_id = c.user_type_id
            WHERE c.object_id = OBJECT_ID(@table) AND c.is_nullable = 0 AND c.is_computed = 0 AND t.name <> 'timestamp'
            """);
        command.Parameters.Add("@table", SqlDbType.NVarChar, 256).Value = table;
        await using var reader = await command.ExecuteReaderAsync(TestContext.Current.CancellationToken);
        var columns = new List<(string, string)>();
        while (await reader.ReadAsync(TestContext.Current.CancellationToken))
        {
            columns.Add((reader.GetString(0), reader.GetString(1)));
        }

        Assert.True(columns.Count > 0, $"Không tìm thấy bảng {table}");
        return columns;
    }

    // Chuỗi ngẫu nhiên 12 ký tự: vừa mọi cột (ngắn nhất nvarchar(32)) và không đụng unique key.
    private static object DefaultValue(string column, string type) => type switch
    {
        "uniqueidentifier" => Guid.NewGuid(),
        "nvarchar" => Guid.NewGuid().ToString("N")[..12],
        "int" or "bigint" or "smallint" or "tinyint" => 0,
        "decimal" => 0m,
        "bit" => false,
        "datetime2" => DateTime.UtcNow,
        "date" => DateOnly.FromDateTime(DateTime.UtcNow).ToDateTime(TimeOnly.MinValue),
        _ => throw new NotSupportedException($"Chưa có giá trị mặc định cho cột {column} kiểu {type}"),
    };
}
