using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Scheduling.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddServiceStationAwaitingCall : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "AwaitingCallByUserId",
                schema: "scheduling",
                table: "ServiceStation",
                type: "uniqueidentifier",
                nullable: true);

            migrationBuilder.AddColumn<DateTime>(
                name: "AwaitingCallSinceUtc",
                schema: "scheduling",
                table: "ServiceStation",
                type: "datetime2",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "AwaitingCallByUserId",
                schema: "scheduling",
                table: "ServiceStation");

            migrationBuilder.DropColumn(
                name: "AwaitingCallSinceUtc",
                schema: "scheduling",
                table: "ServiceStation");
        }
    }
}
