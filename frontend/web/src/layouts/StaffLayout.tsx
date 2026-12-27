import React, { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { LogOut, Menu, X } from 'lucide-react';
import { apiClient } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { createStaffRealtimeConnection } from '../shared/lib/signalr';
import { getStaffToken } from '../shared/lib/authStorage';
import { onRoomSessionReplaced } from '../shared/lib/http';
import { BrandLogo, useToast } from '../shared/ui';
import { ROLE_MENUS } from './menus';

const sidebarBackgroundModules = import.meta.glob('../background/*.{png,jpg,jpeg,webp,avif,svg}', {
  eager: true,
  import: 'default',
}) as Record<string, string>;

const sidebarBackgroundUrl = Object.entries(sidebarBackgroundModules)
  .sort(([a], [b]) => a.localeCompare(b))
  .map(([, url]) => url)[0];

function getRoleDisplayName(role: string): string {
  switch (role) {
    case 'Receptionist':
      return 'Tiếp tân';
    case 'Nurse':
      return 'Điều dưỡng';
    case 'Doctor':
      return 'Bác sĩ';
    case 'RoomAccount':
      return 'Phòng CLS';
    case 'Admin':
      return 'Quản trị viên';
    default:
      return role || 'Nhân viên y tế';
  }
}

export const StaffLayout: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { pushToast } = useToast();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const menus = user?.role ? ROLE_MENUS[user.role] ?? [] : [];

  useEffect(() => {
    const unsubHttp = onRoomSessionReplaced(() => {
      navigate('/session-replaced', { replace: true });
    });

    const conn = createStaffRealtimeConnection(
      '/hubs/staff',
      getStaffToken,
      ['NotificationReceived', 'QueueUpdated', 'SessionReplaced', 'AppointmentsUpdated'],
      {
        onReconnected: () => {
          queryClient.invalidateQueries({ queryKey: ['staff'] });
          queryClient.invalidateQueries({ queryKey: ['reception'] });
        },
        onEvent: (eventName, payload) => {
          if (eventName === 'SessionReplaced') {
            navigate('/session-replaced', { replace: true });
            return;
          }
          if (eventName === 'NotificationReceived') {
            const msg =
              typeof payload === 'object' && payload !== null && 'title' in payload
                ? String((payload as { title?: string }).title)
                : 'Có thông báo mới';
            pushToast(msg, 'info');
          } else if (eventName === 'QueueUpdated') {
            queryClient.invalidateQueries({ queryKey: ['staff'] });
          } else if (eventName === 'AppointmentsUpdated') {
            // Lịch vừa xác nhận/hủy ở Worker: màn check-in tiếp tân tải lại, không cần F5.
            queryClient.invalidateQueries({ queryKey: ['reception'] });
          }
        },
      },
    );
    conn.start();
    return () => {
      unsubHttp();
      conn.stop();
    };
  }, [navigate, pushToast, queryClient]);

  const handleLogout = async () => {
    if (user?.role === 'RoomAccount') {
      try {
        await apiClient.post('/auth/room/logout');
      } catch {
        // Bỏ qua lỗi mạng khi đóng phiên phía server để luôn xóa phiên client sạch sẽ
      }
    }
    logout();
    navigate('/login');
  };

  const roleDisplay = getRoleDisplayName(user?.role ?? '');

  // Group menu items in definition order
  const groups: { title?: string; items: typeof menus }[] = [];
  for (const item of menus) {
    const lastGroup = groups[groups.length - 1];
    if (!lastGroup || lastGroup.title !== item.group) {
      groups.push({ title: item.group, items: [item] });
    } else {
      lastGroup.items.push(item);
    }
  }

  const sidebarContent = (
    <div className="flex h-full flex-col justify-between py-4">
      <div className="flex flex-col gap-4 min-h-0 flex-1">
        {/* Brand */}
        <div className="px-4 flex items-center justify-between gap-2.5 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <BrandLogo size="md" />
            <div className="flex flex-col min-w-0">
              <span className="font-headline-sm text-headline-sm text-on-surface truncate leading-tight">
                Smart Healthcare
              </span>
              <span className="text-xs text-on-surface-variant truncate">{roleDisplay}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setSidebarOpen(false)}
            aria-label="Đóng thanh điều hướng"
            className="lg:hidden rounded-lg p-1.5 text-on-surface-variant hover:bg-surface-container"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Navigation links */}
        <nav aria-label="Điều hướng phân hệ nhân viên" className="flex-1 overflow-y-auto px-3 space-y-4">
          {groups.map((grp, gIdx) => (
            <div key={grp.title ?? gIdx} className="space-y-1">
              {grp.title ? (
                <div
                  className={`px-2.5 pt-1 text-[11px] font-semibold uppercase tracking-wider ${
                    sidebarBackgroundUrl ? 'text-on-surface/80' : 'text-on-surface-variant'
                  }`}
                >
                  {grp.title}
                </div>
              ) : null}
              {grp.items.map((item) => (
                <NavLink
                  key={item.path}
                  to={item.path}
                  end={item.end}
                  onClick={() => setSidebarOpen(false)}
                  className={({ isActive }) =>
                    `flex items-center gap-2.5 px-3 py-2 rounded-xl text-sm transition-colors ${
                      isActive
                        ? 'bg-primary-container text-on-primary-container font-semibold shadow-sm'
                        : sidebarBackgroundUrl
                          ? 'text-on-surface font-medium hover:bg-white/60'
                          : 'text-on-surface-variant font-medium hover:bg-surface-container hover:text-on-surface'
                    }`
                  }
                >
                  <span className="material-symbols-outlined text-[20px] shrink-0">{item.icon}</span>
                  <span className="truncate">{item.title}</span>
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
      </div>
    </div>
  );

  const sidebarStyle: React.CSSProperties | undefined = sidebarBackgroundUrl
    ? {
        backgroundImage: `url(${sidebarBackgroundUrl})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      }
    : undefined;

  return (
      <div className="min-h-screen bg-surface font-body-md text-on-surface flex">
        {/* Desktop Fixed Sidebar */}
        <aside
          style={sidebarStyle}
          className="hidden lg:flex lg:fixed lg:left-0 lg:top-0 lg:h-screen lg:w-72 bg-surface-container-low z-40 flex-col shadow-[1px_0_8px_rgba(0,0,0,0.04)]"
        >
          {sidebarContent}
        </aside>

        {/* Mobile Slide-Over Sidebar */}
        {sidebarOpen ? (
          <div className="lg:hidden fixed inset-0 z-50 flex">
            <div className="fixed inset-0 bg-black/35" onClick={() => setSidebarOpen(false)} aria-hidden="true" />
            <aside
              style={sidebarStyle}
              className="relative w-72 max-w-[85vw] bg-surface-container-low h-full z-10 shadow-2xl"
            >
              {sidebarContent}
            </aside>
          </div>
        ) : null}

        {/* Content Column */}
        <div className="flex-1 flex flex-col min-w-0 lg:pl-72">
          {/* Translucent Header */}
          <header className="sticky top-0 h-16 bg-surface-container-lowest/90 backdrop-blur-xl shadow-[0_1px_8px_rgba(0,0,0,0.04)] z-30 flex items-center justify-between px-4 lg:px-6 gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => setSidebarOpen(true)}
                aria-label="Mở menu phân hệ"
                className="lg:hidden inline-flex h-9 w-9 items-center justify-center rounded-xl bg-surface-container-low text-on-surface hover:bg-surface-container"
              >
                <Menu className="h-5 w-5" />
              </button>

              <div className="hidden sm:inline-flex items-center gap-1.5 bg-surface-container-high px-3 py-1.5 rounded-lg text-xs font-medium text-on-surface">
                <span className="material-symbols-outlined text-primary text-[16px]">room</span>
                <span>Khu vận hành: {roleDisplay}</span>
              </div>
            </div>

            <div className="flex items-center gap-2 sm:gap-3 shrink-0">
              <div className="hidden sm:flex items-center gap-2 pl-2 border-l border-surface-container-high">
                <div className="flex flex-col text-right leading-tight">
                  <span className="text-sm font-semibold text-on-surface truncate max-w-[140px]">
                    {user?.userName ?? 'Nhân viên'}
                  </span>
                  <span className="text-[11px] text-primary font-medium">{roleDisplay}</span>
                </div>
                <div className="w-8 h-8 rounded-full bg-primary flex items-center justify-center text-on-primary shrink-0">
                  <span className="material-symbols-outlined text-[18px]">person</span>
                </div>
              </div>

              <button
                type="button"
                onClick={handleLogout}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-surface-container-low px-3 text-sm font-medium text-tertiary hover:bg-error-container hover:text-[#93000a] transition-colors focus:outline-none focus:ring-2 focus:ring-tertiary/20"
                title="Đăng xuất / Giao ca"
              >
                <LogOut className="h-4 w-4 shrink-0" aria-hidden="true" />
                <span className="hidden sm:inline">Giao ca</span>
              </button>
            </div>
          </header>

          {/* Main Workspace */}
          <main className="flex-1 w-full px-4 sm:px-6 py-5 sm:py-6">
            <Outlet />
          </main>
        </div>
      </div>
  );
};
