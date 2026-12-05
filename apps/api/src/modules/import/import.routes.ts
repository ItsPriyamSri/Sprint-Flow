import { Router, type IRouter, type RequestHandler, type Request } from 'express';
import multer from 'multer';
import { rateLimit, MemoryStore } from 'express-rate-limit';
import { requireAuth } from '../../middleware/auth';
import { env } from '../../lib/env';
import { AppError } from '../../lib/errors';
import * as ctrl from './import.controller';

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB hard limit (env check inside controller)
});

const importLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 10,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'Too many import attempts — try again in a minute' } },
});

const AI_MAX_FILE_MB = 10;
const aiUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: AI_MAX_FILE_MB * 1024 * 1024, files: 1 },
}).single('file');

// Turn multer errors into 4xx instead of a 500
const aiUploadSingle: RequestHandler = (req, res, next) =>
  aiUpload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      return next(
        err.code === 'LIMIT_FILE_SIZE'
          ? new AppError('FILE_TOO_LARGE', `File must be under ${AI_MAX_FILE_MB} MB`, 413)
          : new AppError('BAD_REQUEST', 'Send one file in the "file" field', 400),
      );
    }
    next(err);
  });

// AI generation spends Gemini quota: limit per user, and in total for the server's
// shared key (per minute and per day).
// Refunds are manual: a request is refunded only if it ended (any way, including a
// client disconnect) before Gemini was contacted. The library's skipFailedRequests is
// not used because it refunds every disconnect, even one after the Gemini call.
// ponytail: in-memory counters per process; move to a shared store with multiple replicas.
const GLOBAL_KEY = 'server-gemini-key';
type Limit = { store: MemoryStore; key: (req: Request) => string };

function aiLimiter(windowMs: number, max: number, code: string, message: string, key: Limit['key']): RequestHandler {
  const store = new MemoryStore();
  const limiter = rateLimit({ windowMs, max, store, keyGenerator: key, message: { error: { code, message } } });
  // Record that this limiter counted the request, so a refund touches only counters it added to
  return (req, res, next) => {
    ((res.locals['aiCounted'] ??= []) as Limit[]).push({ store, key });
    return limiter(req, res, next);
  };
}

const aiLimiters = [
  aiLimiter(60 * 60 * 1000, env.AI_GENERATE_PER_HOUR, 'TOO_MANY_REQUESTS',
    'AI generation limit reached — try again later', (req) => req.user!.id),
  aiLimiter(60 * 1000, env.GEMINI_MAX_PER_MINUTE, 'AI_QUOTA',
    'AI is busy right now — try again in a minute', () => GLOBAL_KEY),
  aiLimiter(24 * 60 * 60 * 1000, env.GEMINI_MAX_PER_DAY, 'AI_QUOTA',
    "Today's AI generation limit is used up — try again tomorrow", () => GLOBAL_KEY),
];

/** Runs before the limiters: give the hits back unless the request reached Gemini. */
const refundUnlessGeminiCalled: RequestHandler = (req, res, next) => {
  let settled = false;
  const settle = () => {
    if (settled) return;
    settled = true;
    if (res.locals['aiCalled']) return;
    for (const { store, key } of (res.locals['aiCounted'] ?? []) as Limit[]) void store.decrement(key(req));
  };
  res.on('finish', settle);
  res.on('close', settle);
  next();
};

export const importRouter: IRouter = Router();

importRouter.use(requireAuth);

importRouter.post('/', importLimiter, upload.single('file'), ctrl.upload);
importRouter.post(
  '/generate',
  refundUnlessGeminiCalled,
  ...aiLimiters,
  aiUploadSingle,
  ctrl.generate,
);
importRouter.get('/:importId/preview', ctrl.preview);
importRouter.patch('/:importId/mapping', ctrl.updateMapping);
importRouter.post('/:importId/commit', ctrl.commit);
importRouter.post('/:importId/rollback', ctrl.rollback);
