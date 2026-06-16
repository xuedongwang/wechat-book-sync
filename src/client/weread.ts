// ============================================================
// 微信读书 API 客户端（WeChatReading 官方 Skill API）
//
// 通过官方 API Gateway 获取数据
// Gateway: POST https://i.weread.qq.com/api/agent/gateway
// 文档: https://github.com/Tencent/WeChatReading
// ============================================================

import type {
  BookItem,
  GatewayRequest,
  GatewayResponse,
  ShelfSyncResponse,
  BookInfoResponse,
  BookProgressResponse,
  NotebookSummary,
  BookmarkItem,
  ReviewItem,
  NoteItem,
} from '../types/weread';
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
  // 公开接口
  // ============================================================

  /**
   * 获取书架上所有书籍（含详细信息和阅读进度）
   *
   * 流程：
   * 1. 调 /shelf/sync 获取书架书籍列表
   * 2. 对每本书调 /book/info 获取详细信息（译者、出版社、ISBN、评分等）
   * 3. 对每本书调 /book/getprogress 获取阅读进度
   */
  async getBookshelf(): Promise<BookItem[]> {
    log.info('获取书架...');

    // 1. 获取书架
    const shelfData = await this.request<ShelfSyncResponse>('/shelf/sync', {});
    const shelfBooks = shelfData.books ?? [];
    log.info(`书架上有 ${shelfBooks.length} 本电子书`);

    // 2. 获取每本书的详细信息和阅读进度
    const books: BookItem[] = [];

    for (const shelfBook of shelfBooks) {
      try {
        // 并行请求 info 和 progress
        const [infoData, progressData] = await Promise.all([
          this.request<BookInfoResponse>('/book/info', { bookid: shelfBook.bookId }),
          this.request<BookProgressResponse>('/book/getprogress', { bookid: shelfBook.bookId }),
        ]);

        const book = this.mergeBookData(shelfBook, infoData, progressData);
        books.push(book);
      } catch (error) {
        // 某本书获取失败不影响其他书
        const msg = error instanceof Error ? error.message : String(error);
        log.error(`获取书籍详情失败: ${shelfBook.title} (${shelfBook.bookId}) - ${msg}`);

        // 使用书架基本信息作为降级
        books.push(this.mergeBookData(shelfBook, null, null));
      }
    }

    log.info(`获取到 ${books.length} 本书的完整信息`);
    return books;
  }

  // ============================================================
  // 笔记获取
  // ============================================================

  /**
   * 获取有笔记的书籍列表（笔记本概览）
   *
   * 调用 /user/notebooks，返回每本书的笔记数量统计
   */
  async getNotebooks(): Promise<NotebookSummary[]> {
    log.info('获取笔记本列表...');
    const data = await this.request<{ notebooks: NotebookSummary[] }>(
      '/user/notebooks',
      {}
    );
    const notebooks = data.notebooks ?? [];
    log.info(`共 ${notebooks.length} 本书有笔记`);
    return notebooks;
  }

  /**
   * 获取指定书籍的划线标注
   *
   * 调用 /book/bookmarklist
   */
  async getBookmarks(bookId: string): Promise<BookmarkItem[]> {
    const data = await this.request<{ items: BookmarkItem[] }>(
      '/book/bookmarklist',
      { bookid: bookId }
    );
    return data.items ?? [];
  }

  /**
   * 获取指定书籍的想法/点评
   *
   * 调用 /review/list/mine
   */
  async getReviews(bookId: string): Promise<ReviewItem[]> {
    const data = await this.request<{ reviews: ReviewItem[] }>(
      '/review/list/mine',
      { bookid: bookId }
    );
    return data.reviews ?? [];
  }

  /**
   * 获取指定书籍的所有笔记（聚合划线 + 想法）
   *
   * 将 BookmarkItem 和 ReviewItem 统一转换为 NoteItem
   */
  async getNotes(bookId: string, bookTitle: string): Promise<NoteItem[]> {
    const [bookmarks, reviews] = await Promise.all([
      this.getBookmarks(bookId),
      this.getReviews(bookId),
    ]);

    const notes: NoteItem[] = [];

    // 划线 → NoteItem (type: 'underline')
    for (const bm of bookmarks) {
      notes.push({
        bookId,
        bookTitle,
        chapterName: '', // 划线 API 不返回章节名，留空
        content: bm.markText,
        type: 'underline',
        createTime: bm.createTime
          ? new Date(bm.createTime * 1000).toISOString()
          : '',
      });
    }

    // 想法/点评 → NoteItem (type: 'thought')
    for (const rv of reviews) {
      if (rv.content) {
        notes.push({
          bookId,
          bookTitle,
          chapterName: rv.chapterName ?? '',
          content: rv.content,
          type: 'thought',
          createTime: rv.createTime
            ? new Date(rv.createTime * 1000).toISOString()
            : '',
        });
      }
    }

    log.info(
      `${bookTitle}: ${bookmarks.length} 条划线, ${reviews.length} 条想法, 共 ${notes.length} 条笔记`
    );
    return notes;
  }

  // ============================================================
  // Raw API（直接返回原始响应，不做处理）
  // ============================================================

  /**
   * 获取书籍章节目录（原始响应）
   */
  async getChapterInfoRaw(bookId: string): Promise<unknown> {
    return this.request('/book/chapterInfo', { bookid: bookId });
  }

  /**
   * 获取阅读进度（原始响应）
   */
  async getProgressRaw(bookId: string): Promise<unknown> {
    return this.request('/book/getprogress', { bookid: bookId });
  }

  /**
   * 获取书籍详情（原始响应）
   */
  async getBookInfoRaw(bookId: string): Promise<unknown> {
    return this.request('/book/info', { bookid: bookId });
  }

  /**
   * 获取指定书籍的笔记（原始响应，包含划线和想法）
   */
  async getBookNotesRaw(bookId: string): Promise<unknown> {
    const [bookmarks, reviews] = await Promise.all([
      this.request('/book/bookmarklist', { bookid: bookId }),
      this.request('/review/list/mine', { bookid: bookId }),
    ]);
    return { bookmarks, reviews };
  }

  /**
   * 获取所有有笔记的书籍（原始响应）
   */
  async getNotebooksRaw(): Promise<unknown> {
    return this.request('/user/notebooks', {});
  }

  /**
   * 获取所有笔记（原始响应，遍历所有有笔记的书籍）
   */
  async getAllNotesRaw(): Promise<unknown> {
    const notebooksData = await this.request<{ notebooks: NotebookSummary[] }>(
      '/user/notebooks',
      {}
    );
    const notebooks = notebooksData.notebooks ?? [];

    const allNotes: Array<{ bookId: string; bookTitle: string; bookmarks: unknown; reviews: unknown }> = [];

    for (const nb of notebooks) {
      const [bookmarks, reviews] = await Promise.all([
        this.request('/book/bookmarklist', { bookid: nb.bookId }),
        this.request('/review/list/mine', { bookid: nb.bookId }),
      ]);
      allNotes.push({
        bookId: nb.bookId,
        bookTitle: nb.book.title,
        bookmarks,
        reviews,
      });
    }

    return { notebooks: notebooksData, notes: allNotes };
  }

  /**
   * 获取用户信息与阅读统计（原始响应）
   */
  async getUserInfoRaw(): Promise<unknown> {
    return this.request('/web/userInfo', {});
  }

  // ============================================================
  // Gateway 调用
  // ============================================================

  /**
   * 调用微信读书 API Gateway
   *
   * 请求格式：
   * - POST https://i.weread.qq.com/api/agent/gateway
   * - Headers: Authorization: Bearer {apiKey}
   * - Body: { api_name, skill_version, ...业务参数 }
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

    const response = await fetch(this.gatewayUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new Error(
        `WeChatReading API 失败: ${response.status} ${response.statusText} - ${text}`
      );
    }

    const data = (await response.json()) as T;

    // 检查业务错误
    if (data.errcode && data.errcode !== 0) {
      throw new Error(`WeChatReading API 错误: ${data.errcode} - ${data.errmsg ?? '未知错误'}`);
    }

    // 检查升级通知
    if (data.upgrade_info) {
      log.warn(`微信读书 Skill 需要升级: ${data.upgrade_info.message}`);
    }

    return data;
  }

  // ============================================================
  // 数据合并
  // ============================================================

  /**
   * 合并书架、书籍详情、阅读进度数据
   */
  private mergeBookData(
    shelf: { bookId: string; title: string; author: string; cover: string; category: string; readUpdateTime: number; finishReading: number; isTop: number; secret: number },
    info: BookInfoResponse | null,
    progress: BookProgressResponse | null
  ): BookItem {
    return {
      // 来自 /shelf/sync
      bookId: shelf.bookId,
      title: shelf.title,
      author: shelf.author,
      cover: shelf.cover,
      category: shelf.category,
      finishReading: shelf.finishReading === 1,
      isTop: shelf.isTop === 1,
      secret: shelf.secret === 1,
      readUpdateTime: shelf.readUpdateTime
        ? new Date(shelf.readUpdateTime * 1000).toISOString()
        : '',

      // 来自 /book/info
      translator: info?.translator ?? '',
      intro: info?.intro ?? '',
      publisher: info?.publisher ?? '',
      publishTime: info?.publishTime ?? '',
      isbn: info?.isbn ?? '',
      wordCount: info?.wordCount ?? 0,
      newRating: info?.newRating ?? 0,
      newRatingCount: info?.newRatingCount ?? 0,

      // 来自 /book/getprogress
      readingProgress: progress?.book?.progress ?? 0,
      totalReadingTime: progress?.book?.recordReadingTime ?? 0,
      lastReadingTime: progress?.book?.updateTime
        ? new Date(progress.book.updateTime * 1000).toISOString()
        : '',
      finishTime: progress?.book?.finishTime
        ? new Date(progress.book.finishTime * 1000).toISOString()
        : null,
      isStartReading: progress?.book?.isStartReading ?? false,
    };
  }
}
