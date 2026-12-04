const nodemailer = require('nodemailer');

// ---------- Option A: Brevo (Sendinblue) HTTP API ----------
// Works on hosts like Render's free tier that block outgoing SMTP ports,
// because it sends over a normal HTTPS web request instead of SMTP.
async function sendViaBrevo({ to, subject, html }) {
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'accept': 'application/json',
      'api-key': process.env.BREVO_API_KEY,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      sender: {
        name: process.env.MAIL_FROM_NAME || 'Kishor Kanna Arts',
        email: process.env.BREVO_SENDER_EMAIL
      },
      to: [{ email: to }],
      subject,
      htmlContent: html
    })
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    const e = new Error(`Brevo API error (${res.status}): ${errText}`);
    e.status = res.status;
    throw e;
  }
  // Brevo answers 201 with a messageId once it has ACCEPTED the message (inbox delivery is not confirmed here).
  const j = await res.json().catch(() => ({}));
  return { messageId: j.messageId || null };
}

// ---------- Option B: Plain SMTP (works locally, often blocked on free hosts) ----------
let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  if (!process.env.SMTP_HOST || !process.env.SMTP_USER || !process.env.SMTP_PASS) {
    return null;
  }
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port: Number(process.env.SMTP_PORT) || 587,
    secure: Number(process.env.SMTP_PORT) === 465,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  });
  return transporter;
}

function isConfigured() {
  return !!process.env.BREVO_API_KEY || !!getTransporter();
}

async function sendMail({ to, subject, html }) {
  // Prefer Brevo if its API key is set - most reliable on free hosting
  if (process.env.BREVO_API_KEY) {
    try {
      const r = await sendViaBrevo({ to, subject, html });
      return { sent: true, messageId: r.messageId };
    } catch (err) {
      console.error('[mailer] Brevo send failed:', err.message);
      // 4xx (except rate limits) will never succeed on retry: bad address, bad sender, bad key.
      return { error: err.message, permanent: !!(err.status && err.status >= 400 && err.status < 500 && err.status !== 429 && err.status !== 408) };
    }
  }

  // Fall back to SMTP (works locally; may be blocked on some free hosts)
  const t = getTransporter();
  if (!t) {
    console.log('[mailer] Email not configured - skipped email to', to, '-', subject);
    return { skipped: true };
  }
  try {
    const info = await t.sendMail({
      from: `"${process.env.MAIL_FROM_NAME || 'Kishor Kanna Arts'}" <${process.env.SMTP_USER}>`,
      to,
      subject,
      html
    });
    // Only report success if the SMTP server actually accepted the recipient.
    if (info && Array.isArray(info.accepted) && info.accepted.length === 0) return { error: 'SMTP server rejected the recipient', permanent: true };
    return { sent: true, messageId: (info && info.messageId) || null };
  } catch (err) {
    console.error('[mailer] SMTP send failed:', err.message);
    return { error: err.message };
  }
}

module.exports = { sendMail, isConfigured };
