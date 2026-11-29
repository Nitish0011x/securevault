import { now } from './util.js';

const DAY = 86400_000;
const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Background maintenance: expiry reminders, trash purge, housekeeping. */
export function createJobs({ cfg, db, mailer, storage }) {
  async function sendReminders(nowMs = Date.now()) {
    const base = `SELECT d.id, d.title, d.expiry_date, u.email, u.name
                  FROM documents d JOIN users u ON u.id = d.user_id
                  WHERE d.deleted_at IS NULL AND d.expiry_date IS NOT NULL AND d.expiry_date >= ? AND d.expiry_date <= ?`;
    let sent = 0;

    // 7-day reminders first (they also satisfy the 30-day one).
    const due7 = db.prepare(`${base} AND d.reminder7_sent = 0`).all(isoDay(nowMs), isoDay(nowMs + 7 * DAY));
    for (const d of due7) {
      await mailer.send({
        to: d.email, subject: `Expires within 7 days: ${d.title}`,
        text: `Hi ${d.name},\n\nYour document "${d.title}" expires on ${d.expiry_date}. Renew it soon and upload the new copy to SecureVault.`,
      });
      db.prepare('UPDATE documents SET reminder7_sent = 1, reminder30_sent = 1 WHERE id = ?').run(d.id);
      sent++;
    }
    const due30 = db.prepare(`${base} AND d.reminder30_sent = 0`).all(isoDay(nowMs), isoDay(nowMs + 30 * DAY));
    for (const d of due30) {
      await mailer.send({
        to: d.email, subject: `Expires within 30 days: ${d.title}`,
        text: `Hi ${d.name},\n\nYour document "${d.title}" expires on ${d.expiry_date}. This is a friendly early reminder.`,
      });
      db.prepare('UPDATE documents SET reminder30_sent = 1 WHERE id = ?').run(d.id);
      sent++;
    }
    return sent;
  }

  async function purgeTrash(nowMs = Date.now()) {
    const old = db.prepare('SELECT id FROM documents WHERE deleted_at IS NOT NULL AND deleted_at < ?').all(nowMs - cfg.trashDays * DAY);
    for (const d of old) {
      await storage.remove(d.id);
      db.prepare('DELETE FROM documents WHERE id = ?').run(d.id);
    }
    return old.length;
  }

  function housekeeping(nowMs = Date.now()) {
    db.prepare('DELETE FROM otps WHERE expires_at < ?').run(nowMs - DAY);
    db.prepare('DELETE FROM sessions WHERE expires_at < ? OR (revoked = 1 AND last_used_at < ?)').run(nowMs, nowMs - 7 * DAY);
    db.prepare('DELETE FROM share_access_log WHERE at < ?').run(nowMs - 90 * DAY);
  }

  async function runAll() {
    try {
      await sendReminders();
      await purgeTrash();
      housekeeping();
    } catch (err) {
      console.error('[jobs] run failed:', err.message);
    }
  }

  let timer = null;
  return {
    sendReminders, purgeTrash, housekeeping, runAll,
    start() {
      setTimeout(runAll, 5000).unref();
      timer = setInterval(runAll, 6 * 3600_000);
      timer.unref();
    },
    stop() { if (timer) clearInterval(timer); },
  };
}
