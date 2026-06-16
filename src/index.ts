// ============================================================
// Cloudflare Worker 入口
//
// 功能：
// 1. 通过微信读书 API 获取书架和笔记内容
// 2. 同步书籍和笔记信息到 Notion Database
//
// API 端点：
// - GET  /health              健康检查
// - GET  /shelf               查看书架内容
// - GET  /book/:bookId        查看指定书籍信息
// - GET  /notes/:bookId       查看指定书籍的笔记（格式化）
// - GET  /sync/books          同步所有书籍
// - GET  /sync/notes          同步所有笔记（按书籍遍历）
// - GET  /sync/notes/:bookId  根据 bookId 同步指定书籍笔记
// - GET  /sync/status         查询同步状态（书籍数、笔记数）
//
// Raw API 端点（直接返回原始响应）：
// - GET  /raw/chapter/:bookId     获取章节目录
// - GET  /raw/progress/:bookId    获取阅读进度
// - GET  /raw/bookinfo/:bookId    获取书籍详情
// - GET  /raw/notes/:bookId       获取某本书的笔记
// - GET  /raw/notebooks           获取所有有笔记的书
// - GET  /raw/allnotes            获取所有笔记
// - GET  /raw/userinfo            获取用户信息与阅读统计
// ============================================================

import { Hono } from 'hono';
import { WeReadClient } from './client/weread';
import { NotionService } from './service/notion';
import { SyncEngine } from './service/sync-engine';
import { Logger } from './utils/logger';

// ============================================================
// 环境变量类型
// ============================================================

export interface Env {
  // 微信读书
  // API Key 在 https://weread.qq.com/r/weread-skills 获取
  WEREAD_API_KEY: string;
  // Notion
  // Token 在 https://www.notion.so/my-integrations 创建
  NOTION_TOKEN: string;
  NOTION_DATABASE_ID: string;
  // 配置
  LOG_LEVEL?: string;
  CRON_SYNC_ENABLED?: boolean; // 控制定时任务开关
  NOTION_NOTE_DATABASE_ID?: string; // 笔记 Database ID（可选）
}

// ============================================================
// Hono App
// ============================================================

const app = new Hono<{ Bindings: Env }>();
const log = new Logger('Worker');

// ---------- 健康检查 ----------

app.get('/health', (c) => {
  return c.json({
    status: 'ok',
    service: 'weread-notion-sync',
    timestamp: new Date().toISOString(),
  });
});

// ---------- 书架接口 ----------

// 查看书架内容
app.get('/shelf', async (c) => {
  try {
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const books = await client.getBookshelf();
    return c.json({
      success: true,
      count: books.length,
      books,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ success: false, error: message }, 500);
  }
});

// 查看指定书籍信息
app.get('/book/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const books = await client.getBookshelf();
    const book = books.find((b) => b.bookId === bookId);
    if (!book) {
      return c.json({ success: false, error: `未找到 bookId=${bookId} 的书籍` }, 404);
    }
    return c.json({ success: true, book });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ success: false, error: message }, 500);
  }
});

// 查看指定书籍的笔记
app.get('/notes/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });

    // 获取书籍标题
    const notebooks = await client.getNotebooks();
    const notebook = notebooks.find((nb) => nb.bookId === bookId);
    const bookTitle = notebook?.book.title ?? '未知书籍';

    // 获取笔记
    const notes = await client.getNotes(bookId, bookTitle);
    return c.json({
      success: true,
      bookId,
      bookTitle,
      count: notes.length,
      notes,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ success: false, error: message }, 500);
  }
});

// ---------- Raw API（直接返回原始响应） ----------

// 获取章节目录
app.get('/raw/chapter/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getChapterInfoRaw(bookId);
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// 获取阅读进度
app.get('/raw/progress/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getProgressRaw(bookId);
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// 获取书籍详情
app.get('/raw/bookinfo/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getBookInfoRaw(bookId);
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// 获取某本书的笔记（原始响应）
app.get('/raw/notes/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getBookNotesRaw(bookId);
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// 获取所有有笔记的书
app.get('/raw/notebooks', async (c) => {
  try {
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getNotebooksRaw();
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// 获取所有笔记（遍历所有有笔记的书籍）
app.get('/raw/allnotes', async (c) => {
  try {
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getAllNotesRaw();
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// 获取用户信息与阅读统计
app.get('/raw/userinfo', async (c) => {
  try {
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getUserInfoRaw();
    return c.json(data);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ error: message }, 500);
  }
});

// ---------- 同步接口 ----------

// 同步所有书籍
app.get('/sync/books', async (c) => {
  try {
    const engine = createSyncEngine(c.env);
    const result = await engine.syncBooks();
    return c.json({
      success: true,
      ...result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('书籍同步失败', message);
    console.log(error);

    if (message.includes('正在进行中')) {
      return c.json({ success: false, error: message }, 409);
    }
    return c.json({ success: false, error: message }, 500);
  }
});

// 同步所有笔记（按书籍遍历）
app.get('/sync/notes', async (c) => {
  try {
    const engine = createSyncEngine(c.env);
    const result = await engine.syncNotes();
    return c.json({
      success: true,
      ...result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error('笔记同步失败', message);

    if (message.includes('正在进行中')) {
      return c.json({ success: false, error: message }, 409);
    }
    return c.json({ success: false, error: message }, 500);
  }
});

// 根据 bookId 同步指定书籍的笔记
app.get('/sync/notes/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const engine = createSyncEngine(c.env);
    const result = await engine.syncNotesByBookId(bookId);
    return c.json({
      success: true,
      bookId,
      ...result,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    log.error(`笔记同步失败 (bookId=${c.req.param('bookId')})`, message);

    if (message.includes('正在进行中')) {
      return c.json({ success: false, error: message }, 409);
    }
    return c.json({ success: false, error: message }, 500);
  }
});

// 查询同步状态（书籍数、笔记数）
app.get('/sync/status', async (c) => {
  try {
    const engine = createSyncEngine(c.env);
    const status = await engine.getSyncStatus();

    return c.json(status);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return c.json({ success: false, error: message }, 500);
  }
});

// ============================================================
// Cron Trigger
// ============================================================

async function handleScheduled(env: Env): Promise<void> {
  if (env.CRON_SYNC_ENABLED === false) {
    log.info('定时同步已关闭（CRON_SYNC_ENABLED=false），跳过');
    return;
  }

  log.info('Cron 触发同步...');
  try {
    const engine = createSyncEngine(env);
    const result = await engine.syncBooks();
    log.info('Cron 同步完成', result);
  } catch (error) {
    log.error('Cron 同步失败', error);
  }
}

// ============================================================
// 工厂函数
// ============================================================

function createSyncEngine(env: Env): SyncEngine {
  const wereadClient = new WeReadClient({
    apiKey: env.WEREAD_API_KEY,
  });

  const notionService = new NotionService(
    env.NOTION_TOKEN,
    env.NOTION_DATABASE_ID,
    env.NOTION_NOTE_DATABASE_ID
  );

  return new SyncEngine(wereadClient, notionService);
}

// ============================================================
// 导出
// ============================================================

export default {
  fetch: app.fetch,
  async scheduled(
    _event: ScheduledEvent,
    env: Env,
    ctx: ExecutionContext
  ): Promise<void> {
    ctx.waitUntil(handleScheduled(env));
  },
};
