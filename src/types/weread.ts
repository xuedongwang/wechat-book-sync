// ============================================================
// 微信读书 API 类型定义（WeChatReading 官方 Skill API）
// 文档: https://github.com/Tencent/WeChatReading
// ============================================================

// ---------- Gateway 通用类型 ----------

/** Gateway 请求体（api_name + 业务参数平铺 + skill_version） */
export interface GatewayRequest {
  api_name: string;
  skill_version: string;
  [key: string]: unknown;
}

/** Gateway 响应（errcode 非 0 时为错误） */
export interface GatewayResponse {
  errcode?: number;
  errmsg?: string;
  upgrade_info?: { message: string };
  [key: string]: unknown;
}

// ---------- /shelf/sync 响应 ----------

/** 书架中的电子书条目 */
export interface ShelfBook {
  bookId: string;
  title: string;
  author: string;
  cover: string;
  category: string;
  readUpdateTime: number;
  updateTime: number;
  finishReading: number; // 1=读完
  isTop: number; // 1=置顶
  secret: number; // 1=私密
}

/** 书架中的专辑/有声书条目 */
export interface ShelfAlbum {
  albumInfo: {
    albumId: string;
    name: string;
    authorName: string;
    cover: string;
    trackCount: number;
    finishStatus: string;
    finish: number; // 1=完结
    payType: number;
    intro: string;
    updateTime: number;
  };
  albumInfoExtra: {
    secret: number;
    lecturePaid: number;
    lectureReadUpdateTime: number;
    isTop: number;
  };
}

/** /shelf/sync 完整响应 */
export interface ShelfSyncResponse extends GatewayResponse {
  books: ShelfBook[];
  albums: ShelfAlbum[];
  mp?: Record<string, unknown>;
  archive?: Array<{ name: string; bookIds: string[] }>;
  bookCount: number;
}

// ---------- /book/info 响应 ----------

/** /book/info 书籍详细信息 */
export interface BookInfoResponse extends GatewayResponse {
  bookId: string;
  title: string;
  author: string;
  translator: string;
  cover: string;
  intro: string;
  category: string;
  publisher: string;
  publishTime: string;
  isbn: string;
  wordCount: number;
  newRating: number; // 百分制 (0-100)
  newRatingCount: number;
  newRatingDetail: Record<string, number>;
}

// ---------- /book/getprogress 响应 ----------

/** /book/getprogress 阅读进度响应 */
export interface BookProgressResponse extends GatewayResponse {
  bookId: string;
  book: {
    chapterUid: number;
    chapterOffset: number;
    progress: number; // 0-100, 100=已读完
    updateTime: number;
    recordReadingTime: number; // 累计阅读时长（秒）
    finishTime?: number; // 读完时间（仅 progress=100 时存在）
    isStartReading: boolean;
  };
  timestamp: number;
}

// ---------- 统一领域模型 ----------

/** 书籍（合并 shelf + info + progress） */
export interface BookItem {
  // 来自 /shelf/sync
  bookId: string;
  title: string;
  author: string;
  cover: string;
  category: string;
  finishReading: boolean;
  isTop: boolean;
  secret: boolean;
  readUpdateTime: string; // ISO 时间

  // 来自 /book/info
  translator: string;
  intro: string;
  publisher: string;
  publishTime: string;
  isbn: string;
  wordCount: number;
  newRating: number; // 百分制
  newRatingCount: number;

  // 来自 /book/getprogress
  readingProgress: number; // 0-100
  totalReadingTime: number; // 累计阅读时长（秒）
  lastReadingTime: string; // 最后阅读时间 ISO
  finishTime: string | null; // 读完时间 ISO
  isStartReading: boolean;
}

// ---------- 笔记相关 ----------

/** 笔记本概览（/user/notebooks 响应） */
export interface NotebookSummary {
  bookId: string;
  book: {
    title: string;
    author: string;
    cover: string;
  };
  reviewCount: number; // 想法/点评数
  noteCount: number; // 划线数
  bookmarkCount: number; // 书签数
  readingProgress: number;
  markedStatus: number; // 1=读完, 0=在读
  sort: number;
}

/** 划线内容（/book/bookmarklist 响应） */
export interface BookmarkItem {
  bookmarkId: string;
  bookId: string;
  chapterUid: number;
  markText: string;
  createTime: number;
  type: number;
  range: string;
  colorStyle: number;
}

/** 想法/点评（/review/list/mine 响应） */
export interface ReviewItem {
  reviewId: string;
  content: string;
  createTime: number;
  star: number; // 0-5, -1=无评分
  chapterName: string;
  isFinish: boolean;
}

/** 统一笔记 */
export interface NoteItem {
  bookId: string;
  bookTitle: string;
  chapterName: string;
  content: string;
  type: 'underline' | 'note' | 'thought';
  createTime: string; // ISO 时间戳
}
