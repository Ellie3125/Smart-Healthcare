import type { UserProfile } from '../../types/auth';

const TOKEN_KEY = 'token';
const USER_KEY = 'user';
const LOGIN_AT_KEY = 'shc_staff_login_at';
export const STAFF_LOGOUT_AT_KEY = 'shc_staff_logout_at';

function parseTimestamp(raw: string | null): number | null {
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function getStaffToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function getStaffUser(): UserProfile | null {
  const saved = sessionStorage.getItem(USER_KEY);
  if (!saved) return null;
  try {
    return JSON.parse(saved) as UserProfile;
  } catch {
    sessionStorage.removeItem(USER_KEY);
    return null;
  }
}

export function getStaffLoginAt(): number | null {
  return parseTimestamp(sessionStorage.getItem(LOGIN_AT_KEY));
}

export function getStaffLogoutAt(): number | null {
  return parseTimestamp(localStorage.getItem(STAFF_LOGOUT_AT_KEY));
}

export function setStaffSession(token: string, user: UserProfile): void {
  const lastLogoutAt = getStaffLogoutAt();
  const now = Date.now();
  // Ensure a fresh login after logout in the same millisecond is strictly newer than logoutAt.
  const loginAt = lastLogoutAt !== null && now <= lastLogoutAt ? lastLogoutAt + 1 : now;
  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  sessionStorage.setItem(LOGIN_AT_KEY, String(loginAt));
}

export function setStaffUser(user: UserProfile): void {
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearStaffSession(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
  sessionStorage.removeItem(LOGIN_AT_KEY);
}

export function clearLegacyStaffAuth(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}

export function broadcastStaffLogout(): void {
  const prev = getStaffLogoutAt();
  const now = Date.now();
  const logoutAt = prev !== null && now <= prev ? prev + 1 : now;
  localStorage.setItem(STAFF_LOGOUT_AT_KEY, String(logoutAt));
}

export function isStaffSessionInvalidatedByLogout(): boolean {
  const logoutAt = getStaffLogoutAt();
  if (logoutAt === null) return false;
  const loginAt = getStaffLoginAt();
  return loginAt === null || logoutAt >= loginAt;
}

export function isStaffLogoutStorageEvent(event: StorageEvent): boolean {
  if (event.storageArea && event.storageArea !== localStorage) return false;
  return event.key === STAFF_LOGOUT_AT_KEY && parseTimestamp(event.newValue) !== null;
}
