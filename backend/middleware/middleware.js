export const logger = (req, res, next) => {
  const start = Date.now();
  res.on('finish', () => {
    const duration = Date.now() - start;
    const color = res.statusCode >= 500 ? '\x1b[31m'
      : res.statusCode >= 400 ? '\x1b[33m'
      : res.statusCode >= 300 ? '\x1b[36m'
      : '\x1b[32m';
    // Log only the path; query strings may contain credentials or reset tokens.
    console.log(`${color}[${new Date().toISOString()}] ${req.method} ${req.path} ${res.statusCode} ${duration}ms\x1b[0m`);
  });
  next();
};

export const errorHandler = (err, req, res, next) => {
  console.error('[ERROR]', err.message);
  if (res.headersSent) return next(err);
  if (err.code === '23505') return res.status(409).json({ error: 'Duplicate entry - record already exists' });
  if (err.code === '23503') return res.status(400).json({ error: 'Referenced record does not exist' });
  if (err.code === '23514') return res.status(400).json({ error: 'Value violates check constraint' });
  const status = Number(err.status || err.statusCode);
  if (status >= 400 && status < 500) {
    return res.status(status).json({ error: err.expose ? err.message : 'Request could not be completed' });
  }
  return res.status(500).json({ error: 'Internal server error' });
};

export const notFound = (req, res) => {
  res.status(404).json({ error: 'Route not found' });
};
