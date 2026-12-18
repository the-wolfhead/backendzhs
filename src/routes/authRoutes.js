import express from 'express';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import prisma from '../prismaClient.js';
import { hashPassword, comparePassword } from '../utils/hash.js';
import {
  createEmailVerifyToken,
  hashEmailToken,
  sendVerificationEmail,
  sendPasswordResetEmail,
} from '../utils/email.js';

const router = express.Router();
const googleClient = new OAuth2Client(process.env.GOOGLE_CLIENT_ID);

const generateToken = (user) =>
  jwt.sign({ id: user.id, role: user.role || 'USER' }, process.env.JWT_SECRET, {
    expiresIn: '7d',
  });

function safeUser(user) {
  if (!user) return null;
  const {
    password: _p,
    emailVerifyToken: _t,
    emailVerifyExpires: _e,
    ...rest
  } = user;
  return rest;
}

function normalizeEmail(email) {
  return String(email || '').trim().toLowerCase();
}

/** Attach verification token + send email. Never throws to caller for mail failures. */
async function issueEmailVerification(user) {
  const { token, hash, expires } = createEmailVerifyToken();
  await prisma.user.update({
    where: { id: user.id },
    data: {
      emailVerified: false,
      emailVerifyToken: hash,
      emailVerifyExpires: expires,
    },
  });
  try {
    await sendVerificationEmail({
      email: user.email,
      name: user.name,
      token,
    });
  } catch (err) {
    console.error('Failed to send verification email:', err.message);
  }
  return true;
}

function emailVerificationEnforced() {
  // Default ON. Set REQUIRE_EMAIL_VERIFICATION=false only for emergency bypass.
  const v = process.env.REQUIRE_EMAIL_VERIFICATION;
  if (v === '0' || v === 'false' || v === 'FALSE') return false;
  return true;
}

function requireEmailVerified(user, res) {
  if (!emailVerificationEnforced()) return true;

  // Explicitly verified
  if (user.emailVerified === true) return true;

  // Staff roles provisioned by admin are trusted even if flag is null
  const role = String(user.role || 'USER').toUpperCase();
  if (['SUPER_ADMIN', 'TECH_SUPPORT', 'CUSTOMER_CARE', 'FINANCE', 'AUDITOR'].includes(role)) {
    return true;
  }

  // Google-linked accounts are treated as verified at creation time
  if (user.googleId && user.emailVerified !== false) return true;

  // emailVerified === false → must verify
  // null/undefined on USER: only allow if account was created before verification existed
  // (no verify token on file). If a verify token exists, force verification.
  if (user.emailVerified === false || user.emailVerifyToken) {
    res.status(403).json({
      error: 'Email not verified',
      code: 'EMAIL_NOT_VERIFIED',
      message:
        'Please verify your email before signing in. Check your inbox for the verification link, or request a new one.',
      email: user.email,
    });
    return false;
  }

  return true;
}

/* ---------------------------------------------
   📝 PATIENT / USER SIGNUP
--------------------------------------------- */
router.post('/signup', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { password, name, phone } = req.body;

    if (!email || !password || !name) {
      return res.status(400).json({ error: 'Email, password, and name are required' });
    }
    if (String(password).length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const existingUser = await prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      return res.status(400).json({ error: 'User already exists' });
    }

    const hashed = await hashPassword(password);
    const { token, hash, expires } = createEmailVerifyToken();

    let user;
    try {
      user = await prisma.user.create({
        data: {
          email,
          password: hashed,
          name: String(name).trim(),
          phone: phone ? String(phone).trim() : null,
          role: 'USER',
          emailVerified: false,
          emailVerifyToken: hash,
          emailVerifyExpires: expires,
        },
      });
    } catch (createErr) {
      // Pre-migration DB without columns — create without verify fields
      if (createErr.code === 'P2022' || /emailVerified|emailVerify/i.test(createErr.message)) {
        console.error(
          '[signup] emailVerified columns missing — run Prisma migrate before accepting signups'
        );
        return res.status(503).json({
          error:
            'Email verification is required but the database is missing verification columns. Please run migrations (emailVerified / emailVerifyToken / emailVerifyExpires).',
          code: 'EMAIL_VERIFICATION_SCHEMA_MISSING',
        });
      }
      throw createErr;
    }

    try {
      await sendVerificationEmail({ email: user.email, name: user.name, token });
    } catch (err) {
      console.error('Verification email failed:', err.message);
    }

    // Do not return a session token until verified
    const body = {
      user: safeUser(user),
      emailVerificationRequired: true,
      pendingVerification: true,
      message:
        'Account created. Please check your email and verify before signing in. You can also paste the verification token from the email in the app.',
    };
    // Optional: return raw token for app/dev testing (never enable in public production long-term)
    if (
      process.env.EMAIL_DEV_RETURN_TOKEN === 'true' ||
      process.env.EMAIL_DEV_RETURN_TOKEN === '1'
    ) {
      body.devVerificationToken = token;
    }
    res.status(201).json(body);
  } catch (err) {
    console.error('Signup Error:', err);
    res.status(500).json({ error: 'Signup failed', detail: err.message });
  }
});

/* ---------------------------------------------
   ✅ VERIFY EMAIL  (token in query or body)
--------------------------------------------- */
router.get('/verify-email', async (req, res) => {
  return handleVerifyEmail(req, res, req.query.token);
});

router.post('/verify-email', async (req, res) => {
  return handleVerifyEmail(req, res, req.body?.token || req.query.token);
});

async function handleVerifyEmail(req, res, rawToken) {
  try {
    const token = String(rawToken || '').trim();
    if (!token) {
      return res.status(400).json({ error: 'Verification token is required' });
    }

    const hash = hashEmailToken(token);
    let user;
    try {
      user = await prisma.user.findFirst({
        where: {
          emailVerifyToken: hash,
          emailVerifyExpires: { gt: new Date() },
        },
      });
    } catch (e) {
      return res.status(503).json({
        error: 'Email verification is not available until the database is migrated',
        detail: e.message,
      });
    }

    if (!user) {
      return res.status(400).json({
        error: 'Invalid or expired verification link',
        code: 'INVALID_TOKEN',
      });
    }

    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        emailVerified: true,
        emailVerifyToken: null,
        emailVerifyExpires: null,
      },
    });

    const sessionToken = generateToken(updated);

    // Browser-friendly page when opened from email link (GET)
    if (req.method === 'GET' && (req.headers.accept || '').includes('text/html')) {
                        return res.status(200).send(`<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta name="theme-color" content="#0d9488"/><title>Email verified | ZHS</title></head>
<body style="margin:0;background:#f1f5f9;color:#172033;font-family:Inter,-apple-system,BlinkMacSystemFont,'Segoe UI',Arial,sans-serif;min-height:100vh;">
  <div style="height:8px;background:linear-gradient(90deg,#0d9488,#14b8a6,#38bdf8);"></div>
  <main style="box-sizing:border-box;min-height:calc(100vh - 8px);padding:48px 20px;display:flex;align-items:center;justify-content:center;">
    <section style="box-sizing:border-box;width:100%;max-width:480px;background:#fff;border:1px solid #e2e8f0;border-radius:24px;padding:40px 34px;text-align:center;box-shadow:0 24px 60px rgba(15,23,42,.10);">
      <img src="https://zhs-doctor-portal.onrender.com/zhs-logo.png" alt="Zose Health Services" width="76" height="76" style="display:block;object-fit:contain;margin:0 auto 24px;border-radius:18px;background:#fff;"/>
      <div aria-hidden="true" style="width:64px;height:64px;margin:0 auto 20px;border-radius:50%;background:#ecfdf5;color:#059669;display:flex;align-items:center;justify-content:center;font-size:34px;font-weight:700;line-height:1;">&#10003;</div>
      <p style="margin:0 0 10px;color:#0d9488;font-size:12px;font-weight:700;letter-spacing:.16em;text-transform:uppercase;">Account confirmation</p>
      <h1 style="margin:0;color:#0f172a;font-size:30px;line-height:1.2;letter-spacing:-.03em;">Email verified</h1>
      <p style="margin:16px 0 0;color:#475569;font-size:16px;line-height:1.65;">Your email address is confirmed and your ZHS account is ready.</p>
      <div style="margin:28px 0 0;padding:16px;border-radius:14px;background:#f8fafc;border:1px solid #e2e8f0;color:#64748b;font-size:14px;line-height:1.6;">
        Return to the ZHS app or provider portal and sign in to continue.
      </div>
      <p style="margin:28px 0 0;color:#94a3b8;font-size:12px;">You can safely close this page.</p>
    </section>
  </main>
</body></html>`);
    }

    res.json({
      message: 'Email verified successfully',
      user: safeUser(updated),
      token: sessionToken,
    });
  } catch (err) {
    console.error('Verify email error:', err);
    res.status(500).json({ error: 'Verification failed', detail: err.message });
  }
}

/* ---------------------------------------------
   🔁 RESEND VERIFICATION
--------------------------------------------- */
router.post('/resend-verification', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    if (!email) return res.status(400).json({ error: 'Email is required' });

    const user = await prisma.user.findUnique({ where: { email } });
    // Always return success-shaped response to avoid email enumeration
    if (!user) {
      return res.json({
        message: 'If an account exists for that email, a verification link has been sent.',
      });
    }

    if (user.emailVerified) {
      return res.json({ message: 'Email is already verified. You can sign in.' });
    }

    await issueEmailVerification(user);
    res.json({
      message: 'If an account exists for that email, a verification link has been sent.',
    });
  } catch (err) {
    console.error('Resend verification error:', err);
    res.status(500).json({ error: 'Could not resend verification email' });
  }
});

/* ---------------------------------------------
   👤 ME
--------------------------------------------- */
router.get('/me', async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader) return res.status(401).json({ error: 'No token' });

    const token = authHeader.split(' ')[1];
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    const user = await prisma.user.findUnique({ where: { id: decoded.id } });
    if (!user) return res.status(404).json({ error: 'User not found' });
    res.json({ user: safeUser(user) });
  } catch (err) {
    res.status(401).json({ error: 'Invalid token' });
  }
});

/* ---------------------------------------------
   🔐 LOGIN
--------------------------------------------- */
router.post('/login', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    const { password } = req.body;

    if (!email || !password)
      return res.status(400).json({ error: 'Missing credentials' });

    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return res.status(404).json({ error: 'User not found' });

    if (!user.password)
      return res.status(400).json({ error: 'Use Google login for this account' });

    const isMatch = await comparePassword(password, user.password);
    if (!isMatch) return res.status(400).json({ error: 'Invalid credentials' });

    if (!requireEmailVerified(user, res)) return;

    const token = generateToken(user);
    res.json({ user: safeUser(user), token });
  } catch (err) {
    console.error('Login Error:', err);
    res.status(500).json({ error: 'Login failed' });
  }
});

/* ---------------------------------------------
   🟢 GOOGLE LOGIN (Expo Mobile)
--------------------------------------------- */
router.post('/google/mobile', async (req, res) => {
  try {
    const { id_token } = req.body;
    if (!id_token) return res.status(400).json({ error: 'Missing ID token' });

    const ticket = await googleClient.verifyIdToken({
      idToken: id_token,
      audience: process.env.GOOGLE_CLIENT_ID,
    });

    const payload = ticket.getPayload();
    const { sub: googleId, email, name, picture } = payload;

    if (!email) return res.status(400).json({ error: 'Invalid Google token' });

    const normalized = normalizeEmail(email);
    let user = await prisma.user.findUnique({ where: { email: normalized } });

    if (!user) {
      try {
        user = await prisma.user.create({
          data: {
            googleId,
            email: normalized,
            name: name || normalized,
            picture,
            emailVerified: true,
          },
        });
      } catch {
        user = await prisma.user.create({
          data: {
            googleId,
            email: normalized,
            name: name || normalized,
            picture,
          },
        });
      }
    } else {
      const data = { googleId: user.googleId || googleId, picture: picture || user.picture };
      if (user.emailVerified === false) data.emailVerified = true;
      try {
        user = await prisma.user.update({ where: { email: normalized }, data });
      } catch {
        user = await prisma.user.update({
          where: { email: normalized },
          data: { googleId: data.googleId, picture: data.picture },
        });
      }
    }

    const token = generateToken(user);
    res.json({ user: safeUser(user), token });
  } catch (err) {
    console.error('Google Auth Error:', err);
    res.status(500).json({ error: 'Google login failed' });
  }
});

router.post('/logout', async (_req, res) => {
  res.json({ message: 'Logged out successfully' });
});


/* ---------------------------------------------
   🔑 FORGOT PASSWORD — request reset email
--------------------------------------------- */
router.post('/forgot-password', async (req, res) => {
  try {
    const email = normalizeEmail(req.body.email);
    if (!email) return res.status(400).json({ error: 'Email is required' });

    // Always same response (no email enumeration)
    const generic = {
      message: 'If an account exists for that email, a password reset link has been sent.',
    };

    let user;
    try {
      user = await prisma.user.findUnique({ where: { email } });
    } catch (e) {
      return res.json(generic);
    }

    if (!user || !user.password) {
      // No password account (e.g. Google-only)
      return res.json(generic);
    }

    const { token, hash, expires } = createEmailVerifyToken();
    // 1 hour expiry for reset
    const resetExpires = new Date(Date.now() + 60 * 60 * 1000);

    try {
      await prisma.user.update({
        where: { id: user.id },
        data: {
          passwordResetToken: hash,
          passwordResetExpires: resetExpires,
        },
      });
    } catch (e) {
      console.error('password reset columns missing?', e.message);
      return res.status(503).json({
        error: 'Password reset is not available until the database is migrated',
      });
    }

    try {
      await sendPasswordResetEmail({
        email: user.email,
        name: user.name,
        token,
      });
    } catch (err) {
      console.error('Password reset email failed:', err.message);
    }

    res.json(generic);
  } catch (err) {
    console.error('Forgot password error:', err);
    res.status(500).json({ error: 'Could not process password reset request' });
  }
});

/* ---------------------------------------------
   🔑 RESET PASSWORD — token + new password
--------------------------------------------- */
router.post('/reset-password', async (req, res) => {
  try {
    const token = String(req.body.token || '').trim();
    const newPassword = String(req.body.password || req.body.newPassword || '');

    if (!token) return res.status(400).json({ error: 'Reset token is required' });
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const hash = hashEmailToken(token);
    let user;
    try {
      user = await prisma.user.findFirst({
        where: {
          passwordResetToken: hash,
          passwordResetExpires: { gt: new Date() },
        },
      });
    } catch (e) {
      return res.status(503).json({
        error: 'Password reset is not available until the database is migrated',
        detail: e.message,
      });
    }

    if (!user) {
      return res.status(400).json({
        error: 'Invalid or expired reset link',
        code: 'INVALID_TOKEN',
      });
    }

    const hashed = await hashPassword(newPassword);
    const updated = await prisma.user.update({
      where: { id: user.id },
      data: {
        password: hashed,
        passwordResetToken: null,
        passwordResetExpires: null,
        // Resetting password via email proves ownership
        emailVerified: true,
        emailVerifyToken: null,
        emailVerifyExpires: null,
      },
    });

    const sessionToken = generateToken(updated);
    res.json({
      message: 'Password updated successfully. You can sign in.',
      user: safeUser(updated),
      token: sessionToken,
    });
  } catch (err) {
    console.error('Reset password error:', err);
    res.status(500).json({ error: 'Password reset failed', detail: err.message });
  }
});


export default router;
export { issueEmailVerification, safeUser, normalizeEmail, requireEmailVerified, generateToken };
