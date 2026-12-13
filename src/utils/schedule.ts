/** Training shifts, Mon/Wed/Fri, in Khujand time (UTC+5). */
export const SHIFTS = [
  { from: 16 * 60, to: 17 * 60 + 30, time: '16:00 – 17:30' },
  { from: 17 * 60 + 30, to: 19 * 60 + 30, time: '17:30 – 19:30' },
  { from: 19 * 60 + 30, to: 21 * 60, time: '19:30 – 21:00' },
];
const TRAINING_DAYS = [1, 3, 5]; // Mon, Wed, Fri

/** Which shift is running now, or which is next today (null outside training days/hours). */
export function liveShift(now = new Date()): { index: number; state: 'now' | 'next' } | null {
  const khujand = new Date(now.getTime() + (now.getTimezoneOffset() + 5 * 60) * 60_000);
  if (!TRAINING_DAYS.includes(khujand.getDay())) return null;
  const minutes = khujand.getHours() * 60 + khujand.getMinutes();
  const running = SHIFTS.findIndex((s) => minutes >= s.from && minutes < s.to);
  if (running >= 0) return { index: running, state: 'now' };
  const next = SHIFTS.findIndex((s) => minutes < s.from);
  return next >= 0 ? { index: next, state: 'next' } : null;
}
