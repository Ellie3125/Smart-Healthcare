using Xunit;

namespace IdentityPatients.Tests;

// Test Identity khóa phạm vi (UPDLOCK, HOLDLOCK) trên cùng bảng: chạy tuần tự với nhau, song song với test module khác.
[CollectionDefinition(Name)]
public sealed class IdentityDatabaseCollection
{
    public const string Name = "IdentityDatabase";
}
