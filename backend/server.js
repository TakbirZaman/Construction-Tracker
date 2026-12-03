import express from 'express';
import path from 'path';
import fs from 'fs';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { createServer } from 'http';
import { WebSocketServer } from 'ws';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import jwt from 'jsonwebtoken';

import { runMigrations, testConnection } from './db/index.js';
import { logger, errorHandler, notFound } from './middleware/middleware.js';
import { queryWithRetry } from './db/index.js';

import authRoutes from './routes/auth.js';
import usersRoutes from './routes/users.js';
import projectsRoutes from './routes/projects.js';
import tasksRoutes from './routes/tasks.js';
import dashboardRoutes from './routes/dashboard.js';

dotenv.config();

const isProduction = process.env.NODE_ENV === 'production';
const corsOrigins = (process.env.CORS_ORIGIN || (isProduction ? '' : 'http://localhost:3000,http://localhost:5173'))
  .split(',').map((origin) => origin.trim()).filter(Boolean);
if (isProduction && (!corsOrigins.length || corsOrigins.includes('*'))) {
  throw new Error('Set exact trusted CORS_ORIGIN values before production startup.');
}
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET must contain at least 32 characters in every environment.');
}

const app = express();
const server = createServer(app);

// ─── WebSocket Server ─────────────────────────────────────────────────────────
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 1024,
  handleProtocols: (protocols) => protocols.has('bearer') ? 'bearer' : false,
});
const clients = new Set();

server.on('upgrade', async (req, socket, head) => {
  try {
    const requestUrl = new URL(req.url || '/', 'http://localhost');
    const origin = req.headers.origin;
    if (requestUrl.pathname !== '/ws' || !origin || !corsOrigins.includes(origin)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const offered = String(req.headers['sec-websocket-protocol'] || '').split(',').map((item) => item.trim());
    const bearerIndex = offered.indexOf('bearer');
    const token = bearerIndex >= 0 ? offered[bearerIndex + 1] : null;
    if (!token || token.length > 4096) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    if (!Number.isFinite(claims.exp) || claims.exp * 1000 <= Date.now()) {
      socket.write('HTTP/1.1 401 Unauthorized\\r\\nConnection: close\\r\\n\\r\\n');
      socket.destroy();
      return;
    }
    const { rows } = await queryWithRetry(
      'SELECT id, name, email, role, is_active FROM users WHERE id = $1 AND is_active = true',
      [claims.userId]
    );
    if (!rows[0]) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.user = rows[0];
      ws.authExpiresAt = claims.exp * 1000;
      wss.emit('connection', ws, req);
    });
  } catch {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
  }
});

wss.on('connection', (ws) => {
  clients.add(ws);
  console.log(`🔌 WebSocket client connected (total: ${clients.size})`);

  ws.send(JSON.stringify({ type: 'connected', message: 'Connected to ConstructTrack real-time server', timestamp: new Date().toISOString() }));

  // Heartbeat
  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (data) => {
    try {
      const msg = JSON.parse(data);
      if (msg.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
      }
    } catch {}
  });

  ws.on('close', () => {
    clients.delete(ws);
    console.log(`🔌 WebSocket client disconnected (total: ${clients.size})`);
  });

  ws.on('error', (err) => {
    console.error('WebSocket error:', err.message);
    clients.delete(ws);
  });
});

// Heartbeat interval
const heartbeat = setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.authExpiresAt && Date.now() >= ws.authExpiresAt) {
      ws.close(4001, 'Session expired');
      return;
    }
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);

// Handle server shutdown gracefully
const shutdown = () => {
  console.log('\n🛑 Shutting down gracefully...');
  clearInterval(heartbeat);
  wss.close(() => {
    console.log('🔌 WebSocket server closed');
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

wss.on('close', () => clearInterval(heartbeat));

// Broadcast utility
export const broadcast = (event, data, recipientUserIds = []) => {
  // Real-time updates must be explicitly scoped to their intended recipients.
  if (!Array.isArray(recipientUserIds) || recipientUserIds.length === 0) return 0;
  const allowed = new Set(recipientUserIds.map(String));
  const message = JSON.stringify({ type: event, data, timestamp: new Date().toISOString() });
  let delivered = 0;
  clients.forEach((client) => {
    if (client.readyState === 1 && allowed.has(String(client.user?.id))) {
      client.send(message);
      delivered += 1;
    }
  });
  return delivered;
};

// ─── Security Middleware ──────────────────────────────────────────────────────
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: false,
}));

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 200,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 20,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts, please try again later' },
});

// ─── Middleware ───────────────────────────────────────────────────────────────
app.use(cors({
  origin(origin, callback) {
    if (!origin || corsOrigins.includes(origin)) return callback(null, true);
    return callback(new Error('Origin is not allowed by CORS.'));
  },
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));
app.use(logger);

// Rate limiting
app.use('/api/auth', authLimiter);
app.use('/api', apiLimiter);

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/dashboard', dashboardRoutes);

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString(), clients: clients.size });
});

// ─── Serve Frontend (Production) ──────────────────────────────────────────────
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = (() => {
  const candidates = [
    process.env.PUBLIC_DIR,
    path.join(__dirname, 'public'),
    path.join(__dirname, '..', 'frontend', 'dist'),
  ];
  for (const dir of candidates) {
    if (dir && fs.existsSync(dir)) return dir;
  }
  return candidates[1];
})();

if (process.env.NODE_ENV === 'production' && fs.existsSync(publicDir)) {
  console.log(`📁 Serving frontend from ${publicDir}`);
  app.use(express.static(publicDir));
  app.get('*', (req, res) => {
    if (!req.path.startsWith('/api')) {
      res.sendFile(path.join(publicDir, 'index.html'));
    }
  });
}

// ─── Error Handling ───────────────────────────────────────────────────────────
app.use(notFound);
app.use(errorHandler);

// ─── Startup ──────────────────────────────────────────────────────────────────
const PORT = process.env.PORT || 5000;

async function tryMigrations() {
  try {
    const connected = await testConnection();
    if (!connected) {
      console.error('Cannot connect to database, retrying in 15 seconds...');
      setTimeout(tryMigrations, 15000);
      return;
    }
    await runMigrations();
    console.log(`Health check: http://localhost:${PORT}/api/health\n`);
  } catch (err) {
    console.error('Database migration failed:', err.message);
    console.error('Will retry in 15 seconds...');
    setTimeout(tryMigrations, 15000);
  }
}

async function start() {
  server.listen(PORT, () => {
    console.log(`\n🚀 ConstructTrack starting on http://localhost:${PORT}`);
    console.log(`🔌 WebSocket server ready`);
  });
  tryMigrations();
}

start();