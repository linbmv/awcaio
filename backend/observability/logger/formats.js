import { format } from 'winston';

const { combine, timestamp, printf, colorize, json, errors } = format;

export const consoleFormat = combine(
  colorize(),
  timestamp(),
  errors({ stack: true }),
  printf(({ level, message, timestamp: ts, stack, ...meta }) => {
    const metaStr = Object.keys(meta).length ? ` ${JSON.stringify(meta)}` : '';
    return `${ts} [${level}] ${message}${stack ? `\n${stack}` : ''}${metaStr}`;
  })
);

export const jsonFormat = combine(
  timestamp(),
  errors({ stack: true }),
  json()
);