// When to send the weekly "ready to shop?" message. NUDGE in .env:
//   NUDGE=sun 10:00   (default)   NUDGE=sat 18:30   NUDGE=off
// It goes out once, at that time (London time) or up to 3 hours later if the
// phone was off or offline then.

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const LATE_MINUTES = 180;

export function parseNudge(setting = 'sun 10:00') {
  const s = String(setting ?? '').trim().toLowerCase() || 'sun 10:00';
  if (/^(off|no|none|0|false)$/.test(s)) return null;
  const m = s.match(/^([a-z]{3})[a-z]*\s+(\d{1,2})(?::(\d{2}))?$/);
  if (!m || !DAYS.includes(m[1])) return { day: 0, minutes: 600 };
  return { day: DAYS.indexOf(m[1]), minutes: Math.min(23, Number(m[2])) * 60 + Math.min(59, Number(m[3] || 0)) };
}

/** London date ("2026-12-13") if a nudge should go now and hasn't yet, else null. */
export function nudgeDue(cfg, now, last) {
  if (!cfg) return null;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(now).map((p) => [p.type, p.value]),
  );
  const day = DAYS.indexOf(parts.weekday.slice(0, 3).toLowerCase());
  const minutes = Number(parts.hour) * 60 + Number(parts.minute);
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  if (day !== cfg.day || minutes < cfg.minutes || minutes >= cfg.minutes + LATE_MINUTES) return null;
  return last === date ? null : date;
}
