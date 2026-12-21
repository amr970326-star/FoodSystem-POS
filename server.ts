import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { checkpointDatabase, closeDatabaseGracefully, db, initSchema } from './server/db.ts';
import { adminRouter } from './server/routes/adminRoutes.ts';
import { authRouter } from './server/routes/authRoutes.ts';
import { pharmacyRouter } from './server/routes/pharmacyRoutes.ts';
import { storeRouter } from './server/routes/storeRoutes.ts';
import { saveAccountsBackupSnapshot } from './server/services/accountBackupService.ts';
import { resolveSafeMediaFilePath } from './server/services/mediaService.ts';

async function startServer() {
  initSchema();
  checkpointDatabase('PASSIVE');
  try {
    const userCount = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
    if (userCount > 0) {
      saveAccountsBackupSnapshot('startup');
    }
  } catch (snapErr) {
    console.error('Startup accounts backup snapshot skipped:', snapErr);
  }

  const backupInterval = setInterval(() => {
    checkpointDatabase('PASSIVE');
    try {
      const userCount = (db.prepare(`SELECT COUNT(*) as c FROM users`).get() as { c: number }).c;
      if (userCount > 0) {
        saveAccountsBackupSnapshot('periodic');
      }
    } catch (snapErr) {
      console.error('Periodic accounts backup snapshot failed:', snapErr);
    }
  }, 10 * 60_000);
  backupInterval.unref();

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '10mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'FoodSystem', timestamp: new Date().toISOString() });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/store', storeRouter);
  app.use('/api/pharmacy', pharmacyRouter);

  app.get('/api/media/:storeId/:filename', (req, res) => {
    const resolved = resolveSafeMediaFilePath(String(req.params.storeId), String(req.params.filename));
    if (!resolved) {
      res.status(404).end();
      return;
    }
    res.setHeader('Content-Type', resolved.contentType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    res.sendFile(resolved.fullPath);
  });

  const distDir = path.resolve(process.cwd(), 'dist');
  const isProd = process.env.NODE_ENV === 'production' && fs.existsSync(distDir);

  if (isProd) {
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const portArgIdx = process.argv.indexOf('--port');
  const cliPort = portArgIdx !== -1 ? Number(process.argv[portArgIdx + 1]) : NaN;
  const envPort =
    process.env.PORT && process.env.PORT !== process.env.NGINX_PORT
      ? Number(process.env.PORT)
      : Number(process.env.DEFAULT_APP_PORT || 3000);
  const PORT = Number.isFinite(cliPort) && cliPort > 0 ? cliPort : envPort || 3000;

  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`FoodSystem server running on http://0.0.0.0:${PORT}`);
  });

  let shuttingDown = false;
  const shutdown = () => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(backupInterval);
    server.close(() => {
      closeDatabaseGracefully();
      process.exit(0);
    });
    setTimeout(() => {
      closeDatabaseGracefully();
      process.exit(0);
    }, 3000).unref();
  };

  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
