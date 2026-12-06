using Xunit;

namespace SqlServerTests;

public sealed class TestDatabaseGuardTests
{
    [Theory]
    [InlineData("SmartHealthcare_Test")]
    [InlineData("SmartHealthcare_Test_Claude")]
    [InlineData("SmartHealthcare_Test_Codex")]
    [InlineData("SmartHealthcare_Test_Docker")]
    public void Accepts_only_the_authorized_test_databases(string name) => TestDatabase.EnsureTestDatabase(name);

    [Theory]
    [InlineData("SmartHealthcare")]
    [InlineData("master")]
    [InlineData("SmartHealthcare_Test_Prod")]
    [InlineData("SmartHealthcare_Test_Codex_Extra")]
    [InlineData("")]
    public void Rejects_non_test_databases(string name) =>
        Assert.Throws<InvalidOperationException>(() => TestDatabase.EnsureTestDatabase(name));

    [Theory]
    [InlineData("SmartHealthcare_Test_Codex", "1", "SmartHealthcare_Test_Codex")]
    [InlineData(null, "1", "SmartHealthcare_Test_Claude")]
    [InlineData("", null, "SmartHealthcare_Test")]
    [InlineData(null, "0", "SmartHealthcare_Test")]
    public void Selects_the_database_of_whoever_runs_the_tests(string? overrideName, string? claudeCode, string expected) =>
        Assert.Equal(expected, TestDatabase.SelectDatabase(overrideName, claudeCode, "SmartHealthcare_Test"));

    [Theory]
    [InlineData("SmartHealthcare_Test", false)]
    [InlineData("SmartHealthcare_Test_Claude", true)]
    [InlineData("SmartHealthcare_Test_Codex", true)]
    [InlineData("SmartHealthcare_Test_Docker", false)]
    public void Only_agent_databases_are_reset(string name, bool resets) => Assert.Equal(resets, TestDatabase.ResetsOnEachRun(name));
}
