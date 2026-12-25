import pino from 'pino';
import config from '../config/index.js';

// pino-http logs every request's headers, and these carry live login tokens.
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
];

/**
 * Shared logger for the whole app. Use this instead of console.log/console.error
 * everywhere - it gives consistent, leveled, structured logs that are easy to
 * search/filter once deployed (by level, by request id, etc.).
 */
export const logger = pino({
  level: config.env.isProduction ? 'info' : 'debug',
  redact: REDACT_PATHS,
  transport: config.env.isProduction
    ? undefined // raw JSON in production - what log platforms (Render, etc.) want
    : { target: 'pino-pretty', options: { colorize: true, translateTime: 'HH:MM:ss' } },
});