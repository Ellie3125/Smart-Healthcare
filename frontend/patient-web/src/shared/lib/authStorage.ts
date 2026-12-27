import type { UserProfile } from '../../types/auth';

const TOKEN_KEY = 'patient_token';
const USER_KEY = 'patient_user';

export function getPatientToken(): string | null {
  return sessionStorage.getItem(TOKEN_KEY);
}

export function getPatientUser(): UserProfile | null {
  const saved = sessionStorage.getItem(USER_KEY);
  if (!saved) return null;
  try {
    return JSON.parse(saved) as UserProfile;
  } catch {
    sessionStorage.removeItem(USER_KEY);
    return null;
  }
}

export function setPatientSession(token: string, user: UserProfile): void {
  sessionStorage.setItem(TOKEN_KEY, token);
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function setPatientUser(user: UserProfile): void {
  sessionStorage.setItem(USER_KEY, JSON.stringify(user));
}

export function clearPatientSession(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  sessionStorage.removeItem(USER_KEY);
}

export function clearLegacyPatientAuth(): void {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
}
