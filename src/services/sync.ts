// ============================================================
// 微信读书 → Notion 同步服务
//
// 从微信读书书架获取所有书籍及其详情，同步到 Notion 数据库
// ============================================================

import { WeReadClient } from '../client/weread';
import { NotionClient } from '../client/notion';
import { Logger } from '../utils/logger';

const log = new Logger('Sync');

/** 同步单本书籍的批次间隔（毫秒），避免触发 API 速率限制 */
const BATCH_DELAY_MS = 1000;

// ============================================================
// 同步结果
// ============================================================

export interface SyncResult {
  total: number;
  created: number;
  updated: number;
  failed: number;
  errors: Array<{ bookId: string; title: string; message: string }>;
}

// ============================================================
// 主同步流程
// ============================================================

/**
 * 同步微信读书书架到 Notion 数据库
 *
 * 流程：
 * 1. 获取书架列表
 * 2. 逐本获取完整详情（书籍信息、进度、划线、笔记）
 * 3. 在 Notion 中按书籍ID查重，不存在则创建，已存在则更新
 */
export async function syncShelfToNotion(
  weread: WeReadClient,
  notion: NotionClient
): Promise<SyncResult> {
  const result: SyncResult = {
    total: 0,
    created: 0,
    updated: 0,
    failed: 0,
    errors: [],
  };

  // ---------- 1. 获取书架 ----------

  log.info('获取微信读书书架...');
  const shelfRaw = (await weread.getShelfRaw()) as Record<string, unknown>;
  const books = (shelfRaw.books ?? shelfRaw.shelves ?? []) as unknown[];

  if (!Array.isArray(books) || books.length === 0) {
    log.warn('书架为空或数据结构异常');
    return result;
  }

  result.total = books.length;
  log.info(`书架共 ${books.length} 本书，开始同步...`);

  // ---------- 2. 逐本同步 ----------

  for (let i = 0; i < books.length; i++) {
    const shelfBook = books[i] as Record<string, unknown>;
    const bookId = String(shelfBook.bookId ?? shelfBook.book_id ?? '');
    const title = String(shelfBook.title ?? '未知书籍');

    if (!bookId) {
      log.warn(`跳过无 bookId 的条目: ${title}`);
      result.failed++;
      result.errors.push({
        bookId: '',
        title,
        message: '缺少 bookId',
      });
      continue;
    }

    try {
      log.info(`[${i + 1}/${books.length}] 同步: ${title}`);

      // 获取完整详情（并行拉取 5 个 API）
      const detail = (await weread.getBookDetailRaw(bookId)) as Record<
        string,
        unknown
      >;

      // 构建 Notion 属性
      const properties = buildNotionProperties(
        detail.bookInfo as Record<string, unknown> | undefined,
        detail.progress as Record<string, unknown> | undefined,
        shelfBook
      );

      const coverUrl = getString(
        detail.bookInfo as Record<string, unknown> | undefined,
        'cover',
        getString(shelfBook, 'cover')
      );

      // 查重
      const existingPageId = await notion.findPageByBookId(bookId);

      if (existingPageId) {
        await notion.updatePage(existingPageId, properties, coverUrl);
        result.updated++;
        log.info(`  ✓ 已更新: ${title}`);
      } else {
        await notion.createPage(properties, coverUrl);
        result.created++;
        log.info(`  ✓ 已创建: ${title}`);
      }
    } catch (error) {
      const message =
        error instanceof Error ? error.message : String(error);
      log.error(`  ✗ 同步失败: ${title} - ${message}`);
      result.failed++;
      result.errors.push({ bookId, title, message });
    }

    // 批次间隔
    if (i < books.length - 1) {
      await delay(BATCH_DELAY_MS);
    }
  }

  log.info(
    `同步完成: 共${result.total}本, 创建${result.created}, ` +
      `更新${result.updated}, 失败${result.failed}`
  );

  return result;
}

// ============================================================
// 属性映射
// ============================================================

/**
 * 将微信读书原始数据映射为 Notion 数据库属性
 *
 * 字段映射：
 * ┌──────────────┬───────────────────┬──────────────┐
 * │ Notion 属性  │ WeRead 字段       │ Notion 类型  │
 * ├──────────────┼───────────────────┼──────────────┤
 * │ 书名         │ title             │ title        │
 * │ 书籍ID       │ bookId            │ rich_text    │
 * │ 作者         │ author            │ rich_text    │
 * │ 分类         │ category          │ select       │
 * │ 阅读状态     │ 根据进度推算       │ status       │
 * │ 阅读进度     │ readingProgress   │ number       │
 * │ 上次阅读时间 │ lastReadingTime   │ date         │
 * │ 累计阅读时长 │ totalReadingTime  │ number       │
 * │ 阅读完成时间 │ finishTime        │ date         │
 * │ 书籍评分     │ newRating         │ number       │
 * │ 评分人数     │ newRatingCount    │ number       │
 * │ 出版社       │ publisher         │ rich_text    │
 * │ 出版时间     │ publishTime       │ date         │
 * │ ISBN         │ isbn              │ rich_text    │
 * │ 封面         │ cover             │ files        │
 * │ 翻译者       │ translator        │ rich_text    │
 * │ 简介         │ intro             │ rich_text    │
 * └──────────────┴───────────────────┴──────────────┘
 */
function buildNotionProperties(
  bookInfo: Record<string, unknown> | undefined,
  progress: Record<string, unknown> | undefined,
  shelfBook: Record<string, unknown>
): Record<string, unknown> {
  // 优先从 bookInfo 取值，fallback 到 shelfBook
  const book = { ...shelfBook, ...(bookInfo ?? {}) };

  const readingProgress = getNum(progress, 'readingProgress', 0) ?? 0;

  const properties: Record<string, unknown> = {
    // ---- 标题 ----
    书名: {
      title: [
        {
          text: {
            content: getString(book, 'title', '未知书籍'),
          },
        },
      ],
    },

    // ---- 基本信息 ----
    书籍ID: richText(String(getString(book, 'bookId', ''))),
    作者: richText(getString(book, 'author')),
    翻译者: richText(getString(book, 'translator')),
    出版社: richText(getString(book, 'publisher')),
    ISBN: richText(getString(book, 'isbn')),
    简介: richText(truncate(getString(book, 'intro'), 2000)),

    // ---- 分类（select 属性）----
    分类: selectOption(getString(book, 'category')),

    // ---- 出版时间（date 属性）----
    ...(buildDateProp('出版时间', getString(book, 'publishTime'))),

    // ---- 阅读状态（status 选项名需与 Notion 数据库配置一致）----
    阅读状态: {
      status: {
        name: mapReadingStatus(readingProgress),
      },
    },

    // ---- 阅读数据 ----
    阅读进度: { number: readingProgress },
    累计阅读时长: { number: getNum(progress, 'totalReadingTime') ?? 0 },

    // ---- 封面（files 属性）----
    封面: buildFilesProp(getString(book, 'cover')),
  };

  // ---- 日期字段（可选） ----
  const lastReadingTime = getString(progress, 'lastReadingTime');
  const lastReadingDate = parseNotionDate(lastReadingTime);
  if (lastReadingDate) {
    properties['上次阅读时间'] = {
      date: { start: lastReadingDate },
    };
  }

  const finishTime = getString(progress, 'finishTime');
  const finishDate = parseNotionDate(finishTime);
  if (finishDate) {
    properties['阅读完成时间'] = {
      date: { start: finishDate },
    };
  }

  // ---- 评分 ----
  const rating = getNum(book, 'newRating');
  if (rating !== null) {
    properties['书籍评分'] = { number: rating };
  }

  // ---- 评分人数 ----
  const ratingCount = getNum(book, 'newRatingCount');
  if (ratingCount !== null) {
    properties['评分人数'] = { number: ratingCount };
  }

  return properties;
}

// ============================================================
// 辅助函数
// ============================================================

/** 映射阅读进度到状态名称 */
function mapReadingStatus(progress: number): string {
  if (progress >= 100) return '已读完';
  if (progress > 0) return '正在读';
  return '计划中';
}

/** 构建 Notion rich_text 属性 */
function richText(value: string): { rich_text: Array<{ text: { content: string } }> } {
  return {
    rich_text: value
      ? [{ text: { content: value } }]
      : [],
  };
}

/** 构建 Notion select 属性（空值返回空选项列表） */
function selectOption(value: string): { select: { name: string } | null } {
  return {
    select: value ? { name: value } : null,
  };
}

/** 构建 Notion date 属性（空值返回空对象，用展开运算符忽略） */
function buildDateProp(
  key: string,
  value: string
): Record<string, { date: { start: string } }> {
  if (!value) return {};
  const formatted = parseNotionDate(value);
  if (!formatted) return {};
  return { [key]: { date: { start: formatted } } };
}

/** 构建 Notion files 属性（外部 URL） */
function buildFilesProp(
  url: string
): { files: Array<{ type: 'external'; external: { url: string }; name: string }> } {
  return {
    files: url
      ? [{ type: 'external', external: { url }, name: 'cover' }]
      : [],
  };
}

/** 解析日期字符串为 Notion 格式（YYYY-MM-DD） */
function parseNotionDate(value: string): string | null {
  if (!value) return null;

  // 尝试直接解析 ISO 格式
  const trimmed = value.trim();

  // "2020-01-15" 或 "2020-01-15T..."
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    return trimmed.slice(0, 10);
  }

  // "2020-01" → "2020-01-01"
  if (/^\d{4}-\d{2}$/.test(trimmed)) {
    return `${trimmed}-01`;
  }

  // "2020" → "2020-01-01"
  if (/^\d{4}$/.test(trimmed)) {
    return `${trimmed}-01-01`;
  }

  // "2020年01月" / "2020年1月"
  const cnMatch = trimmed.match(/(\d{4})\D+(\d{1,2})/);
  if (cnMatch) {
    return `${cnMatch[1]}-${cnMatch[2].padStart(2, '0')}-01`;
  }

  // Unix 时间戳（秒）
  const num = Number(trimmed);
  if (!isNaN(num) && num > 1_000_000_000) {
    return new Date(num * 1000).toISOString().slice(0, 10);
  }

  return null;
}

/** 安全获取字符串 */
function getString(
  obj: Record<string, unknown> | undefined,
  key: string,
  fallback = ''
): string {
  const val = obj?.[key];
  if (val === null || val === undefined) return fallback;
  return String(val);
}

/** 安全获取数字 */
function getNum(
  obj: Record<string, unknown> | undefined,
  key: string,
  fallback: number | null = null
): number | null {
  const val = obj?.[key];
  if (val === null || val === undefined) return fallback;
  const num = Number(val);
  return isNaN(num) ? fallback : num;
}

/** 截断字符串（Notion rich_text 有 2000 字符限制） */
function truncate(str: string, maxLen: number): string {
  if (!str || str.length <= maxLen) return str;
  return str.slice(0, maxLen - 3) + '...';
}

/** 延迟指定毫秒 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
