import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, LogIn } from 'lucide-react';
import { Button, Card } from '../../shared/ui';
import { clearStaffSession } from '../../shared/lib/authStorage';

/**
 * S04(b) — Phiên RoomAccount bị đá/thay thế bởi đăng nhập trên thiết bị khác.
 * Tự động xóa token cục bộ để tránh gửi request lỗi liên hoàn.
 */
export const SessionReplacedPage: React.FC = () => {
  useEffect(() => {
    clearStaffSession();
  }, []);

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface p-4">
      <div className="w-full max-w-md">
        <Card className="p-8">
          <div className="flex flex-col items-center gap-3 text-center">
            <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-error-container text-error" aria-hidden="true">
              <AlertTriangle className="h-8 w-8" />
            </div>
            <h1 className="font-headline-sm text-xl font-extrabold tracking-tight text-on-surface">
              Phiên phòng máy đã bị thay thế
            </h1>
            <p className="text-sm leading-relaxed text-on-surface-variant">
              Tài khoản phòng này vừa được đăng nhập tại một thiết bị khác (mỗi phòng chỉ duy trì một phiên hoạt động). Phiên hiện tại đã đăng xuất an toàn để bảo vệ dữ liệu bệnh nhân.
            </p>
            <Link to="/login" className="mt-2 w-full">
              <Button variant="primary" className="w-full" leftIcon={<LogIn className="h-4 w-4" />}>
                Đăng nhập lại
              </Button>
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
};
