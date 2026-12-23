// Tips uit zichzelf: elke minuut kijken wie er aan de beurt is. Werkt alleen zolang de server draait.
// Op het ingestelde moment kijkt de bot wat er nieuw is op je diensten en in de bios; past er niets echt goed, dan stuurt hij niets.
import { TG_TOKEN, TIP_TIMEZONE } from './config.js';
import * as db from './db.js';
import { sendTip, sendArrivals } from './bot.js';
import { sendGroupTips, askAfterwards } from './group.js';
import { isMember } from './auth.js';

const WEEKLY = { weekday: 'Fri', hour: 17 }, DAILY_HOUR = 19;
const parts = (date) => Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TIP_TIMEZONE, weekday: 'short', hour: '2-digit', hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit' })
  .formatToParts(date).map((p) => [p.type, p.value]));
const dayKey = (p) => `${p.year}-${p.month}-${p.day}`;

/** Is het moment daar? Eén keer per dag (dagelijks) of per vrijdag (wekelijks), vanaf het ingestelde uur tot 22:00. */
function dueAt(mode, last, now) {
  if (mode === 'off') return false;
  const p = parts(now), hour = Number(p.hour);
  if (hour >= 22) return false;
  if (mode === 'weekly' ? p.weekday !== WEEKLY.weekday || hour < WEEKLY.hour : hour < DAILY_HOUR) return false;
  return !last || dayKey(parts(new Date(last))) !== dayKey(p);
}
export const isDue = (user, now = new Date()) => !!user.telegram_chat_id && dueAt(db.getNotify(user), user.last_tip_at, now);
export const isGroupDue = (group, now = new Date()) => dueAt(db.groupNotify(group), group.last_tip_at, now);

const busy = new Set(), checked = new Map(); // checked: per persoon de laatste dag+uur waarop we keken of een verwachte film er is
/** Eén klus tegelijk per persoon of groep; een fout stopt de rest niet. */
function run(id, job) {
  if (busy.has(id)) return;
  busy.add(id);
  job().catch((err) => console.error(`bericht uit mezelf (${id}) mislukt:`, err.message)).finally(() => busy.delete(id));
}
export async function tick(now = new Date()) {
  for (const user of db.telegramUsers()) {
    if (busy.has(`p${user.id}`) || !isDue(user, now) || !isMember(user)) continue;
    db.touchLastTip(user.id); // eerst vastleggen: bij een fout niet elke minuut opnieuw proberen
    run(`p${user.id}`, () => sendTip(user, { scheduled: true }));
  }
  for (const group of db.enabledGroups()) {
    if (busy.has(`g${group.chat_id}`) || !isGroupDue(group, now)) continue;
    db.touchGroupTip(group.chat_id);
    run(`g${group.chat_id}`, () => sendGroupTips(group));
  }
  // Staat een film waar je op wachtte nu in de bios of op een dienst? Tussen de middag en 's avonds, elk uur kijken; per film één keer melden.
  const now_ = parts(now), slot = `${dayKey(now_)}-${now_.hour}`;
  if (Number(now_.hour) >= 12 && Number(now_.hour) < 22) for (const user of db.telegramUsers()) {
    if (checked.get(user.id) === slot || db.getNotify(user) === 'off' || !isMember(user)) continue;
    checked.set(user.id, slot);
    run(`a${user.id}`, () => sendArrivals(user));
  }
  // De dag na een stemming: hoe was de film? Niet 's nachts of vroeg in de ochtend.
  const hour = Number(parts(now).hour);
  if (hour >= 10 && hour < 22) for (const round of db.roundsToAsk(now.getTime())) run(`r${round.id}`, () => askAfterwards(round));
}
export function startScheduler() {
  if (!TG_TOKEN) return null;
  const timer = setInterval(() => tick().catch((err) => console.error('planner:', err.message)), 60e3);
  timer.unref();
  return timer;
}
