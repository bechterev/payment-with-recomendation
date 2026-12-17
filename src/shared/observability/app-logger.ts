import type { LoggerService, LogLevel } from '@nestjs/common';
import type { Clock } from '../clock.js';
import { currentRequestId } from './request-context.js';
import type { LogSink } from './request-observer.js';

/** An error line keeps this many characters of its stack: enough to find the code, not a whole dump. */
const MAX_STACK = 2000;
const MAX_MESSAGE = 2000;

/**
 * An error's text can carry data (a database error repeats the values of the document). So when a text
 * is a stack trace, only the error's name and the code locations are kept, never its message.
 */
const withoutErrorMessage = (value: string): string => {
  const lines = value.split('\n');
  const frames = lines.filter((l) => /^\s+at /.test(l));
  if (frames.length === 0) return value;
  const name = /^[A-Za-z_$][\w$.]*/.exec(lines[0] ?? '')?.[0] ?? 'Error';
  return [name, ...frames].join('\n');
};

const text = (value: unknown): string => {
  if (typeof value === 'string') return withoutErrorMessage(value);
  try {
    // JSON.stringify gives undefined for undefined and functions, which its type does not admit.
    const json = JSON.stringify(value) as string | undefined;
    return json ?? 'undefined';
  } catch {
    return '[unserializable]';
  }
};

/**
 * Nest's own log calls (the assistant's run line, start-up, unhandled errors) as one JSON object per
 * line, in the same shape as the request lines (ADR 0013), with the id of the request being handled
 * so that every line of one request can be found together (ADR 0021).
 */
export class AppLogger implements LoggerService {
  constructor(
    private readonly sink: LogSink,
    private readonly clock: Clock,
    private readonly levels: readonly LogLevel[] = ['log', 'error', 'warn', 'fatal'],
  ) {}

  log(message: unknown, ...rest: unknown[]): void {
    this.write('log', 'info', message, rest);
  }
  warn(message: unknown, ...rest: unknown[]): void {
    this.write('warn', 'warn', message, rest);
  }
  error(message: unknown, ...rest: unknown[]): void {
    this.write('error', 'error', message, rest);
  }
  fatal(message: unknown, ...rest: unknown[]): void {
    this.write('fatal', 'fatal', message, rest);
  }
  debug(message: unknown, ...rest: unknown[]): void {
    this.write('debug', 'debug', message, rest);
  }
  verbose(message: unknown, ...rest: unknown[]): void {
    this.write('verbose', 'debug', message, rest);
  }

  private write(
    nestLevel: LogLevel,
    level: string,
    message: unknown,
    rest: readonly unknown[],
  ): void {
    if (!this.levels.includes(nestLevel)) return;
    // Nest passes the context name last; an error call may pass a stack before it.
    const last = rest.at(-1);
    const context = typeof last === 'string' ? last : undefined;
    const stack = level === 'error' || level === 'fatal' ? stackOf(rest, context) : undefined;
    const requestId = currentRequestId();
    this.sink(
      JSON.stringify({
        ts: this.clock.now().toISOString(),
        level,
        msg: text(message).slice(0, MAX_MESSAGE),
        ...(context === undefined ? {} : { context }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(stack === undefined ? {} : { stack }),
      }),
    );
  }
}

const stackOf = (rest: readonly unknown[], context: string | undefined): string | undefined => {
  const candidate = context === undefined ? rest[0] : rest.length > 1 ? rest[0] : undefined;
  return typeof candidate === 'string'
    ? withoutErrorMessage(candidate).slice(0, MAX_STACK)
    : undefined;
};
