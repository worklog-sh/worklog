const HOUR_MS = 60 * 60 * 1000;

/** `2026-12-07T14:02:31.000Z` → `2026-12-07 14:02Z`. */
export const formatTimestamp = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)}Z`;

/** Compact age from the injected clock: `<1h`, `Nh` under 48 hours, otherwise `Nd`. */
export const formatAge = (iso: string, now: Date): string => {
  const hours = (now.getTime() - Date.parse(iso)) / HOUR_MS;
  if (!(hours >= 1)) {
    return '<1h';
  }
  return hours < 48 ? `${Math.floor(hours)}h` : `${Math.floor(hours / 24)}d`;
};

export const shortId = (id: string): string => id.slice(0, 8);

export const assertValidDate = (now: Date): void => {
  if (!Number.isFinite(now.getTime())) {
    throw new RangeError('The reference time must be a valid date.');
  }
};
