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

import { runMigrations, testConnection, queryWithRetry } from './db/index.js';
import { logger, errorHandler, notFound } from './middleware/middleware.js';

import authRoutes from './routes/auth.js';
import usersRoutes from './routes/users.js';
import projectsRoutes from './routes/projects.js';
import tasksRoutes from './routes/tasks.js';
import dashboardRoutes from './routes/dashboard.js';

dotenv.config();

const app = express();
const server = createServer(app);
const isProduction = process.env.NODE_ENV === 'production';
const PORT = process.env.PORT || 5000;

if (!process.env.JWT_SECRET || Buffer.byteLength(process.env.JWT_SECRET) < 32) {
  throw new Error('JWT_SECRET must be configured with at least 32 random characters.');
}
if (isProduction && (!process.env.CORS_ORIGIN || process.env.CORS_ORIGIN.includes('your-frontend-domain'))) {
  throw new Error('Set CORS_ORIGIN to the exact production frontend origin before starting.');
}

const allowedOrigins = new Set([
  ...(isProduction ? [] : ['http://localhost:3000', 'http://localhost:5173']),
  ...(process.env.CORS_ORIGIN || '').split(',').map(value => value.trim()).filter(Boolean),
  ...(process.env.RENDER_EXTERNAL_URL ? [process.env.RENDER_EXTERNAL_URL] : []),
]);
const isAllowedOrigin = origin => Boolean(origin && allowedOrigins.has(origin));

// ─── Authenticated WebSocket server ──────────────────────────────────────────
// Browser WebSocket APIs cannot set Authorization headers. The JWT is sent as a
// dedicated subprotocol and only the non-secret application protocol is echoed.
const wss = new WebSocketServer({
  noServer: true,
  maxPayload: 16 * 1024,
  perMessageDeflate: false,
  handleProtocols(protocols) {
    return protocols.has('constructtrack.v1') ? 'constructtrack.v1' : false;
  },
});
const clientsByUser = new Map();

server.on('upgrade', async (req, socket, head) => {
  const reject = (status, message) => {
    if (!socket.destroyed) {
      socket.write(`HTTP/1.1 ${status} ${message}\r\nConnection: close\r\n\r\n`);
      socket.destroy();
    }
  };

  try {
    const requestUrl = new URL(req.url, 'http://localhost');
    if (requestUrl.pathname !== '/ws') return reject(404, 'Not Found');
    if (!isAllowedOrigin(req.headers.origin)) return reject(403, 'Forbidden');

    const offeredProtocols = (req.headers['sec-websocket-protocol'] || '')
      .split(',').map(value => value.trim()).filter(Boolean);
    if (!offeredProtocols.includes('constructtrack.v1')) return reject(401, 'Unauthorized');
    const tokenProtocol = offeredProtocols.find(value => value.startsWith('ct-token.'));
    const token = tokenProtocol?.slice('ct-token.'.length);
    if (!token || token.length > 4096) return reject(401, 'Unauthorized');

    const claims = jwt.verify(token, process.env.JWT_SECRET, { algorithms: ['HS256'] });
    const { rows } = await queryWithRetry(
      'SELECT id, is_active FROM users WHERE id = $1',
      [claims.userId]
    );
    if (!rows[0] || !rows[0].is_active) return reject(401, 'Unauthorized');

    wss.handleUpgrade(req, socket, head, ws => {
      ws.userId = Number(rows[0].id);
      wss.emit('connection', ws, req);
    });
  } catch (_error) {
    reject(401, 'Unauthorized');
  }
});

wss.on('connection', (ws) => {
  const userId = ws.userId;
  if (!clientsByUser.has(userId)) clientsByUser.set(userId, new Set());
  clientsByUser.get(userId).add(ws);

  ws.send(JSON.stringify({
    type: 'connected',
    message: 'Connected to ConstructTrack real-time server',
    timestamp: new Date().toISOString(),
  }));

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });
  ws.on('message', data => {
    try {
      const message = JSON.parse(data.toString());
      if (message.type === 'ping') {
        ws.send(JSON.stringify({ type: 'pong', timestamp: new Date().toISOString() }));
      }
    } catch {
      ws.close(1003, 'Invalid message');
    }
  });
  ws.on('close', () => {
    const sockets = clientsByUser.get(userId);
    sockets?.delete(ws);
    if (sockets?.size === 0) clientsByUser.delete(userId);
  });
  ws.on('error', error => {
    console.error('WebSocket error:', error.message);
    const sockets = clientsByUser.get(userId);
    sockets?.delete(ws);
    if (sockets?.size === 0) clientsByUser.delete(userId);
  });
});

const heartbeat = setInterval(() => {
  wss.clients.forEach(ws => {
    if (!ws.isAlive) return ws.terminate();
    ws.isAlive = false;
    ws.ping();
  });
}, 30000);
heartbeat.unref();

// Broadcasts are intentionally user-scoped. Omitting userId sends nothing.
export const broadcast = (event, data, userId) => {
  if (!Number.isInteger(Number(userId))) return;
  const sockets = clientsByUser.get(Number(userId));
  if (!sockets) return;
  const message = JSON.stringify({ type: event, data, timestamp: new Date().toISOString() });
  sockets.forEach(client => {
    if (client.readyState === 1) client.send(message);
  });
};

// ─── HTTP security ────────────────────────────────────────────────────────────
app.disable('x-powered-by');
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: isProduction ? undefined : false,
}));
app.use(cors({
  origin(origin, callback) {
    if (!origin || isAllowedOrigin(origin)) return callback(null, true);
    return callback(new Error('Origin not allowed by CORS.'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '1mb' }));
app.use(logger);

const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 200,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many requests, please try again later' },
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'Too many login attempts, please try again later' },
});
app.use('/api/auth', authLimiter);
app.use('/api', apiLimiter);

// ─── Routes ───────────────────────────────────────────────────────────────────
app.use('/api/auth', authRoutes);
app.use('/api/users', usersRoutes);
app.use('/api/projects', projectsRoutes);
app.use('/api/tasks', tasksRoutes);
app.use('/api/dashboard', dashboardRoutes);

app.get('/api/health', async (_req, res) => {
  try {
    await queryWithRetry('SELECT 1', [], 0);
    res.json({ status: 'ok', timestamp: new Date().toISOString(), websocketClients: wss.clients.size });
  } catch {
    res.status(503).json({ status: 'degraded', timestamp: new Date().toISOString() });
  }
});

// ─── Serve frontend (production) ──────────────────────────────────────────────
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

if (isProduction && fs.existsSync(publicDir)) {
  app.use(express.static(publicDir, { index: false, maxAge: '1h' }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.sendFile(path.join(publicDir, 'index.html'));
  });
}

app.use(notFound);
app.use(errorHandler);

const shutdown = () => {
  console.log('Shutting down ConstructTrack...');
  clearInterval(heartbeat);
  wss.clients.forEach(ws => ws.close(1001, 'Server shutting down'));
  wss.close(() => server.close(() => process.exit(0)));
  setTimeout(() => process.exit(1), 10000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

async function tryMigrations() {
  try {
    const connected = await testConnection();
    if (!connected) {
      console.error('Cannot connect to database; retrying in 15 seconds.');
      setTimeout(tryMigrations, 15000).unref();
      return;
    }
    await runMigrations();
    console.log('Database migrations completed.');
  } catch (error) {
    console.error('Database migration failed:', error.message);
    setTimeout(tryMigrations, 15000).unref();
  }
}

server.listen(PORT, () => {
  console.log(`ConstructTrack listening on port ${PORT}`);
  console.log('Authenticated WebSocket endpoint: /ws');
  tryMigrations();
});
