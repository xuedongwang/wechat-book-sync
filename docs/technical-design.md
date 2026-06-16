# 微信读书书架同步到 Notion — 技术方案

## 1. 架构总览

### 1.1 系统架构图

```
┌─────────────────────────────────────────────────────────┐
│                   Cloudflare Worker                      │
│                  (weread-notion-sync)                    │
│                                                          │
│  ┌──────────────┐  ┌──────────────┐  ┌───────────────┐  │
│  │  HTTP Router  │  │ Cron Trigger │  │   Health      │  │
│  │  POST /sync   │  │  (定时触发)   │  │  GET /health  │  │
│  │  GET /status  │  │              │  │               │  │
│  └──────┬───────┘  └──────┬───────┘  └───────────────┘  │
│         │                  │                              │
│         ▼                  ▼                              │
│  ┌──────────────────────────────────┐                    │
│  │          Sync Engine             │                    │
│  │    (同步引擎 / 编排层)            │                    │
│  │                                  │                    │
│  │  - 同步锁管理                     │                    │
│  │  - 增量判断                       │                    │
│  │  - 批量处理                       │                    │
│  │  - 错误处理                       │                    │
│  └──────┬──────────────┬────────────┘                    │
│         │              │                                  │
│         ▼              ▼                                  │
│  ┌─────────────┐  ┌─────────────────┐                    │
│  │  WeRead      │  │  Notion         │                    │
│  │  Client      │  │  Client         │                    │
│  │              │  │                  │                    │
│  │  获取书架数据  │  │  创建/更新页面   │                    │
│  │  获取笔记数据  │  │  查询已有记录   │                    │
│  └──────┬───────┘  └───────┬─────────┘                    │
│         │                  │                               │
└─────────┼──────────────────┼───────────────────────────────┘
          │                  │
          ▼                  ▼
┌─────────────────┐  ┌──────────────────┐
│  微信读书 API    │  │  Notion API      │
│                 │  │                   │
│  weread.qq.com  │  │  api.notion.com   │
│  或              │  │                   │
│  i.weread.qq.com│  │                   │
└─────────────────┘  └──────────────────┘

          ┌─────────────────┐
          │  Cloudflare KV  │
          │                 │
          │  同步状态存储    │
          │  书籍缓存       │
          └─────────────────┘
```

### 1.2 技术栈

| 组件 | 技术选型 | 说明 |
|------|----------|------|
| 运行环境 | Cloudflare Workers | Serverless，零运维 |
| 开发语言 | TypeScript | 类型安全 |
| HTTP 框架 | Hono | 轻量级，专为 Workers 设计 |
| Notion SDK | `@notionhq/client` | 官方 SDK，注入 Workers fetch |
| 状态存储 | Cloudflare KV | 存储同步状态和缓存 |
| 构建工具 | Wrangler | Cloudflare 官方 CLI |
| 包管理 | npm / pnpm | 依赖管理 |

### 1.3 为什么选择这个方案

| 决策 | 理由 |
|------|------|
| Cloudflare Workers | 免运维，全球边缘部署，Cron Trigger 内置支持 |
| Hono 框架 | 极轻量（<15KB），专为 Workers 设计，支持 TypeScript |
| 直接调用微信读书 API（而非 MCP Client） | MCP 本质是 HTTP 包装器，直接调用更简单高效，减少依赖和延迟 |
| Notion 官方 SDK | 类型完善，社区活跃，通过注入 fetch 兼容 Workers |
| KV 存储 | 轻量 KV 存储，足够保存同步状态，无额外成本 |

---

## 2. 微信读书 API 接入方案

### 2.1 方案对比

我们调研了三种接入微信读书数据的方式：

| 方案 | 描述 | 优点 | 缺点 |
|------|------|------|------|
| **A: 直接调用微信读书 Web API** | 使用 `weread.qq.com` 的 HTTP 接口 | 简单直接，无额外依赖 | Cookie 认证会过期 |
| **B: 使用官方 Skill API** | 使用 `i.weread.qq.com/api/agent/gateway` | 官方支持，API Key 认证更稳定 | 2026年5月新发布，稳定性待验证 |
| **C: 通过 MCP Client 调用** | 部署独立 MCP Server，Worker 通过 MCP 协议调用 | 符合 MCP 标准 | 架构复杂，需要额外部署 MCP Server |

### 2.2 推荐方案：A + B 混合

**优先使用方案 B（官方 Skill API）**，方案 A 作为降级备选。

理由：
1. 官方 Skill API 使用 API Key（`wrk-xxx`）认证，比 Cookie 更稳定
2. 直接 HTTP 调用，无需部署额外 MCP Server
3. MCP Server 本质上也是对 HTTP API 的封装，直接调用减少中间层
4. 如未来需要标准 MCP 集成，可以平滑迁移到方案 C

### 2.3 WeRead Client 设计

```typescript
// src/client/weread-client.ts

export interface WeReadConfig {
  // 方案 B: 官方 Skill API
  apiKey?: string;         // wrk-xxxxxxxx
  // 方案 A: Web API 降级
  cookie?: string;         // weread cookie
}

export interface WeReadBook {
  bookId: string;
  title: string;
  author: string;
  translator?: string;
  cover: string;
  category?: string;
  isbn?: string;
  intro?: string;
  newRating?: number;
  newRatingCount?: number;
  wordCount?: number;
  publishTime?: string;
  readingProgress?: number;
}

export interface WeReadNote {
  bookId: string;
  chapterName: string;
  content: string;
  type: 'underline' | 'note' | 'thought';
  createTime: string;
}

export class WeReadClient {
  private config: WeReadConfig;

  constructor(config: WeReadConfig) {
    this.config = config;
  }

  /**
   * 获取书架上所有书籍
   * 方案 B: POST https://i.weread.qq.com/api/agent/gateway
   * 方案 A: POST https://weread.qq.com/web/shelf/sync
   */
  async getBookshelf(): Promise<WeReadBook[]> {
    // 实现获取书架逻辑
  }

  /**
   * 获取指定书籍的笔记和高亮
   * 方案 B: POST gateway with query
   * 方案 A: GET https://weread.qq.com/web/book/bookmarkList?bookId=xxx
   */
  async getBookNotes(bookId: string): Promise<WeReadNote[]> {
    // 实现获取笔记逻辑
  }

  /**
   * 获取所有有笔记的书籍列表
   */
  async getNotebooks(): Promise<Array<{ bookId: string; noteCount: number }>> {
    // 实现获取笔记本列表逻辑
  }
}
```

### 2.4 API 调用流程

```
方案 B（官方 Skill API）:
─────────────────────────
POST https://i.weread.qq.com/api/agent/gateway
Headers:
  Authorization: Bearer {WEREAD_API_KEY}
  Content-Type: application/json
Body:
  { "query": "查看我的书架" }

Response:
  { "data": [...books] }

方案 A（Web API，降级）:
─────────────────────────
POST https://weread.qq.com/web/shelf/sync
Headers:
  Cookie: {WEREAD_COOKIE}

Response:
  { "books": [...books] }
```

---

## 3. Notion 接入方案

### 3.1 Notion SDK 适配 Cloudflare Workers

Notion 官方 SDK `@notionhq/client` 基于 Node.js `https` 模块，需要注入 Workers 的原生 `fetch`：

```typescript
// src/client/notion-client.ts
import { Client } from '@notionhq/client';

export function createNotionClient(token: string): Client {
  return new Client({
    auth: token,
    // 关键：注入 Workers 的原生 fetch
    fetch: (url: string, init?: RequestInit) => {
      return fetch(url, init);
    },
  });
}
```

### 3.2 Notion Database 操作

```typescript
// src/service/notion-service.ts

export class NotionService {
  private client: Client;
  private databaseId: string;

  constructor(token: string, databaseId: string) {
    this.client = createNotionClient(token);
    this.databaseId = databaseId;
  }

  /**
   * 查询数据库中已存在的书籍（按 Book ID）
   */
  async getExistingBooks(): Promise<Map<string, string>> {
    // 返回 Map<bookId, pageId>
    // 使用 filter 查询 Book ID 属性
    const response = await this.client.databases.query({
      database_id: this.databaseId,
      filter: {
        property: 'Book ID',
        rich_text: { is_not_empty: true },
      },
    });
    // 解析结果，构建 bookId -> pageId 映射
  }

  /**
   * 创建新的书籍页面
   */
  async createBook(book: WeReadBook): Promise<string> {
    const response = await this.client.pages.create({
      parent: { database_id: this.databaseId },
      properties: this.mapBookToProperties(book),
    });
    return response.id;
  }

  /**
   * 更新已存在的书籍页面
   */
  async updateBook(pageId: string, book: WeReadBook): Promise<void> {
    await this.client.pages.update({
      page_id: pageId,
      properties: this.mapBookToProperties(book),
    });
  }

  /**
   * 将书籍数据映射为 Notion 属性格式
   */
  private mapBookToProperties(book: WeReadBook): Record<string, any> {
    return {
      'Title': { title: [{ text: { content: book.title } }] },
      'Book ID': { rich_text: [{ text: { content: book.bookId } }] },
      'Author': { rich_text: [{ text: { content: book.author || '' } }] },
      'Cover': { url: book.cover || null },
      'Rating': { number: book.newRating ?? null },
      'Progress': { number: book.readingProgress ?? 0 },
      'Status': {
        select: {
          name: this.getReadingStatus(book.readingProgress),
        },
      },
      'Synced At': {
        date: { start: new Date().toISOString() },
      },
      // ... 其他字段
    };
  }

  private getReadingStatus(progress?: number): string {
    if (!progress || progress === 0) return '未读';
    if (progress >= 100) return '已读';
    return '在读';
  }
}
```

### 3.3 Notion API 速率限制处理

Notion API 限制 3 requests/second。采用批量处理 + 限速策略：

```typescript
async function batchProcess<T>(
  items: T[],
  processor: (item: T) => Promise<void>,
  batchSize: number = 3,
  intervalMs: number = 1100  // 略大于 1 秒，确保不超限
): Promise<void> {
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = items.slice(i, i + batchSize);
    await Promise.all(batch.map(processor));
    if (i + batchSize < items.length) {
      await sleep(intervalMs);
    }
  }
}
```

---

## 4. 同步引擎设计

### 4.1 同步流程

```
┌──────────────┐
│ 触发同步      │  (HTTP POST /sync 或 Cron)
└──────┬───────┘
       │
       ▼
┌──────────────┐     是
│ 检查同步锁    │────────► 返回 "同步进行中" 错误
└──────┬───────┘
       │ 否
       ▼
┌──────────────┐
│ 获取同步锁    │  (写入 KV: isSyncing = true)
└──────┬───────┘
       │
       ▼
┌──────────────┐
│ 获取微信读书   │
│ 书架数据      │  → books: WeReadBook[]
└──────┬───────┘
       │
       ▼
┌──────────────┐
│ 查询 Notion   │
│ 已有书籍      │  → existingBooks: Map<bookId, pageId>
└──────┬───────┘
       │
       ▼
┌──────────────┐
│ 分类书籍      │
│ - 新增书籍    │  bookId 不在 existingBooks 中
│ - 更新书籍    │  bookId 在 existingBooks 中
└──────┬───────┘
       │
       ▼
┌──────────────────────┐
│ 批量创建新书籍页面     │  (限速: 3 req/s)
└──────┬───────────────┘
       │
       ▼
┌──────────────────────┐
│ 批量更新已有书籍页面   │  (限速: 3 req/s)
└──────┬───────────────┘
       │
       ▼
┌──────────────┐
│ (可选) 同步笔记 │  → 对每本书获取笔记并写入 Notion
└──────┬───────┘
       │
       ▼
┌──────────────┐
│ 更新同步状态   │  (写入 KV: lastSyncTime, lastSyncResult)
│ 释放同步锁    │  (写入 KV: isSyncing = false)
└──────┬───────┘
       │
       ▼
┌──────────────┐
│ 返回同步结果   │  { total, created, updated, failed }
└──────────────┘
```

### 4.2 同步引擎实现

```typescript
// src/service/sync-engine.ts

export interface SyncResult {
  total: number;
  created: number;
  updated: number;
  failed: number;
  errors: string[];
  duration: number;
}

export class SyncEngine {
  private wereadClient: WeReadClient;
  private notionService: NotionService;
  private kv: KVNamespace;

  constructor(
    wereadClient: WeReadClient,
    notionService: NotionService,
    kv: KVNamespace
  ) {
    this.wereadClient = wereadClient;
    this.notionService = notionService;
    this.kv = kv;
  }

  async sync(): Promise<SyncResult> {
    const startTime = Date.now();

    // 1. 检查并获取同步锁
    const locked = await this.acquireLock();
    if (!locked) {
      throw new Error('同步正在进行中，请稍后再试');
    }

    try {
      // 2. 获取微信读书书架
      const books = await this.wereadClient.getBookshelf();
      console.log(`获取到 ${books.length} 本书籍`);

      // 3. 查询 Notion 已有书籍
      const existingBooks = await this.notionService.getExistingBooks();
      console.log(`Notion 中已有 ${existingBooks.size} 本书籍`);

      // 4. 分类
      const newBooks: WeReadBook[] = [];
      const updateBooks: Array<{ book: WeReadBook; pageId: string }> = [];

      for (const book of books) {
        const existingPageId = existingBooks.get(book.bookId);
        if (existingPageId) {
          updateBooks.push({ book, pageId: existingPageId });
        } else {
          newBooks.push(book);
        }
      }

      console.log(`新增: ${newBooks.length}, 更新: ${updateBooks.length}`);

      // 5. 批量处理
      let created = 0, updated = 0, failed = 0;
      const errors: string[] = [];

      // 创建新书籍
      for (const book of newBooks) {
        try {
          await this.notionService.createBook(book);
          created++;
          await sleep(350); // 限速
        } catch (e) {
          failed++;
          errors.push(`创建失败: ${book.title} - ${e.message}`);
        }
      }

      // 更新已有书籍
      for (const { book, pageId } of updateBooks) {
        try {
          await this.notionService.updateBook(pageId, book);
          updated++;
          await sleep(350); // 限速
        } catch (e) {
          failed++;
          errors.push(`更新失败: ${book.title} - ${e.message}`);
        }
      }

      const result: SyncResult = {
        total: books.length,
        created,
        updated,
        failed,
        errors,
        duration: Date.now() - startTime,
      };

      // 6. 保存同步状态
      await this.saveSyncState(result);

      return result;

    } finally {
      // 7. 释放同步锁
      await this.releaseLock();
    }
  }

  private async acquireLock(): Promise<boolean> {
    const state = await this.kv.get<SyncState>('sync-state', 'json');
    if (state?.isSyncing) {
      // 检查是否超时（超过 5 分钟视为超时）
      if (state.syncStartTime) {
        const elapsed = Date.now() - new Date(state.syncStartTime).getTime();
        if (elapsed > 5 * 60 * 1000) {
          console.warn('检测到超时同步，强制释放锁');
          return true; // 允许覆盖
        }
      }
      return false;
    }
    await this.kv.put('sync-state', JSON.stringify({
      isSyncing: true,
      syncStartTime: new Date().toISOString(),
    }));
    return true;
  }

  private async releaseLock(): Promise<void> {
    const state = await this.kv.get<SyncState>('sync-state', 'json');
    await this.kv.put('sync-state', JSON.stringify({
      ...state,
      isSyncing: false,
      syncStartTime: undefined,
    }));
  }

  private async saveSyncState(result: SyncResult): Promise<void> {
    const state = await this.kv.get<SyncState>('sync-state', 'json');
    await this.kv.put('sync-state', JSON.stringify({
      ...state,
      lastSyncTime: new Date().toISOString(),
      lastSyncResult: {
        total: result.total,
        created: result.created,
        updated: result.updated,
        failed: result.failed,
      },
      isSyncing: false,
    }));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}
```

---

## 5. Worker 路由设计

### 5.1 路由定义

```typescript
// src/index.ts
import { Hono } from 'hono';
import { bearerAuth } from 'hono/bearer-auth';

interface Env {
  // Secrets
  WEREAD_API_KEY: string;
  WEREAD_COOKIE: string;
  NOTION_TOKEN: string;
  NOTION_DATABASE_ID: string;
  SYNC_TOKEN: string;
  // Bindings
  SYNC_KV: KVNamespace;
}

const app = new Hono<{ Bindings: Env }>();

// 健康检查（无需认证）
app.get('/health', async (c) => {
  return c.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
  });
});

// 以下为需要认证的接口
const authMiddleware = bearerAuth({
  // 从环境变量获取 token
  verifyToken: async (token, c) => {
    return token === c.env.SYNC_TOKEN;
  },
});

app.use('/sync/*', authMiddleware);

// 手动触发同步
app.post('/sync', async (c) => {
  const engine = createSyncEngine(c.env);
  const result = await engine.sync();
  return c.json(result);
});

// 查询同步状态
app.get('/sync/status', async (c) => {
  const state = await c.env.SYNC_KV.get('sync-state', 'json');
  return c.json(state || { message: '暂无同步记录' });
});

// Cron Trigger 处理
export default {
  fetch: app.fetch,
  async scheduled(event: ScheduledEvent, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil((async () => {
      const engine = createSyncEngine(env);
      const result = await engine.sync();
      console.log('Cron 同步完成:', result);
    })());
  },
};
```

### 5.2 API 端点汇总

| 方法 | 路径 | 认证 | 描述 |
|------|------|------|------|
| `GET` | `/health` | 无 | 健康检查 |
| `POST` | `/sync` | Bearer Token | 手动触发同步 |
| `GET` | `/sync/status` | Bearer Token | 查询同步状态 |

### 5.3 请求/响应示例

**手动触发同步：**

```bash
curl -X POST https://your-worker.workers.dev/sync \
  -H "Authorization: Bearer your-sync-token"
```

```json
// Response 200
{
  "total": 86,
  "created": 5,
  "updated": 81,
  "failed": 0,
  "errors": [],
  "duration": 32456
}
```

**查询同步状态：**

```bash
curl https://your-worker.workers.dev/sync/status \
  -H "Authorization: Bearer your-sync-token"
```

```json
// Response 200
{
  "lastSyncTime": "2026-06-11T10:30:00.000Z",
  "lastSyncResult": {
    "total": 86,
    "created": 5,
    "updated": 81,
    "failed": 0
  },
  "isSyncing": false
}
```

---

## 6. 项目结构

```
weread-notion-sync/
├── docs/
│   ├── requirements.md        # 需求文档
│   └── technical-design.md    # 技术方案（本文档）
├── src/
│   ├── index.ts               # Worker 入口，路由定义
│   ├── client/
│   │   ├── weread-client.ts   # 微信读书 API 客户端
│   │   └── notion-client.ts   # Notion SDK 客户端封装
│   ├── service/
│   │   ├── sync-engine.ts     # 同步引擎
│   │   └── notion-service.ts  # Notion 数据库操作
│   ├── types/
│   │   ├── weread.ts          # 微信读书数据类型
│   │   └── notion.ts          # Notion 数据类型
│   └── utils/
│       ├── rate-limiter.ts    # 限速工具
│       └── logger.ts          # 日志工具
├── test/
│   ├── sync-engine.test.ts    # 同步引擎测试
│   └── weread-client.test.ts  # API 客户端测试
├── wrangler.toml              # Cloudflare Worker 配置
├── package.json               # 依赖定义
├── tsconfig.json              # TypeScript 配置
└── README.md                  # 项目说明
```

---

## 7. 配置管理

### 7.1 wrangler.toml

```toml
name = "weread-notion-sync"
main = "src/index.ts"
compatibility_date = "2026-06-01"
compatibility_flags = ["nodejs_compat"]

# Cron Trigger: 每天 UTC 02:00 (北京时间 10:00) 执行
[triggers]
crons = ["0 2 * * *"]

# KV Namespace 绑定
[[kv_namespaces]]
binding = "SYNC_KV"
id = "your-kv-namespace-id"

# 环境变量（非敏感）
[vars]
SYNC_ENABLED = "true"
LOG_LEVEL = "info"

# Secrets（通过 wrangler secret put 设置）
# WEREAD_API_KEY     - 微信读书官方 API Key (wrk-xxx)
# WEREAD_COOKIE      - 微信读书 Cookie (降级方案)
# NOTION_TOKEN       - Notion Integration Token
# NOTION_DATABASE_ID - Notion Database ID
# SYNC_TOKEN         - 手动触发同步的认证 Token
```

### 7.2 环境变量清单

| 变量名 | 类型 | 必填 | 说明 |
|--------|------|------|------|
| `WEREAD_API_KEY` | Secret | 推荐 | 微信读书官方 API Key |
| `WEREAD_COOKIE` | Secret | 备选 | 微信读书 Web Cookie |
| `NOTION_TOKEN` | Secret | ✅ | Notion Integration Token |
| `NOTION_DATABASE_ID` | Secret | ✅ | 目标 Notion Database ID |
| `SYNC_TOKEN` | Secret | ✅ | HTTP 接口认证 Token |
| `SYNC_ENABLED` | Var | ❌ | 是否启用同步（默认 true） |
| `LOG_LEVEL` | Var | ❌ | 日志级别（默认 info） |

### 7.3 Notion Database 初始化

用户需要手动在 Notion 中创建 Database，结构如下：

| 属性名 | 类型 | 配置 |
|--------|------|------|
| Title | `title` | 默认标题属性 |
| Book ID | `rich_text` | 用于去重 |
| Author | `rich_text` | |
| Translator | `rich_text` | |
| Category | `multi_select` | |
| Cover | `url` | |
| ISBN | `rich_text` | |
| Intro | `rich_text` | |
| Rating | `number` | 格式: number |
| Rating Count | `number` | 格式: number |
| Word Count | `number` | 格式: number |
| Publish Date | `date` | |
| Progress | `number` | 格式: percent |
| Status | `select` | 选项: 未读/在读/已读 |
| Synced At | `date` | |

---

## 8. 错误处理策略

### 8.1 错误分类

| 类型 | 示例 | 处理方式 |
|------|------|----------|
| **认证错误** | Cookie 过期、API Key 无效、Notion Token 失效 | 返回 401，记录日志，不重试 |
| **网络错误** | 请求超时、DNS 解析失败 | 返回 503，记录日志，下次同步时重试 |
| **速率限制** | Notion API 429 | 自动等待后重试（指数退避） |
| **数据错误** | 字段格式不正确 | 跳过该条目，记录错误，继续处理其他条目 |
| **同步锁冲突** | 并发触发 | 返回 409 Conflict |

### 8.2 重试策略

```typescript
async function retryWithBackoff<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelayMs: number = 1000
): Promise<T> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i === maxRetries - 1) throw error;
      if (error.status === 429) {
        // 速率限制：使用 Retry-After 头或指数退避
        const delay = baseDelayMs * Math.pow(2, i);
        await sleep(delay);
      } else {
        throw error; // 非速率限制错误不重试
      }
    }
  }
  throw new Error('unreachable');
}
```

---

## 9. 部署流程

### 9.1 首次部署

```bash
# 1. 安装依赖
npm install

# 2. 登录 Cloudflare
npx wrangler login

# 3. 创建 KV Namespace
npx wrangler kv:namespace create SYNC_KV
# 记录输出的 id，更新到 wrangler.toml

# 4. 设置 Secrets
npx wrangler secret put WEREAD_API_KEY
npx wrangler secret put NOTION_TOKEN
npx wrangler secret put NOTION_DATABASE_ID
npx wrangler secret put SYNC_TOKEN

# 5. 部署
npx wrangler deploy

# 6. 测试
curl -X POST https://weread-notion-sync.<your-subdomain>.workers.dev/sync \
  -H "Authorization: Bearer <your-sync-token>"
```

### 9.2 日常开发

```bash
# 本地开发
npx wrangler dev

# 本地测试同步
curl -X POST http://localhost:8787/sync \
  -H "Authorization: Bearer test-token"

# 查看日志
npx wrangler tail
```

---

## 10. 后续扩展方向

### 10.1 短期（可选）

| 方向 | 描述 |
|------|------|
| 笔记同步 | 将书籍笔记同步到独立的 Notion Database |
| 阅读统计 | 同步阅读时长、每日阅读量等统计数据 |
| 多用户支持 | 支持多个微信读书账号同步到不同 Notion Database |

### 10.2 中期

| 方向 | 描述 |
|------|------|
| 书评同步 | 同步微信读书中的书评到 Notion |
| 想法同步 | 同步书籍中的划线想法/评论 |
| Webhook 通知 | 同步完成后发送通知（Telegram/Discord/邮件） |

### 10.3 长期

| 方向 | 描述 |
|------|------|
| 双向同步 | Notion 中标记的状态回写到微信读书 |
| MCP Server 模式 | 将本服务暴露为 MCP Server，支持 AI Agent 查询阅读数据 |
| 数据看板 | 在 Notion 中生成阅读统计 Dashboard |
