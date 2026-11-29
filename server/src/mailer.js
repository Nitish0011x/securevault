/**
 * Mail delivery. One method: send({ to, subject, text }).
 *
 *  - development / test : messages are printed to the server console and kept in `outbox`
 *                         (so you can read verification codes without an SMTP server).
 *  - production         : set MAIL_WEBHOOK_URL to any HTTP email gateway; the body is
 *                         { from, to, subject, text }. Message bodies are NEVER logged
 *                         in production because they contain one-time codes.
 *
 * To use SMTP instead, replace `send` with a nodemailer transport; nothing else changes.
 */
export function createMailer(cfg) {
  const outbox = [];
  return {
    outbox,
    async send({ to, subject, text }) {
      if (!cfg.isProd) {
        outbox.push({ to, subject, text, at: Date.now() });
        if (outbox.length > 200) outbox.shift();
        console.log(`\n[mail:dev] To: ${to}\n[mail:dev] Subject: ${subject}\n[mail:dev] ${text.replace(/\n/g, '\n[mail:dev] ')}\n`);
        return;
      }
      if (!cfg.mailWebhookUrl) {
        console.warn('[mail] MAIL_WEBHOOK_URL is not set; an email was dropped.');
        return;
      }
      try {
        const res = await fetch(cfg.mailWebhookUrl, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(cfg.mailWebhookToken ? { authorization: `Bearer ${cfg.mailWebhookToken}` } : {}),
          },
          body: JSON.stringify({ from: cfg.mailFrom, to, subject, text }),
          signal: AbortSignal.timeout(10_000),
        });
        if (!res.ok) console.error(`[mail] gateway responded ${res.status}`);
      } catch (err) {
        console.error('[mail] delivery failed:', err.name);
      }
    },
  };
}
