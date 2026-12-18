import jwt from 'jsonwebtoken';
import prisma from '../prismaClient.js';

export const authenticateToken = async (req, res, next) => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Expect "Bearer <token>"

  if (!token) {
    return res.status(401).json({ error: 'Access denied, token missing' });
  }

  try {
    // Verify JWT
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    // Find user in database
    const user = await prisma.user.findUnique({
      where: { id: decoded.id },
    });

    if (!user) {
      return res.status(401).json({ error: 'User not found' });
    }

    req.user = user; // attach user info to request
    next(); // continue to route
  } catch (err) {
    if (err?.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Your session has expired. Please sign in again.', code: 'TOKEN_EXPIRED' });
    }
    if (err?.name !== 'JsonWebTokenError' && err?.name !== 'NotBeforeError') console.error('Token verification failed:', err);
    return res.status(401).json({ error: 'Invalid token. Please sign in again.', code: 'TOKEN_INVALID' });
  }
};
