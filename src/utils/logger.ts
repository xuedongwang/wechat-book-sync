// ============================================================
// 简单日志工具
// ============================================================

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVELS: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

export class Logger {
  private level: number;
  private prefix: string;

  constructor(prefix: string, level: LogLevel = 'info') {
    this.prefix = prefix;
    this.level = LOG_LEVELS[level];
  }

  debug(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.debug) {
      console.debug(`[${this.prefix}] ${message}`, data ?? '');
    }
  }

  info(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.info) {
      console.log(`[${this.prefix}] ${message}`, data ?? '');
    }
  }

  warn(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.warn) {
      console.warn(`[${this.prefix}] ${message}`, data ?? '');
    }
  }

  error(message: string, data?: unknown): void {
    if (this.level <= LOG_LEVELS.error) {
      console.error(`[${this.prefix}] ${message}`, data ?? '');
    }
  }
}
