import { Router, type IRouter, type RequestHandler, type Request, type Response } from 'express';
import multer from 'multer';
import { rateLimit } from 'express-rate-limit';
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

// Each generation costs money: limit per user, not per IP
// Refund only requests rejected before Gemini was contacted (bad file, no access, busy);
// any call that reached Gemini costs quota, even if it then failed.
const reachedGemini = (_req: Request, res: Response) => res.statusCode < 400 || !!res.locals['aiCalled'];

const aiGenerateLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: env.AI_GENERATE_PER_HOUR,
  keyGenerator: (req) => req.user!.id,
  skipFailedRequests: true,
  requestWasSuccessful: reachedGemini,
  message: { error: { code: 'TOO_MANY_REQUESTS', message: 'AI generation limit reached — try again later' } },
});

// The server's Gemini key is shared by everyone: cap total use per minute and per day.
// ponytail: in-memory counters per process; move to a shared store with multiple replicas.
const geminiKeyLimiters = [
  { windowMs: 60 * 1000, max: env.GEMINI_MAX_PER_MINUTE, message: 'AI is busy right now — try again in a minute' },
  { windowMs: 24 * 60 * 60 * 1000, max: env.GEMINI_MAX_PER_DAY, message: "Today's AI generation limit is used up — try again tomorrow" },
].map(({ windowMs, max, message }) =>
  rateLimit({
    windowMs,
    max,
    keyGenerator: () => 'server-gemini-key',
    skipFailedRequests: true,
    requestWasSuccessful: reachedGemini,
    message: { error: { code: 'AI_QUOTA', message } },
  }),
);

export const importRouter: IRouter = Router();

importRouter.use(requireAuth);

importRouter.post('/', importLimiter, upload.single('file'), ctrl.upload);
importRouter.post('/generate', aiGenerateLimiter, ...geminiKeyLimiters, aiUploadSingle, ctrl.generate);
importRouter.get('/:importId/preview', ctrl.preview);
importRouter.patch('/:importId/mapping', ctrl.updateMapping);
importRouter.post('/:importId/commit', ctrl.commit);
importRouter.post('/:importId/rollback', ctrl.rollback);
