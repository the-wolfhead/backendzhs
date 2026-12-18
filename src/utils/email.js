/**
 * Outbound email via SMTP (primary).
 *
 * Required env:
 *   SMTP_HOST
 *   SMTP_PORT          (default 587)
 *   SMTP_USER
 *   SMTP_PASS
 *   EMAIL_FROM         e.g. "ZHS <noreply@yourdomain.com>"
 *   API_PUBLIC_URL     public backend origin for verification links
 *   APP_PUBLIC_URL     client base URL for reset links
 *
 * Optional:
 *   SMTP_SECURE=true   force TLS (port 465)
 *   EMAIL_LOG_LINKS=true  always log verification/reset URLs
 *
 * Install: npm install nodemailer
 */
import crypto from 'crypto';
import nodemailer from 'nodemailer';

const FROM =
  process.env.EMAIL_FROM ||
  process.env.SMTP_FROM ||
  'ZHS <noreply@zhealthsystems.com>';

function smtpConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
}

let transporter = null;

function getTransporter() {
  if (transporter) return transporter;
  if (!smtpConfigured()) {
    throw new Error(
      'SMTP is not configured. Set SMTP_HOST, SMTP_USER, SMTP_PASS, and EMAIL_FROM on the ZHS backend.'
    );
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const secure =
    process.env.SMTP_SECURE === 'true' ||
    process.env.SMTP_SECURE === '1' ||
    port === 465;

  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure,
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS,
    },
    // Common with Render → external SMTP
    tls: {
      // allow self-signed only if explicitly enabled
      rejectUnauthorized: process.env.SMTP_TLS_REJECT_UNAUTHORIZED !== 'false',
    },
  });

  return transporter;
}

/** Log SMTP status once at first use */
export async function verifySmtpConnection() {
  if (!smtpConfigured()) {
    console.warn(
      '[email] SMTP not configured (need SMTP_HOST, SMTP_USER, SMTP_PASS). Emails will fail until set.'
    );
    return false;
  }
  try {
    await getTransporter().verify();
    console.log(
      `[email] SMTP ready → ${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587} as ${process.env.SMTP_USER}`
    );
    return true;
  } catch (err) {
    console.error('[email] SMTP verify failed:', err.message);
    return false;
  }
}

export function createEmailVerifyToken() {
  const token = crypto.randomBytes(32).toString('hex');
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const expires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24h
  return { token, hash, expires };
}

export function hashEmailToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function appBaseUrl() {
  return (
    process.env.APP_PUBLIC_URL ||
    process.env.CLIENT_URL ||
    process.env.PORTAL_URL ||
    'https://zhs-doctor-portal.onrender.com'
  ).replace(/\/$/, '');
}

function verificationLink(rawToken) {
  const apiBase = (
    process.env.API_PUBLIC_URL ||
    process.env.BACKEND_PUBLIC_URL ||
    process.env.ZHS_API_URL ||
    'https://zhs-backend-1.onrender.com'
  ).replace(/\/$/, '');
  return `${apiBase}/auth/verify-email?token=${encodeURIComponent(rawToken)}`;
}

/** Optional mobile deep link (Expo scheme or universal link). */
function patientAppVerifyLink(rawToken) {
  const base = (
    process.env.PATIENT_APP_URL ||
    process.env.EXPO_PUBLIC_APP_URL ||
    ''
  ).replace(/\/$/, '');
  if (!base) return null;
  // e.g. zhs://verify-email?token=... or https://app.zhs.com/verify-email?token=...
  const sep = base.includes('://') ? '' : 'https://';
  return `${sep}${base}/verify-email?token=${encodeURIComponent(rawToken)}`;
}

function resetPasswordLink(rawToken) {
  return `${appBaseUrl()}/reset-password?token=${encodeURIComponent(rawToken)}`;
}

function buildVerifyHtml({ name, link, token, appLink }) {
  const safeName = String(name || 'there')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/></head>
<body style="font-family:Arial,sans-serif;background:#f6f8fb;padding:24px;color:#161D2E">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;border:1px solid #e5e7eb">
    <h2 style="margin:0 0 8px;color:#0D9488">Verify your email</h2>
    <p style="color:#4b5563;line-height:1.5">Hi ${safeName},</p>
    <p style="color:#4b5563;line-height:1.5">
      Thanks for signing up for ZHS. Please confirm your email address by clicking the button below.
      This link expires in 24 hours.
    </p>
    <p style="text-align:center;margin:28px 0">
      <a href="${link}" style="background:#0D9488;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">
        Verify email
      </a>
    ${appLink ? `<p style="text-align:center;margin:12px 0"><a href="${appLink}" style="color:#0D9488">Open in ZHS app</a></p>` : ''}
    <p style="color:#6b7280;font-size:13px;line-height:1.5">
      Using the mobile app? Copy this verification token and paste it on the Verify email screen:
    </p>
    <p style="font-family:monospace;font-size:13px;background:#f3f4f6;padding:12px;border-radius:8px;word-break:break-all;color:#161D2E">
      ${token || ''}
    </p>
    </p>
    <p style="color:#9ca3af;font-size:12px;line-height:1.4">
      If the button does not work, copy and paste this link into your browser:<br/>
      <span style="word-break:break-all;color:#6b7280">${link}</span>
    </p>
    <p style="color:#9ca3af;font-size:12px;margin-top:24px">If you did not create an account, you can ignore this email.</p>
  </div>
</body>
</html>`;
}

function buildResetHtml({ name, link }) {
  const safeName = String(name || 'there')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/></head>
<body style="font-family:Arial,sans-serif;background:#f6f8fb;padding:24px;color:#161D2E">
  <div style="max-width:480px;margin:0 auto;background:#fff;border-radius:12px;padding:28px;border:1px solid #e5e7eb">
    <h2 style="margin:0 0 8px;color:#0D9488">Reset your password</h2>
    <p style="color:#4b5563;line-height:1.5">Hi ${safeName},</p>
    <p style="color:#4b5563;line-height:1.5">
      We received a request to reset your ZHS password. Click the button below to choose a new one.
      This link expires in 1 hour.
    </p>
    <p style="text-align:center;margin:28px 0">
      <a href="${link}" style="background:#0D9488;color:#fff;text-decoration:none;padding:12px 22px;border-radius:8px;font-weight:600;display:inline-block">
        Reset password
      </a>
    </p>
    <p style="color:#9ca3af;font-size:12px;line-height:1.4">
      If the button does not work, copy and paste this link:<br/>
      <span style="word-break:break-all;color:#6b7280">${link}</span>
    </p>
    <p style="color:#9ca3af;font-size:12px;margin-top:24px">If you did not request this, you can ignore this email.</p>
  </div>
</body>
</html>`;
}

/**
 * Send via SMTP. Throws on failure so callers can log it.
 */
export async function sendEmail({ to, subject, html, text }) {
  const transport = getTransporter();
  const info = await transport.sendMail({
    from: FROM,
    to,
    subject,
    html,
    text: text || undefined,
  });
  console.log(`[email] sent to ${to} subject="${subject}" id=${info.messageId || 'n/a'}`);
  return { ok: true, via: 'smtp', messageId: info.messageId };
}

export async function sendVerificationEmail({ email, name, token }) {
  const link = verificationLink(token);
  const appLink = patientAppVerifyLink(token);
  if (process.env.NODE_ENV !== 'production' || process.env.EMAIL_LOG_LINKS === 'true') {
    console.log(`[email] verification link for ${email}: ${link}`);
    console.log(`[email] verification token for ${email}: ${token}`);
  }
  return sendEmail({
    to: email,
    subject: 'Verify your ZHS account',
    html: buildVerifyHtml({ name, link, token, appLink }),
    text:
      `Hi ${name || 'there'},\n\nVerify your ZHS account:\n${link}\n\n` +
      (appLink ? `Or open in the app:\n${appLink}\n\n` : '') +
      `Mobile app token (paste on Verify email screen):\n${token}\n\n` +
      `This link expires in 24 hours.`,
  });
}

export async function sendPasswordResetEmail({ email, name, token }) {
  const link = resetPasswordLink(token);
  if (process.env.NODE_ENV !== 'production' || process.env.EMAIL_LOG_LINKS === 'true') {
    console.log(`[email] password reset link for ${email}: ${link}`);
  }
  return sendEmail({
    to: email,
    subject: 'Reset your ZHS password',
    html: buildResetHtml({ name, link }),
    text: `Hi ${name || 'there'},\n\nReset your ZHS password:\n${link}\n\nThis link expires in 1 hour.`,
  });
}
