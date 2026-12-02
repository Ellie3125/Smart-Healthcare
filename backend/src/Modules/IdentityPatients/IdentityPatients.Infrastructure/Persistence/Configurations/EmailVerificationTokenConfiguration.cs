using IdentityPatients.Domain.Entities;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;

namespace IdentityPatients.Infrastructure.Persistence.Configurations;

internal sealed class EmailVerificationTokenConfiguration : IEntityTypeConfiguration<EmailVerificationToken>
{
    public void Configure(EntityTypeBuilder<EmailVerificationToken> builder)
    {
        builder.ToTable("EmailVerificationToken");
        builder.Property(t => t.Email).HasMaxLength(256);
        builder.Property(t => t.TokenHash).HasColumnType("binary(32)");
        builder.HasIndex(t => t.TokenHash).IsUnique();
        builder.HasIndex(t => new { t.AppUserId, t.CreatedAtUtc });
        builder.HasOne<AppUser>().WithMany().HasForeignKey(t => t.AppUserId).OnDelete(DeleteBehavior.Cascade);
    }
}
