// ============================================================
// Cloudflare Worker 入口
//
// 功能：
// 通过微信读书 API 获取书架、书籍、笔记等数据
//
// API 端点（全部 GET，直接返回原始响应）：
// - GET /shelf              获取书架
// - GET /book/:bookId       获取书籍信息
// - GET /book-detail/:bookId 获取书籍完整详情（书籍信息+章节+进度+划线+笔记）
// - GET /chapter/:bookId    获取章节目录
// - GET /progress/:bookId   获取阅读进度
// - GET /notes/:bookId      获取所有个人内容（划线、想法、点评、书评）
// - GET /userinfo           获取用户信息和阅读统计
// - POST /sync              同步书架到 Notion 数据库
// ============================================================

import { Hono } from 'hono';
import { WeReadClient } from './client/weread';
import { NotionClient } from './client/notion';
import { syncShelfToNotion } from './services/sync';
import { Logger } from './utils/logger';

// ============================================================
// 环境变量类型
// ============================================================

export interface Env {
  // 微信读书
  // API Key 在 https://weread.qq.com/r/weread-skills 获取
  WEREAD_API_KEY: string;
  // Notion
  // Integration Token，在 https://www.notion.so/my-integrations 获取
  NOTION_API_KEY: string;
  // 目标数据库 ID（在 Notion 数据库 URL 中获取）
  NOTION_DATABASE_ID: string;
  // 配置
  LOG_LEVEL?: string;
}

// ============================================================
// Hono App
// ============================================================

const app = new Hono<{ Bindings: Env }>();
const log = new Logger('Worker');

// ---------- 通用错误处理 ----------

function handleError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  log.error('请求失败', message);
  return { error: message };
}

// ---------- API 端点 ----------

// 获取书架
app.get('/shelf', async (c) => {
  try {
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getShelfRaw();
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 获取书籍信息
app.get('/book/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getBookInfoRaw(bookId);
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 获取章节目录
app.get('/chapter/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getChapterInfoRaw(bookId);
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 获取阅读进度
app.get('/progress/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getProgressRaw(bookId);
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 获取书籍完整详情（书籍信息 + 章节 + 进度 + 划线 + 个人笔记）
app.get('/book-detail/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getBookDetailRaw(bookId);
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 获取所有个人内容（划线、想法、章节点评、整本书评）
app.get('/notes/:bookId', async (c) => {
  try {
    const bookId = c.req.param('bookId');
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getNotesRaw(bookId);
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 获取用户信息和阅读统计
app.get('/userinfo', async (c) => {
  try {
    const client = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const data = await client.getUserInfoRaw();
    return c.json(data);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// 同步微信读书书架到 Notion 数据库
app.get('/sync', async (c) => {
  try {
    const weread = new WeReadClient({ apiKey: c.env.WEREAD_API_KEY });
    const notion = new NotionClient({
      apiKey: c.env.NOTION_API_KEY,
      databaseId: c.env.NOTION_DATABASE_ID,
    });

    log.info('开始同步微信读书 → Notion...');
    const result = await syncShelfToNotion(weread, notion);
    return c.json(result);
  } catch (error) {
    return c.json(handleError(error), 500);
  }
});

// ============================================================
// 导出
// ============================================================

export default {
  fetch: app.fetch,
};
