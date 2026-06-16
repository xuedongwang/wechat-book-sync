// ============================================================
// 同步引擎
// ============================================================

import type { BookItem } from '../types/weread';
import type { SyncResult } from '../types/common';
import type { WeReadClient } from '../client/weread';
import type { NotionService } from '../service/notion';
import { sleep } from '../utils';
import { Logger } from '../utils/logger';
import { ProgressLogger } from '../utils/progress';

const log = new Logger('SyncEngine');

/** Notion API 限速间隔（ms），确保 < 3 req/s */
const NOTION_RATE_LIMIT_MS = 350;

/**
 * 模块级同步锁
 *
 * Workers 是单线程事件循环，模块级变量在同一 isolate 生命周期内有效。
 * 当 Worker 被回收（idle / crash）后变量自动重置，无需手动恢复。
 */
let isSyncing = false;
let isNoteSyncing = false;

export class SyncEngine {
  private wereadClient: WeReadClient;
  private notionService: NotionService;

  constructor(wereadClient: WeReadClient, notionService: NotionService) {
    this.wereadClient = wereadClient;
    this.notionService = notionService;
  }

  // ============================================================
  // 书架同步
  // ============================================================

  /**
   * 同步书架书籍到 Notion
   *
   * 流程：
   * 1. 从微信读书获取书架（含详细信息和阅读进度）
   * 2. 查询 Notion 已有书籍
   * 3. 分类：新增 vs 更新
   * 4. 批量创建/更新
   */
  async syncBooks(): Promise<SyncResult> {
    const startTime = Date.now();

    if (isSyncing) {
      throw new Error('同步正在进行中，请稍后再试');
    }
    isSyncing = true;

    try {
      // 1. 获取微信读书书架（含详细信息）
      const books = await this.wereadClient.getBookshelf();
      log.info(`微信读书书架: ${books.length} 本书`);

      // 2. 查询 Notion 已有书籍
      const existingBooks = await this.notionService.getExistingBooks();

      log.info(`Notion 已有书籍: ${existingBooks.size} 本书`);

      // 3. 分类: 新增 vs 更新
      const newBooks: BookItem[] = [];
      const updateBooks: Array<{ book: BookItem; pageId: string }> = [];

      for (const book of books) {
        const existingPageId = existingBooks.get(book.bookId);
        if (existingPageId) {
          updateBooks.push({ book, pageId: existingPageId });
        } else {
          newBooks.push(book);
        }
      }

      const totalToProcess = newBooks.length + updateBooks.length;
      log.info(
        `分类完成: 新增 ${newBooks.length}, 更新 ${updateBooks.length}, 共 ${totalToProcess} 本待处理`
      );

      // 4. 批量创建新书籍
      const created = await this.processBatch(
        newBooks,
        '新增',
        async (book) => {
          await this.notionService.createBook(book);
        },
        (book) => book.title
      );

      // 5. 批量更新已有书籍
      const updated = await this.processBatch(
        updateBooks,
        '更新',
        async ({ book, pageId }) => {
          await this.notionService.updateBook(pageId, book);
        },
        ({ book }) => book.title
      );

      // 6. 构建结果
      const failed = books.length - created.success - updated.success;

      const result: SyncResult = {
        total: books.length,
        created: created.success,
        updated: updated.success,
        failed: failed + created.failed + updated.failed,
        errors: [...created.errors, ...updated.errors],
        duration: Date.now() - startTime,
      };

      log.info(
        `同步完成: ${result.created} 新增, ${result.updated} 更新, ${result.failed} 失败, 耗时 ${result.duration}ms`
      );

      return result;
    } finally {
      isSyncing = false;
    }
  }

  // ============================================================
  // 笔记同步
  // ============================================================

  /**
   * 同步所有书籍的笔记
   *
   * 流程：
   * 1. 获取有笔记的书籍列表（笔记本概览）
   * 2. 获取 Notion 中已有的书籍（用于 relation 关联）
   * 3. 逐本同步笔记
   */
  async syncNotes(): Promise<SyncResult> {
    const startTime = Date.now();

    if (isNoteSyncing) {
      throw new Error('笔记同步正在进行中，请稍后再试');
    }
    isNoteSyncing = true;

    try {
      // 1. 获取有笔记的书籍列表
      const notebooks = await this.wereadClient.getNotebooks();
      log.info(`共 ${notebooks.length} 本书有笔记需要同步`);

      // 2. 获取 Notion 中已有的书籍（bookId -> pageId）
      const existingBooks = await this.notionService.getExistingBooks();

      let totalCreated = 0;
      let totalFailed = 0;
      const allErrors: string[] = [];

      // 3. 逐本同步
      for (const notebook of notebooks) {
        const bookPageId = existingBooks.get(notebook.bookId);
        if (!bookPageId) {
          log.warn(
            `跳过 ${notebook.book.title}：Notion 中无此书记录，请先同步书籍`
          );
          continue;
        }

        try {
          const result = await this.syncNotesForBook(
            notebook.bookId,
            notebook.book.title,
            bookPageId
          );
          totalCreated += result.created;
          totalFailed += result.failed;
          allErrors.push(...result.errors);
        } catch (error) {
          const msg = error instanceof Error ? error.message : String(error);
          log.error(`同步 ${notebook.book.title} 笔记失败: ${msg}`);
          totalFailed++;
          allErrors.push(`${notebook.book.title}: ${msg}`);
        }
      }

      const result: SyncResult = {
        total: notebooks.length,
        created: totalCreated,
        updated: 0, // 笔记暂不支持更新
        failed: totalFailed,
        errors: allErrors,
        duration: Date.now() - startTime,
      };

      log.info(
        `笔记同步完成: ${result.created} 新增, ${result.failed} 失败, 耗时 ${result.duration}ms`
      );
      return result;
    } finally {
      isNoteSyncing = false;
    }
  }

  /**
   * 同步指定 bookId 的笔记
   */
  async syncNotesByBookId(bookId: string): Promise<SyncResult> {
    if (isNoteSyncing) {
      throw new Error('笔记同步正在进行中，请稍后再试');
    }
    isNoteSyncing = true;

    try {
      // 1. 获取 Notion 中已有的书籍
      const existingBooks = await this.notionService.getExistingBooks();
      const bookPageId = existingBooks.get(bookId);
      if (!bookPageId) {
        throw new Error(
          `Notion 中无 bookId=${bookId} 的书记录，请先同步书籍`
        );
      }

      // 2. 获取书籍标题（从笔记本列表获取）
      const notebooks = await this.wereadClient.getNotebooks();
      const notebook = notebooks.find((nb) => nb.bookId === bookId);
      const bookTitle = notebook?.book.title ?? '未知书籍';

      // 3. 同步笔记
      return await this.syncNotesForBook(bookId, bookTitle, bookPageId);
    } finally {
      isNoteSyncing = false;
    }
  }

  /**
   * 同步单本书的笔记（内部方法）
   */
  private async syncNotesForBook(
    bookId: string,
    bookTitle: string,
    bookPageId: string
  ): Promise<SyncResult> {
    const startTime = Date.now();

    // 1. 获取微信读书中的笔记
    const notes = await this.wereadClient.getNotes(bookId, bookTitle);
    if (notes.length === 0) {
      return {
        total: 0,
        created: 0,
        updated: 0,
        failed: 0,
        errors: [],
        duration: Date.now() - startTime,
      };
    }

    // 2. 获取 Notion 中已有的笔记（用于去重）
    const existingNotes = await this.notionService.getExistingNotes();

    // 3. 过滤出新增的笔记
    const newNotes = notes.filter((note) => {
      const key = note.content.substring(0, 100).trim();
      return !existingNotes.has(key);
    });

    log.info(
      `${bookTitle}: 共 ${notes.length} 条笔记, 已有 ${existingNotes.size} 条, 新增 ${newNotes.length} 条`
    );

    // 4. 批量创建新笔记
    const created = await this.processBatch(
      newNotes,
      `笔记同步(${bookTitle})`,
      async (note) => {
        await this.notionService.createNote(note, bookPageId);
      },
      (note) => note.content.substring(0, 30)
    );

    return {
      total: notes.length,
      created: created.success,
      updated: 0,
      failed: created.failed,
      errors: created.errors,
      duration: Date.now() - startTime,
    };
  }

  // ============================================================
  // 同步状态（从 Notion 反查）
  // ============================================================

  /**
   * 查询同步状态（书籍数 + 笔记数）
   */
  async getSyncStatus(): Promise<{
    totalBooks: number;
    totalNotes: number;
  }> {
    const [{ totalBooks }, totalNotes] = await Promise.all([
      this.notionService.getLatestSyncInfo(),
      this.notionService.getNoteCount(),
    ]);
    return { totalBooks, totalNotes };
  }

  // ============================================================
  // 内部方法
  // ============================================================

  /**
   * 批量处理，带进度条、限速和错误隔离
   */
  private async processBatch<T>(
    items: T[],
    phaseName: string,
    processor: (item: T) => Promise<void>,
    getLabel: (item: T) => string
  ): Promise<{ success: number; failed: number; errors: string[] }> {
    let success = 0;
    let failed = 0;
    const errors: string[] = [];

    if (items.length === 0) {
      log.info(`${phaseName}: 0 项，跳过`);
      return { success: 0, failed: 0, errors: [] };
    }

    const progress = new ProgressLogger(phaseName, items.length);
    log.info(`${phaseName}: 共 ${items.length} 本`);

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const label = getLabel(item);

      try {
        await processor(item);
        success++;
        progress.update(i + 1, `✓ ${label}`);
      } catch (error) {
        failed++;
        const msg = error instanceof Error ? error.message : String(error);
        errors.push(msg);
        progress.update(i + 1, `✗ ${label} — ${msg}`);
      }
      // Notion API 限速
      if (i < items.length - 1) {
        await sleep(NOTION_RATE_LIMIT_MS);
      }
    }

    return { success, failed, errors };
  }
}
