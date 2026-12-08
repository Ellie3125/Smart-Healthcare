import { getVNDateISO } from '../../shared/lib/datetime';
import type { PatientProfileDto } from '../../types/patient';

export const BOOKING_STEPS = [
  { id: 'patient', label: 'Người khám' },
  { id: 'specialty', label: 'Chuyên khoa' },
  { id: 'schedule', label: 'Ngày & bác sĩ' },
  { id: 'confirm', label: 'Xác nhận' },
] as const;

export function isBookableProfile(profile: Pick<PatientProfileDto, 'verificationStatus' | 'isActive'>): boolean {
  return (
    (profile.verificationStatus === 'Pending' || profile.verificationStatus === 'Verified') &&
    profile.isActive !== false
  );
}

export function isSelfRelationship(relationship?: string | null): boolean {
  if (!relationship) return false;
  const r = relationship.trim().toLowerCase();
  return r === 'self' || r === 'bản thân';
}

export function formatRelationshipLabel(relationship?: string | null): string {
  if (!relationship) return 'Người thân';
  switch (relationship) {
    case 'Self':
      return 'Bản thân';
    case 'Child':
      return 'Con';
    case 'Parent':
      return 'Cha/Mẹ';
    case 'Spouse':
      return 'Vợ/Chồng';
    case 'Other':
      return 'Người thân khác';
    default:
      return relationship;
  }
}

export function normalizeVietnamese(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase()
    .trim();
}

export function addDaysISO(baseIso: string, deltaDays: number): string {
  const date = new Date(`${baseIso}T00:00:00+07:00`);
  if (Number.isNaN(date.getTime())) return getVNDateISO();
  const next = new Date(date.getTime() + deltaDays * 24 * 60 * 60 * 1000);
  return getVNDateISO(next);
}

const WEEKDAY_SHORT = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'] as const;

function getWeekdayShortFromISO(dateIso: string): string | null {
  const datePart = dateIso.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datePart)) return null;
  const [y, m, d] = datePart.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(utc.getTime())) return null;
  return WEEKDAY_SHORT[utc.getUTCDay()] ?? null;
}

export interface DayChipOption {
  iso: string;
  topLabel: string;
  bottomLabel: string;
}

export function getNext7VNDays(baseDateIso: string = getVNDateISO()): DayChipOption[] {
  const items: DayChipOption[] = [];
  for (let i = 0; i < 7; i += 1) {
    const iso = addDaysISO(baseDateIso, i);
    const weekday = getWeekdayShortFromISO(iso) ?? '';
    const [, mm, dd] = iso.split('-');
    items.push({
      iso,
      topLabel: i === 0 ? 'Hôm nay' : i === 1 ? 'Ngày mai' : weekday,
      bottomLabel: `${dd}/${mm}`,
    });
  }
  return items;
}

export function formatCalendarBadge(iso: string): { weekday: string; day: string; monthYear: string } {
  const datePart = iso.slice(0, 10);
  const weekday = getWeekdayShortFromISO(datePart);
  if (!weekday) {
    return { weekday: '—', day: '--', monthYear: '' };
  }
  const [yyyy, mm, dd] = datePart.split('-');
  return {
    weekday,
    day: dd ?? '--',
    monthYear: `Thg ${Number(mm)}, ${yyyy}`,
  };
}
