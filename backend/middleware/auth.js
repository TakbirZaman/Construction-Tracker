import jwt from 'jsonwebtoken';
import { queryWithRetry } from '../db/index.js';

export const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization || '';
    if (!authHeader.startsWith('Bearer ') || authHeader.length > 4103) {
      return res.status(401).json({ error: 'No token provided' });
    }

    const token = authHeader.slice(7).trim();
    if (!token || token.includes(' ')) return res.status(401).json({ error: 'Invalid or expired token' });
    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });

    const { rows } = await queryWithRetry(
      'SELECT id, name, email, role, avatar, is_active, phone, department, employee_id, location, bio FROM users WHERE id = $1',
      [decoded.userId]
    );

    if (!rows[0] || !rows[0].is_active) {
      return res.status(401).json({ error: 'User not found or inactive' });
    }

    req.user = rows[0];
    next();
  } catch (err) {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
};

export const requireRole = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }
  next();
};

export const requireAdmin = requireRole('admin');
export const requireManagerOrAdmin = requireRole('admin', 'manager');
