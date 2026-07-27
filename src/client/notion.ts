// ============================================================
// Notion 客户端（Cloudflare Workers 兼容）
//
// 使用官方 @notionhq/client SDK
// 文档: https://developers.notion.com/reference/intro
// ============================================================

import { Client } from '@notionhq/client';
import { Logger } from '../utils/logger';

const log = new Logger('NotionClient');

export interface NotionConfig {
  apiKey: string;
  databaseId: string;
}

export class NotionClient {
  private client: Client;
  private databaseId: string;
  /** 缓存 data_source_id（2025-09-03 起查询需要 data_source_id 而非 database_id） */
  private dataSourceId: string | null = null;

  constructor(config: NotionConfig) {
    this.databaseId = config.databaseId;
    this.client = new Client({
      auth: config.apiKey,
      notionVersion: '2025-09-03',
      // 请求超时 30s，防止连接挂起
      timeoutMs: 30_000,
      // 内置重试：429 / 5xx 自动重试，指数退避（1s → 2s → 4s，最大 60s）
      retry: {
        maxRetries: 3,
        initialRetryDelayMs: 1000,
        maxRetryDelayMs: 60_000,
      },
      // Cloudflare Workers 使用全局 fetch
      fetch: globalThis.fetch.bind(globalThis),
    });
  }

  /**
   * 获取 data_source_id（懒加载 + 缓存）
   *
   * 2025-09-03 起，查询接口从 /databases/{id}/query 改为 /data_sources/{id}/query
   * 需要先调用 databases.retrieve 获取 data_source_id
   */
  private async getDataSourceId(): Promise<string> {
    if (this.dataSourceId) return this.dataSourceId;

    log.debug('获取 data_source_id...');
    const db = await this.client.databases.retrieve({
      database_id: this.databaseId,
    });

    // databases.retrieve 返回 data_sources 数组，取第一个
    if ('data_sources' in db && db.data_sources && db.data_sources.length > 0) {
      this.dataSourceId = db.data_sources[0].id;
    } else {
      // fallback：单源数据库的 data_source_id 通常等于 database_id
      this.dataSourceId = db.id;
    }

    log.debug(`data_source_id: ${this.dataSourceId}`);
    return this.dataSourceId;
  }

  /**
   * 按书籍ID查找已存在的页面
   * 使用 /v1/data_sources/{data_source_id}/query 接口
   */
  async findPageByBookId(bookId: string): Promise<string | null> {
    const dataSourceId = await this.getDataSourceId();
    const response = await this.client.dataSources.query({
      data_source_id: dataSourceId,
      filter: {
        property: '书籍ID',
        rich_text: { equals: bookId },
      },
      page_size: 1,
    });

    return response.results.length > 0 ? response.results[0].id : null;
  }

  /**
   * 在数据库中创建新页面
   */
  async createPage(
    properties: Record<string, unknown>,
    coverUrl?: string
  ): Promise<string> {
    log.debug('创建页面', { bookId: this.extractBookId(properties) });

    const body: Record<string, unknown> = {
      parent: { database_id: this.databaseId },
      properties,
    };

    if (coverUrl) {
      body.cover = {
        type: 'external',
        external: { url: coverUrl },
      };
    }

    const response = await this.client.request<{ id: string }>({
      path: 'pages',
      method: 'post',
      body,
    });

    return response.id;
  }

  /**
   * 更新已有页面
   */
  async updatePage(
    pageId: string,
    properties: Record<string, unknown>,
    coverUrl?: string
  ): Promise<void> {
    log.debug('更新页面', { pageId, bookId: this.extractBookId(properties) });

    const body: Record<string, unknown> = { properties };

    if (coverUrl) {
      body.cover = {
        type: 'external',
        external: { url: coverUrl },
      };
    }

    await this.client.request({
      path: `pages/${pageId}`,
      method: 'patch',
      body,
    });
  }

  /** 从属性中提取书籍ID（用于日志） */
  private extractBookId(properties: Record<string, unknown>): string {
    const prop = properties['书籍ID'] as
      | { rich_text: Array<{ plain_text: string }> }
      | undefined;
    return prop?.rich_text?.[0]?.plain_text ?? 'unknown';
  }
}
