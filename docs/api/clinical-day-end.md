# Clinical — đóng lượt khám bỏ dở cuối ngày

- contract_version: **v0.1 Draft**, 08/12/2026. Luật nghiệp vụ được trưởng nhóm duyệt 08/12/2026.
- In-process qua `IClinicalModule`, chỉ Worker gọi; không thêm HTTP endpoint hay quyền truy cập bệnh án.
- Scheduling giữ quyền ghi QueueTicket; Clinical giữ quyền ghi Encounter. Không truy vấn hoặc FK chéo schema.

`FindUnfinishedEncounterIdsBeforeAsync(DateTime cutoffUtc, CancellationToken)` trả ID của Encounter có `CheckedInAtUtc < cutoffUtc`, chưa Completed/Abandoned, gồm cả lượt không có vé. `cutoffUtc` phải là UTC, nếu không ném ClinicalException/InvalidRequest. Không trả nội dung bệnh án.

`AbandonEncounterAsync(Guid encounterId, CancellationToken)` chỉ được gọi trong cùng IUnitOfWork với Scheduling và sau khi caller giữ khóa bệnh nhân `scheduling:patient:<id>` và kiểm lại không còn vé hoạt động của Encounter ở bất kỳ ngày nào. ClinicalDbContext phải là participant. EncounterId rỗng ném ClinicalException/InvalidRequest; thiếu transaction ném InvalidOperationException.

Clinical khóa Encounter, đọc lại trạng thái và kiểm mốc 00:00 giờ Việt Nam từ IDbClock. Lượt cũ chưa Completed/Abandoned chuyển Abandoned, ghi CompletedAtUtc bằng giờ DB hiện tại và AuditLog với ChangeReason=EndOfServiceDay, actor hệ thống (null). Trả true khi có chuyển trạng thái; lượt không tồn tại, thuộc hôm nay/tương lai hoặc đã kết thúc trả false. Audit và mọi thay đổi vé nằm trong cùng transaction; lỗi rollback toàn bộ lượt đó.

Worker đăng ký `scheduling-stale-visit-day-end` lúc 00:10 Việt Nam (`10 17 * * *` UTC), sau job CLS 00:05. Job tính cutoff theo DB clock mỗi lần chạy, xử lý mọi ngày cũ để chạy bù; mỗi Encounter dùng scope/UoW riêng. Vé có IssuedAtUtc trước cutoff ở Waiting/Called/Deferred chuyển Cancelled, ghi CompletedAtUtc và audit, chỉ giải phóng engagement/allocation đang trỏ tới chính vé đó. Vé hôm nay/tương lai và Finished/Cancelled giữ nguyên; InProgress giữ nguyên và log warning. Không phát notification hoặc integration event mới. Chạy lặp/song song không nhân đôi thay đổi/audit; lỗi một lượt được log và bỏ qua để tiếp tục lượt sau, cancellation của job vẫn được truyền ra ngoài.

Không đổi Appointment, quota, số tiền hay quy tắc hoàn phí. SessionCompletionJob hiện chỉ đồng bộ Encounter Completed; việc đồng bộ Appointment/Session cho Abandoned cần chốt trạng thái lịch hẹn riêng, ngoài thay đổi này.
