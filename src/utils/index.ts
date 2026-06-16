// ============================================================
// 工具函数
// ============================================================

/** 延时 */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 指数退避重试 */
export async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  options: { maxRetries?: number; baseDelayMs?: number } = {}
): Promise<T> {
  const { maxRetries = 3, baseDelayMs = 1000 } = options;

  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i === maxRetries - 1) throw error;

      const status = (error as { status?: number })?.status;
      if (status === 429 || (status !== undefined && status >= 500)) {
        const delay = baseDelayMs * Math.pow(2, i);
        console.warn(`重试 (${i + 1}/${maxRetries})，等待 ${delay}ms`);
        await sleep(delay);
      } else {
        throw error;
      }
    }
  }

  throw new Error('unreachable');
}

/** 将数组分块 */
export function chunk<T>(array: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
}

/** 截断字符串 */
export function truncate(str: string, maxLength: number): string {
  if (!str || str.length <= maxLength) return str;
  return str.substring(0, maxLength - 3) + '...';
}

/** 安全转字符串 */
export function str(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

/** 安全转数字 */
export function num(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const n = Number(value);
  return isNaN(n) ? 0 : n;
}

/** 安全转整数 */
export function int(value: unknown): number {
  return Math.floor(num(value));
}

/** 解析分类字符串，取第一个分类（单选） */
export function parseCategory(category: unknown): string {
  const raw = str(category).trim();
  if (!raw) return '';
  // 可能以逗号、顿号、斜杠分隔，取第一个
  const first = raw.split(/[,，、/]/)[0]?.trim();
  return first || '';
}

/**
 * 推算阅读状态
 * 根据 isStartReading 和 finishReading 判断
 */
export function getReadingStatus(
  isStartReading: boolean,
  finishReading: boolean
): string {
  if (finishReading) return '已读';
  if (isStartReading) return '在读';
  return '未读';
}
