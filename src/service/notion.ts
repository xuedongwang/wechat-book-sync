// ============================================================
// Notion 数据库服务
// ============================================================

import { Client } from '@notionhq/client';
import type { BookItem, NoteItem } from '../types/weread';
import { createNotionClient, NotionProp } from '../client/notion';
import { getReadingStatus, parseCategory } from '../utils';
import { Logger } from '../utils/logger';

const log = new Logger('NotionService');

/**
 * Notion Database 属性名常量（中文列名）
 *
 * 与 Notion Database 中的列名一一对应（共 15 个字段）。
 */
export const NOTION_PROPS = {
  // 书籍基本信息
  BOOK_ID: '书籍ID',
  AUTHOR: '作者',
  TRANSLATOR: '翻译者',
  PUBLISHER: '出版社',
  CATEGORY: '分类',
  COVER: '封面',
  ISBN: 'ISBN',
  INTRO: '简介',

  // 评分
  RATING: '评分',
  RATING_COUNT: '评分人数',

  // 阅读状态
  PROGRESS: '最新阅读进度',
  STATUS: '阅读状态',
  LAST_READING_TIME: '上次阅读时间',
  FINISH_TIME: '阅读完成时间',

  // 笔记 Database 属性
  NOTE_BOOK: '书籍',
  NOTE_TYPE: '类型',
  NOTE_CONTENT: '内容',
  NOTE_CHAPTER: '章节',
  NOTE_CREATED_AT: '创建时间',
} as const;

/**
 * Notion 书籍 Database Schema 定义（15 个字段）
 *
 * 用于创建新 Database 时的属性定义。
 * 如果 Database 已经存在，这些列需要手动在 Notion 中创建。
 */
export const BOOK_DATABASE_SCHEMA = {
  书名: { title: {} },
  [NOTION_PROPS.BOOK_ID]: { rich_text: {} },
  [NOTION_PROPS.AUTHOR]: { rich_text: {} },
  [NOTION_PROPS.TRANSLATOR]: { rich_text: {} },
  [NOTION_PROPS.PUBLISHER]: { rich_text: {} },
  [NOTION_PROPS.CATEGORY]: { select: { options: [] } },
  [NOTION_PROPS.COVER]: { files: {} },
  [NOTION_PROPS.ISBN]: { rich_text: {} },
  [NOTION_PROPS.INTRO]: { rich_text: {} },
  [NOTION_PROPS.RATING]: { number: { format: 'number' } },
  [NOTION_PROPS.RATING_COUNT]: { number: { format: 'number' } },
  [NOTION_PROPS.PROGRESS]: { number: { format: 'percent' } },
  [NOTION_PROPS.STATUS]: {
    select: {
      options: [
        { name: '未读', color: 'gray' },
        { name: '在读', color: 'blue' },
        { name: '已读', color: 'green' },
      ],
    },
  },
  [NOTION_PROPS.LAST_READING_TIME]: { date: {} },
  [NOTION_PROPS.FINISH_TIME]: { date: {} },
} as const;

/**
 * 笔记 Database Schema 定义
 */
export const NOTE_DATABASE_SCHEMA = {
  书名: { title: {} },
  [NOTION_PROPS.NOTE_BOOK]: { relation: {} },
  [NOTION_PROPS.NOTE_TYPE]: {
    select: {
      options: [
        { name: '划线', color: 'yellow' },
        { name: '笔记', color: 'blue' },
        { name: '想法', color: 'purple' },
      ],
    },
  },
  [NOTION_PROPS.NOTE_CONTENT]: { rich_text: {} },
  [NOTION_PROPS.NOTE_CHAPTER]: { rich_text: {} },
  [NOTION_PROPS.NOTE_CREATED_AT]: { date: {} },
} as const;

export class NotionService {
  private client: Client;
  private token: string;
  private databaseId: string;
  /** 笔记 Database ID（可选） */
  private noteDatabaseId: string | null;
  /** 缓存书籍数据源 ID 列表，首次查询时从数据库元数据获取 */
  private dataSourceIds: string[] | null = null;
  /** 缓存笔记数据源 ID 列表 */
  private noteDataSourceIds: string[] | null = null;

  constructor(token: string, databaseId: string, noteDatabaseId?: string) {
    this.client = createNotionClient(token);
    this.token = token;
    this.databaseId = databaseId;
    this.noteDatabaseId = noteDatabaseId ?? null;
  }

  /**
   * 查询数据库中已有的书籍
   *
   * Notion API 2025-09-03 起，数据库变为容器，查询需走 /v1/data_sources/{id}/query 端点。
   * 本方法会遍历所有数据源，合并结果。
   *
   * @returns Map<bookId, pageId>
   */
  async getExistingBooks(): Promise<Map<string, string>> {
    const result = new Map<string, string>();
    const dataSourceIds = await this.getDataSourceIds();

    for (const dsId of dataSourceIds) {
      let cursor: string | undefined;
      do {
        const response = await this.queryDataSource(dsId, {
          start_cursor: cursor,
          filter: {
            property: NOTION_PROPS.BOOK_ID,
            rich_text: { is_not_empty: true },
          },
        });

        for (const page of response.results) {
          if (!('properties' in page)) continue;

          const props = page.properties as Record<string, unknown>;
          const bookIdProp = props[NOTION_PROPS.BOOK_ID] as
            | { rich_text: Array<{ plain_text: string }> }
            | undefined;
          const bookId = bookIdProp?.rich_text?.[0]?.plain_text;

          if (bookId) {
            result.set(bookId, page.id);
          }
        }

        cursor = response.has_more ? response.next_cursor ?? undefined : undefined;
      } while (cursor);
    }

    log.info(`Notion 中已有 ${result.size} 本书（来自 ${dataSourceIds.length} 个数据源）`);
    return result;
  }

  /**
   * 查询书籍总数
   */
  async getLatestSyncInfo(): Promise<{
    totalBooks: number;
  }> {
    let totalBooks = 0;
    const dataSourceIds = await this.getDataSourceIds();

    for (const dsId of dataSourceIds) {
      let cursor: string | undefined;
      do {
        const response = await this.queryDataSource(dsId, {
          start_cursor: cursor,
          page_size: 100,
        });
        totalBooks += response.results.length;
        cursor = response.has_more ? response.next_cursor ?? undefined : undefined;
      } while (cursor);
    }

    return { totalBooks };
  }

  /**
   * 创建书籍页面
   */
  async createBook(book: BookItem): Promise<string> {
    const response = await this.client.pages.create({
      parent: { database_id: this.databaseId },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      properties: this.mapBookProperties(book) as any,
    });
    return response.id;
  }

  /**
   * 更新书籍页面
   */
  async updateBook(pageId: string, book: BookItem): Promise<void> {
    await this.client.pages.update({
      page_id: pageId,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      properties: this.mapBookProperties(book) as any,
    });
  }

  /**
   * 创建笔记页面（在笔记 Database 中）
   *
   * 使用构造函数中设置的 noteDatabaseId
   */
  async createNote(note: NoteItem, bookPageId: string): Promise<string> {
    if (!this.noteDatabaseId) {
      throw new Error('未配置笔记 Database ID（NOTION_NOTE_DATABASE_ID）');
    }
    const response = await this.client.pages.create({
      parent: { database_id: this.noteDatabaseId },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      properties: this.mapNoteProperties(note, bookPageId) as any,
    });
    return response.id;
  }

  /**
   * 查询笔记数据库中已有的笔记内容（用于去重）
   *
   * @returns Set<contentKey> — 使用笔记内容的前 100 字符作为简易哈希
   */
  async getExistingNotes(): Promise<Set<string>> {
    const result = new Set<string>();
    if (!this.noteDatabaseId) return result;

    const noteDataSourceIds = await this.getNoteDataSourceIds();

    for (const dsId of noteDataSourceIds) {
      let cursor: string | undefined;
      do {
        const response = await this.queryDataSource(dsId, {
          start_cursor: cursor,
          filter: {
            property: NOTION_PROPS.NOTE_CONTENT,
            rich_text: { is_not_empty: true },
          },
        });

        for (const page of response.results) {
          if (!('properties' in page)) continue;

          const props = page.properties as Record<string, unknown>;
          const contentProp = props[NOTION_PROPS.NOTE_CONTENT] as
            | { rich_text: Array<{ plain_text: string }> }
            | undefined;
          const content = contentProp?.rich_text?.[0]?.plain_text;
          if (content) {
            result.add(this.noteContentKey(content));
          }
        }

        cursor = response.has_more ? response.next_cursor ?? undefined : undefined;
      } while (cursor);
    }

    log.info(
      `Notion 中笔记数据库已有 ${result.size} 条笔记内容`
    );
    return result;
  }

  /**
   * 查询笔记总数
   */
  async getNoteCount(): Promise<number> {
    if (!this.noteDatabaseId) return 0;

    let totalNotes = 0;
    const noteDataSourceIds = await this.getNoteDataSourceIds();

    for (const dsId of noteDataSourceIds) {
      let cursor: string | undefined;
      do {
        const response = await this.queryDataSource(dsId, {
          start_cursor: cursor,
          page_size: 100,
        });
        totalNotes += response.results.length;
        cursor = response.has_more ? response.next_cursor ?? undefined : undefined;
      } while (cursor);
    }

    return totalNotes;
  }

  /**
   * 笔记内容生成去重 key（取前 100 字符）
   */
  private noteContentKey(content: string): string {
    return content.substring(0, 100).trim();
  }

  // ========== Notion API 2025-09-03 适配 ==========

  /**
   * 获取书籍数据库下的所有数据源 ID
   *
   * Notion API 2025-09-03 起，数据库变为容器，查询需通过数据源端点进行。
   * 首次调用时从数据库元数据获取，之后缓存。
   */
  private async getDataSourceIds(): Promise<string[]> {
    if (this.dataSourceIds) return this.dataSourceIds;

    this.dataSourceIds = await this.fetchDataSourceIds(this.databaseId);
    return this.dataSourceIds;
  }

  /**
   * 获取笔记数据库下的所有数据源 ID
   */
  private async getNoteDataSourceIds(): Promise<string[]> {
    if (this.noteDataSourceIds) return this.noteDataSourceIds;
    if (!this.noteDatabaseId) return [];

    this.noteDataSourceIds = await this.fetchDataSourceIds(this.noteDatabaseId);
    return this.noteDataSourceIds;
  }

  /**
   * 从 Notion 获取指定数据库的数据源 ID 列表
   */
  private async fetchDataSourceIds(databaseId: string): Promise<string[]> {
    const response = (await this.notionRequest(
      'GET',
      `databases/${databaseId}`
    )) as {
      data_sources?: Array<{ id: string; name?: string }>;
    };

    const dataSources = response.data_sources ?? [];
    if (dataSources.length === 0) {
      throw new Error(
        `数据库 ${databaseId} 未找到任何数据源，请确认数据库 ID 正确`
      );
    }

    const ids = dataSources.map((ds) => ds.id);
    log.info(
      `数据库 ${databaseId} 包含 ${ids.length} 个数据源: ${dataSources
        .map((ds) => `${ds.name ?? '未命名'}(${ds.id})`)
        .join(', ')}`
    );
    return ids;
  }

  /**
   * 查询单个数据源（带分页）
   *
   * 对应新端点 POST /v1/data_sources/{data_source_id}/query
   * 替代旧的 POST /v1/databases/{database_id}/query
   */
  private async queryDataSource(
    dataSourceId: string,
    body: Record<string, unknown> = {}
  ): Promise<{
    results: Array<{ id: string; properties?: Record<string, unknown> }>;
    has_more: boolean;
    next_cursor: string | null;
  }> {
    return (await this.notionRequest(
      'POST',
      `data_sources/${dataSourceId}/query`,
      body
    )) as {
      results: Array<{ id: string; properties?: Record<string, unknown> }>;
      has_more: boolean;
      next_cursor: string | null;
    };
  }

  /**
   * 原始 Notion API 请求
   *
   * @notionhq/client@2.3.0 不支持 /v1/data_sources 端点，
   * 因此对这些端点直接使用 fetch 调用。
   */
  private async notionRequest(
    method: 'GET' | 'POST',
    path: string,
    body?: Record<string, unknown>
  ): Promise<unknown> {
    const url = `https://api.notion.com/v1/${path}`;
    const response = await fetch(url, {
      method,
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Notion-Version': '2025-09-03',
        'Content-Type': 'application/json',
      },
      body: body ? JSON.stringify(body) : undefined,
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(
        `Notion API 错误 ${response.status} (${method} ${path}): ${text}`
      );
    }

    return response.json();
  }

  // ========== 属性映射 ==========

  /**
   * 将微信读书阅读状态映射为 Notion 数据库中的 status 选项名
   *
   * 映射关系（根据数据库中实际配置的 status 选项）：
   * - 未读 → 计划中
   * - 在读 → 在读
   * - 已读 → 已读完
   */
  private toStatusEnum(label: string): string | null {
    switch (label) {
      case '未读':
        return '计划中';
      case '在读':
        return '在读';
      case '已读':
        return '已读完';
      default:
        return null;
    }
  }

  /**
   * 将 BookItem 映射为 Notion Database 页面属性（15 个字段）
   */
  private mapBookProperties(book: BookItem) {
    const category = parseCategory(book.category);

    // 阅读进度转为 0-1 格式（Notion percent 格式）
    const progressPercent = book.readingProgress / 100;

    return {
      // 1. 书名
      书名: NotionProp.title(book.title),

      // 2. 作者
      [NOTION_PROPS.AUTHOR]: NotionProp.richText(book.author),

      // 3. 分类（单选）
      [NOTION_PROPS.CATEGORY]: NotionProp.select(category || null),

      // 4. 阅读状态（status 类型，映射到 Notion 内置三态枚举）
      [NOTION_PROPS.STATUS]: NotionProp.status(
        this.toStatusEnum(
          getReadingStatus(book.isStartReading, book.finishReading)
        )
      ),

      // 5. 最新阅读进度（数字）
      [NOTION_PROPS.PROGRESS]: NotionProp.number(
        book.readingProgress ? progressPercent : null
      ),

      // 6. 上次阅读时间（日期格式，包含时间）
      [NOTION_PROPS.LAST_READING_TIME]: NotionProp.date(book.lastReadingTime || null),

      // 7. 阅读完成时间（日期格式，包含时间）
      [NOTION_PROPS.FINISH_TIME]: NotionProp.date(book.finishTime),

      // 8. 评分（数字）
      [NOTION_PROPS.RATING]: NotionProp.number(book.newRating || null),

      // 9. 评分人数（数字）
      [NOTION_PROPS.RATING_COUNT]: NotionProp.number(book.newRatingCount || null),

      // 10. 出版社
      [NOTION_PROPS.PUBLISHER]: NotionProp.richText(book.publisher),

      // 11. ISBN
      [NOTION_PROPS.ISBN]: NotionProp.richText(book.isbn),

      // 12. 封面（文件和媒体格式）
      [NOTION_PROPS.COVER]: NotionProp.files(book.title, book.cover),

      // 13. 翻译者
      [NOTION_PROPS.TRANSLATOR]: NotionProp.richText(book.translator),

      // 14. 简介
      [NOTION_PROPS.INTRO]: NotionProp.richText(book.intro),

      // 15. 书籍ID
      [NOTION_PROPS.BOOK_ID]: NotionProp.richText(book.bookId),
    };
  }

  /**
   * 将 NoteItem 映射为 Notion Database 页面属性
   */
  private mapNoteProperties(note: NoteItem, bookPageId: string) {
    return {
      // 标题 = 笔记内容前 50 字
      书名: NotionProp.title(note.content.substring(0, 50) || '无内容'),
      // 关联书籍
      [NOTION_PROPS.NOTE_BOOK]: NotionProp.relation(bookPageId),
      // 笔记类型
      [NOTION_PROPS.NOTE_TYPE]: NotionProp.select(this.noteTypeLabel(note.type)),
      // 内容
      [NOTION_PROPS.NOTE_CONTENT]: NotionProp.richText(note.content),
      // 章节
      [NOTION_PROPS.NOTE_CHAPTER]: NotionProp.richText(note.chapterName),
      // 创建时间
      [NOTION_PROPS.NOTE_CREATED_AT]: NotionProp.date(note.createTime),
    };
  }

  private noteTypeLabel(type: NoteItem['type']): string {
    switch (type) {
      case 'underline':
        return '划线';
      case 'note':
        return '笔记';
      case 'thought':
        return '想法';
      default:
        return type;
    }
  }
}
