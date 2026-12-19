import type { UserProfile } from '../../types/auth';

const TOKEN_KEY = 'token';
const USER_KEY = 'user';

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

export function setStaffSession(token: string, user: UserProfile): void {
  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function setStaffUser(user: UserProfile): void {
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearStaffSession(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
}

export function clearLegacyStaffAuth(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}
