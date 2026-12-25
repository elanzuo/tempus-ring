import type { StatisticsSession } from '../types/statistics-types';

function instant(timestamp: string) {
  // Parse the offset separately from the fraction to avoid millisecond truncation.
  const fraction = /\.(\d+)/.exec(timestamp);
  const whole = fraction ? timestamp.replace(fraction[0], '') : timestamp;
  return {
    // WebKit rejects lowercase z. Normalize only the parsing copy.
    seconds: Date.parse(whole.toUpperCase()) / 1000,
    nanoseconds: Number((fraction?.[1] ?? '').slice(0, 9).padEnd(9, '0')),
  };
}

/** Floor the signed interval once, keeping even a one-nanosecond reversal negative. */
export function elapsedWholeSeconds({ startTime, endTime }: StatisticsSession): number {
  const start = instant(startTime);
  const end = instant(endTime);
  const borrow = end.nanoseconds < start.nanoseconds ? 1 : 0;
  return end.seconds - start.seconds - borrow;
}
