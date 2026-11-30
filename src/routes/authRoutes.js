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

/** Attach verification token + send email. Returns { ok, token, emailError }. */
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
    return { ok: true, token, emailError: null };
  } catch (err) {
    console.error('Failed to send verification email:', err.message);
    return { ok: false, token, emailError: err.message || String(err) };
  }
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
    const { password, name } = req.body;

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

    let emailSent = false;
    let emailError = null;
    try {
      await sendVerificationEmail({ email: user.email, name: user.name, token });
      emailSent = true;
    } catch (err) {
      emailError = err.message || String(err);
      console.error('[signup] Verification email failed:', emailError);
    }

    // Do not return a session token until verified
    const body = {
      user: safeUser(user),
      emailVerificationRequired: true,
      pendingVerification: true,
      emailSent,
      message: emailSent
        ? 'Account created. Check your inbox for a verification link (and spam folder). You can also paste the token from the email in the app.'
        : 'Account created, but we could not send the verification email. Use Resend on the next screen, or contact support if it keeps failing.',
    };
    if (!emailSent) {
      body.emailError = emailError;
      body.code = 'EMAIL_SEND_FAILED';
      // Always expose token when mail failed so the user is not locked out during setup
      body.devVerificationToken = token;
    } else if (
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
        error: 'Invalid or expired verification link. Request a new one from the app.',
        code: 'INVALID_TOKEN',
        detail:
          'No matching emailVerifyToken was found, or the 24-hour window expired. Use Resend verification.',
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
<html><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width"/>
<title>Email verified</title></head>
<body style="font-family:Arial,sans-serif;text-align:center;padding:48px;color:#161D2E">
  <h2 style="color:#0D9488">Email verified</h2>
  <p>Your ZHS account is confirmed. You can return to the app and sign in.</p>
</body></html>`);
    }

    res.json({
      message: 'Email verified successfully',
      user: safeUser(updated),
      token: sessionToken,
    });
  } catch (err) {
    console.error('Verify email error:', err);
    res.status(500).json({
      error: 'Verification failed',
      detail: err.message,
      code: 'VERIFY_FAILED',
    });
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

    const result = await issueEmailVerification(user);
    if (!result.ok) {
      const body = {
        error: 'Could not send verification email. Check SMTP settings on the server.',
        code: 'EMAIL_SEND_FAILED',
        detail: result.emailError,
        message: 'Verification email failed to send. Try again later or contact support.',
      };
      if (
        process.env.EMAIL_DEV_RETURN_TOKEN === 'true' ||
        process.env.EMAIL_DEV_RETURN_TOKEN === '1'
      ) {
        body.devVerificationToken = result.token;
      }
      return res.status(502).json(body);
    }
    res.json({
      message: 'If an account exists for that email, a verification link has been sent.',
      emailSent: true,
    });
  } catch (err) {
    console.error('Resend verification error:', err);
    res.status(500).json({
      error: 'Could not resend verification email',
      detail: err.message,
      code: 'RESEND_FAILED',
    });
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
