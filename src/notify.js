// Tips uit zichzelf: elke minuut kijken wie er aan de beurt is. Werkt alleen zolang de server draait.
// Op het ingestelde moment kijkt de bot wat er nieuw is op je diensten en in de bios; past er niets echt goed, dan stuurt hij niets.
import { TG_TOKEN, TIP_TIMEZONE } from './config.js';
import * as db from './db.js';
import { sendTip } from './bot.js';

const WEEKLY = { weekday: 'Fri', hour: 17 }, DAILY_HOUR = 19;
const parts = (date) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TIP_TIMEZONE, weekday: 'short', hour: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' })
  .formatToParts(date).map((p) => [p.type, p.value]));
const dayKey = (p) => `${p.year}-${p.month}-${p.day}`;

/** Is deze gebruiker nu aan de beurt? Eén tip per dag (dagelijks) of per vrijdag (wekelijks), vanaf het ingestelde uur tot 22:00. */
export function isDue(user, now = new Date()) {
  const mode = db.getNotify(user);
  if (mode === 'off' || !user.telegram_chat_id) return false;
  const p = parts(now), hour = Number(p.hour);
  if (hour >= 22) return false;
  if (mode === 'weekly' ? p.weekday !== WEEKLY.weekday || hour < WEEKLY.hour : hour < DAILY_HOUR) return false;
  return !user.last_tip_at || dayKey(parts(new Date(user.last_tip_at))) !== dayKey(p);
}

const busy = new Set();
export async function tick(now = new Date()) {
  for (const user of db.telegramUsers()) {
    if (busy.has(user.id) || !isDue(user, now)) continue;
    busy.add(user.id);
    db.touchLastTip(user.id); // eerst vastleggen: bij een fout niet elke minuut opnieuw proberen
    sendTip(user, { scheduled: true }).catch((err) => console.error(`tip voor gebruiker ${user.id} mislukt:`, err.message)).finally(() => busy.delete(user.id));
  }
}
export function startScheduler() {
  if (!TG_TOKEN) return null;
  const timer = setInterval(() => tick().catch((err) => console.error('planner:', err.message)), 60e3);
  timer.unref();
  return timer;
}
