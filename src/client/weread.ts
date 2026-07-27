// ============================================================
// 微信读书 API 客户端（WeChatReading 官方 Skill API）
//
// 通过官方 API Gateway 获取数据
// Gateway: POST https://i.weread.qq.com/api/agent/gateway
// 文档: https://github.com/Tencent/WeChatReading
// ============================================================

import type { GatewayRequest, GatewayResponse } from '../types/weread';
import { Logger } from '../utils/logger';

const log = new Logger('WeReadClient');

/** 当前 Skill 版本 */
const SKILL_VERSION = '1.0.3';

export interface WeReadClientConfig {
  /** 微信读书 API Key（wrk-xxx） */
  apiKey: string;
  /** Gateway URL（默认 https://i.weread.qq.com/api/agent/gateway） */
  gatewayUrl?: string;
}

export class WeReadClient {
  private apiKey: string;
  private gatewayUrl: string;

  constructor(config: WeReadClientConfig) {
    this.apiKey = config.apiKey;
    this.gatewayUrl =
      config.gatewayUrl ?? 'https://i.weread.qq.com/api/agent/gateway';
  }

  // ============================================================
  // 公开接口（直接返回原始 API 响应）
  // ============================================================

  /**
   * 获取书架（原始响应）
   * API: /shelf/sync
   */
  async getShelfRaw(): Promise<unknown> {
    return this.request('/shelf/sync', {});
  }

  /**
   * 获取书籍信息（原始响应）
   * API: /book/info
   */
  async getBookInfoRaw(bookId: string): Promise<unknown> {
    return this.request('/book/info', { bookId: bookId });
  }

  /**
   * 获取章节目录（原始响应）
   * API: /book/chapterInfo
   */
  async getChapterInfoRaw(bookId: string): Promise<unknown> {
    return this.request('/book/chapterinfo', { bookId: bookId });
  }

  /**
   * 获取阅读进度（原始响应）
   * API: /book/getprogress
   */
  async getProgressRaw(bookId: string): Promise<unknown> {
    return this.request('/book/getprogress', { bookId: bookId });
  }

  /**
   * 获取所有个人内容（原始响应）
   * 包括：划线、想法、章节点评、整本书评
   * API: /book/bookmarklist + /review/list/mine
   */
  async getNotesRaw(bookId: string): Promise<unknown> {
    const [bookmarks, reviews] = await Promise.all([
      this.request('/book/bookmarklist', { bookId: bookId }),
      this.request('/review/list/mine', { bookid: bookId }),
    ]);
    return { bookmarks, reviews };
  }

  /**
   * 获取书籍完整详情（综合接口）
   * 并行获取：书籍信息、章节目录、阅读进度、划线、个人笔记
   */
  async getBookDetailRaw(bookId: string): Promise<unknown> {
    const [bookInfo, chapterInfo, progress, bookmarks, reviews] =
      await Promise.all([
        this.request('/book/info', { bookId: bookId }),
        this.request('/book/chapterinfo', { bookId: bookId }),
        this.request('/book/getprogress', { bookId: bookId }),
        this.request('/book/bookmarklist', { bookId: bookId }),
        this.request('/review/list/mine', { bookid: bookId }),
      ]);
    return { bookInfo, chapterInfo, progress, bookmarks, reviews };
  }

  /**
   * 获取用户信息和阅读统计（原始响应）
   * API: /readdata/detail
   */
  async getUserInfoRaw(): Promise<unknown> {
    return this.request('/readdata/detail', {
      mode: 'overall',
    });
  }

  // ============================================================
  // Gateway 调用
  // ============================================================

  /**
   * 调用微信读书 API Gateway（带重试）
   *
   * 请求格式：
   * - POST https://i.weread.qq.com/api/agent/gateway
   * - Headers: Authorization: Bearer {apiKey}
   * - Body: { api_name, skill_version, ...业务参数 }
   *
   * 重试策略：网络错误 / 5xx / 429 自动重试 3 次，指数退避
   * - 基础延迟 2s，添加随机 jitter 避免重试风暴
   * - 每次 fetch 带 30s 超时，防止连接挂起
   */
  private async request<T extends GatewayResponse>(
    apiName: string,
    params: Record<string, unknown>
  ): Promise<T> {
    const body: GatewayRequest = {
      api_name: apiName,
      skill_version: SKILL_VERSION,
      ...params,
    };

    log.debug(`请求: ${apiName}`, params);

    const maxRetries = 3;
    const baseDelayMs = 2000;
    const fetchTimeoutMs = 30_000;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        // 使用 AbortController 实现 fetch 超时
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), fetchTimeoutMs);

        let response: Response;
        try {
          response = await fetch(this.gatewayUrl, {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${this.apiKey}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify(body),
            signal: controller.signal,
          });
        } finally {
          clearTimeout(timeout);
        }

        // 可重试的 HTTP 状态：429 / 5xx
        if (response.status === 429 || response.status >= 500) {
          const text = await response.text().catch(() => '');
          throw new RetryableError(
            `WeChatReading API ${response.status}: ${text}`
          );
        }

        if (!response.ok) {
          const text = await response.text().catch(() => '');
          throw new NonRetryableError(
            `WeChatReading API 失败: ${response.status} ${response.statusText} - ${text}`
          );
        }

        const data = (await response.json()) as T;

        // 检查业务错误（不重试）
        if (data.errcode && data.errcode !== 0) {
          throw new NonRetryableError(
            `WeChatReading API 错误: ${data.errcode} - ${data.errmsg ?? '未知错误'}`
          );
        }

        // 检查升级通知
        if (data.upgrade_info) {
          log.warn(`微信读书 Skill 需要升级: ${data.upgrade_info.message}`);
        }

        return data;
        } catch (error) {
        // 业务错误不重试
        if (error instanceof NonRetryableError) {
          throw error;
        }

        // 区分超时错误
        const isTimeout = error instanceof DOMException && error.name === 'AbortError';
        const errorMsg = isTimeout
          ? `请求超时 (${fetchTimeoutMs / 1000}s)`
          : (error instanceof Error ? error.message : String(error));

        if (attempt < maxRetries) {
          const jitter = Math.floor(Math.random() * 1000) - 500;
          const delay = Math.pow(2, attempt) * baseDelayMs + jitter;
          log.warn(
            `${apiName} 请求失败 (${attempt + 1}/${maxRetries})，${delay}ms 后重试: ${errorMsg}`
          );
          await sleep(delay);
          continue;
        }
        throw new Error(
          `${apiName} 在 ${maxRetries} 次重试后仍失败: ${errorMsg}`
        );
      }
    }

    // 理论上不会到这里
    throw new Error('未预期的重试循环退出');
  }
}

// ============================================================
// 重试工具
// ============================================================

/** 可重试的错误（用于标记 429/5xx） */
class RetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RetryableError';
  }
}

/** 不可重试的错误（业务逻辑错误） */
class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

/** 延迟指定毫秒 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
