/**
 * dateTime.ts — pure date/time speech, no network, no React Native imports.
 * Uses Intl.DateTimeFormat with device timezone.
 */

/** Returns "Today is Sunday, 29 November 2026." */
export function getDateSpeech(now: Date = new Date()): string {
  const dayName = new Intl.DateTimeFormat('en-IN', { weekday: 'long', timeZone: getTimezone() }).format(now);
  const day = now.getDate();
  const month = new Intl.DateTimeFormat('en-IN', { month: 'long', timeZone: getTimezone() }).format(now);
  const year = now.getFullYear();
  return `Today is ${dayName}, ${day} ${month} ${year}.`;
}

/** Returns "It is 4:45 PM." */
export function getTimeSpeech(now: Date = new Date()): string {
  const tz = getTimezone();
  // Use 12-hour format: "4:45 PM"
  const formatted = new Intl.DateTimeFormat('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZone: tz,
  }).format(now);
  return `It is ${formatted}.`;
}

function getTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}
