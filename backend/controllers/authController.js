import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { queryWithRetry } from '../db/index.js';

const generateToken = (userId) =>
  jwt.sign({ userId }, process.env.JWT_SECRET, { expiresIn: '7d' });

export const login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (typeof email !== 'string' || typeof password !== 'string' || !email.trim() || !password || email.length > 150 || password.length > 128)
      return res.status(400).json({ error: 'A valid email and password are required' });

    const { rows } = await queryWithRetry(
      'SELECT * FROM users WHERE email = $1 AND is_active = true',
      [email.toLowerCase().trim()]
    );

    if (!rows[0] || !(await bcrypt.compare(password, rows[0].password))) {
      return res.status(401).json({ error: 'Invalid email or password' });
    }

    const user = rows[0];
    const token = generateToken(user.id);
    const { password: _, ...userWithoutPassword } = user;

    res.json({ token, user: userWithoutPassword });
  } catch (err) { next(err); }
};

export const register = async (req, res, next) => {
  try {
    const { name, email, password, avatar = '👷' } = req.body || {};

    if (!name || !email || !password)
      return res.status(400).json({ error: 'Name, email and password are required' });

    if (typeof password !== 'string' || password.length < 12 || password.length > 128)
      return res.status(400).json({ error: 'Password must be between 12 and 128 characters' });
    if (typeof name !== 'string' || name.trim().length > 100 || typeof email !== 'string' || email.length > 150)
      return res.status(400).json({ error: 'Invalid name or email' });

    // ── Check for duplicate email ──────────────────────────────────────────
    const { rows: existing } = await queryWithRetry(
      'SELECT id FROM users WHERE email = $1',
      [email.toLowerCase().trim()]
    );
    if (existing.length > 0) {
      return res.status(409).json({ error: 'This email is already registered. Please use a different email or sign in.' });
    }

    const hashed = await bcrypt.hash(password, 10);
    const { rows } = await queryWithRetry(
      `INSERT INTO users (name, email, password, role, avatar)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, name, email, role, avatar, is_active, created_at`,
      [name.trim(), email.toLowerCase().trim(), hashed, 'worker', typeof avatar === 'string' ? avatar.slice(0, 10) : '👷']
    );

    const token = generateToken(rows[0].id);
    res.status(201).json({ token, user: rows[0] });
  } catch (err) {
    // Also catch PostgreSQL unique constraint violation (code 23505)
    if (err.code === '23505') {
      return res.status(409).json({ error: 'This email is already registered. Please use a different email or sign in.' });
    }
    next(err);
  }
};

export const getMe = async (req, res) => {
  res.json({ user: req.user });
};

export const changePassword = async (req, res, next) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!currentPassword || !newPassword)
      return res.status(400).json({ error: 'Current and new password are required' });

    if (typeof newPassword !== 'string' || newPassword.length < 12 || newPassword.length > 128)
      return res.status(400).json({ error: 'New password must be between 12 and 128 characters' });

    const { rows } = await queryWithRetry('SELECT password FROM users WHERE id = $1', [req.user.id]);

    if (!(await bcrypt.compare(currentPassword, rows[0].password))) {
      return res.status(400).json({ error: 'Current password is incorrect' });
    }

    const hashed = await bcrypt.hash(newPassword, 10);
    await queryWithRetry('UPDATE users SET password = $1, updated_at = NOW() WHERE id = $2', [hashed, req.user.id]);
    res.json({ message: 'Password changed successfully' });
  } catch (err) { next(err); }
};
