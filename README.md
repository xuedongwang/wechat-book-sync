# weread-notion-sync

将微信读书书架自动同步到 Notion Database，部署在 Cloudflare Workers 上。

通过微信读书官方 WeChatReading Skill API（MCP）获取数据。

## 功能

- 📚 **书架同步** — 将微信读书书架书籍信息同步到 Notion Database
- 📖 **完整信息** — 同步书名、作者、译者、出版社、ISBN、评分、简介等
- 📊 **阅读进度** — 自动追踪阅读进度、时长和状态（未读/在读/已读）
- ⏰ **定时同步** — 支持 Cron 定时自动同步
- 🔄 **增量同步** — 基于 Book ID 去重，只处理新增和变化的书籍
- 🔓 **无需认证** — 所有 HTTP 接口直接访问，无需 Bearer Token

## 架构

```
Cloudflare Worker
├── POST /sync          ← 手动触发书架同步
├── GET  /sync/status   ← 查询同步状态
├── GET  /shelf         ← 查看书架内容（调试用）
├── GET  /health        ← 健康检查
└── Cron Trigger        ← 定时自动同步
        │
        ├── WeReadClient ──→ 微信读书 API (i.weread.qq.com)
        │                     ├── /shelf/sync     获取书架
        │                     ├── /book/info      获取书籍详情
        │                     └── /book/getprogress 获取阅读进度
        │
        └── NotionService ──→ Notion API (api.notion.com)
```

## 快速开始

### 1. 获取微信读书 API Key

1. 打开 [weread.qq.com/r/weread-skills](https://weread.qq.com/r/weread-skills)
2. 点击「快速配置」
3. 用微信扫码登录微信读书
4. 复制生成的 API Key（格式：`wrk-xxxxxxxx`）

### 2. 创建 Notion Integration

前往 [Notion Integrations](https://www.notion.so/my-integrations) 创建 Integration，获取 Token。

### 3. 创建 Notion Database

在 Notion 中创建一个 **Full Page Database**，按照下方 [Notion 列定义](#notion-列定义) 添加列。

**重要**：将你的 Notion Integration 添加到 Database 的 Connections 中。

### 4. 部署

编辑 `wrangler.jsonc`，填入你的配置：

```jsonc
{
  "vars": {
    "WEREAD_API_KEY": "wrk-xxxxxxxx",
    "NOTION_TOKEN": "ntn_xxxxxxxx",
    "NOTION_DATABASE_ID": "your-database-id",
    "SYNC_ENABLED": "true"
  }
}
```

```bash
npm install
npm run deploy
```

### 5. 测试

```bash
# 健康检查
curl https://your-worker.workers.dev/health

# 查看书架
curl https://your-worker.workers.dev/shelf

# 手动触发同步
curl -X POST https://your-worker.workers.dev/sync

# 查看同步状态
curl https://your-worker.workers.dev/sync/status
```

## API 端点

| 方法 | 路径 | 说明 |
|------|------|------|
| `GET` | `/health` | 健康检查 |
| `GET` | `/shelf` | 查看书架内容（调试用） |
| `POST` | `/sync` | 触发书架同步 |
| `GET` | `/sync/status` | 查询同步状态 |

> **注意**：所有接口无需认证，可直接访问。

## 书籍信息字段

以下是从微信读书获取的书籍完整字段：

### 基本信息（来自 /book/info）

| 字段 | 类型 | 说明 |
|------|------|------|
| `bookId` | string | 书籍唯一标识 |
| `title` | string | 书名 |
| `author` | string | 作者 |
| `translator` | string | 译者 |
| `publisher` | string | 出版社 |
| `category` | string | 分类 |
| `cover` | string | 封面 URL |
| `isbn` | string | ISBN |
| `intro` | string | 简介 |
| `newRating` | number | 评分（百分制，0-100） |
| `newRatingCount` | number | 评分人数 |
| `wordCount` | number | 总字数 |
| `publishTime` | string | 出版时间 |

### 阅读进度（来自 /book/getprogress）

| 字段 | 类型 | 说明 |
|------|------|------|
| `readingProgress` | number | 阅读进度（0-100），100=已读完 |
| `totalReadingTime` | number | 累计阅读时长（秒） |
| `lastReadingTime` | string | 最后阅读时间（ISO） |
| `finishTime` | string/null | 读完时间（ISO），仅已读完时有值 |
| `isStartReading` | boolean | 是否已开始阅读 |

### 书架信息（来自 /shelf/sync）

| 字段 | 类型 | 说明 |
|------|------|------|
| `finishReading` | boolean | 是否读完 |
| `isTop` | boolean | 是否置顶 |
| `secret` | boolean | 是否私密阅读 |
| `readUpdateTime` | string | 最近阅读时间（ISO） |

## Notion 列定义

在 Notion Database 中创建以下列：

### 基本信息

| 列名 | 类型 | 说明 |
|------|------|------|
| **Title** | `Title` | 书名（默认标题列） |
| **Book ID** | `Text` | 书籍 ID（用于去重） |
| **Author** | `Text` | 作者 |
| **Translator** | `Text` | 译者 |
| **Publisher** | `Text` | 出版社 |
| **Category** | `Multi-select` | 分类标签 |
| **Cover** | `URL` | 封面图片链接 |
| **ISBN** | `Text` | ISBN |
| **Intro** | `Text` | 简介 |

### 评分

| 列名 | 类型 | 说明 |
|------|------|------|
| **Rating** | `Number` | 评分（0-100） |
| **Rating Count** | `Number` | 评分人数 |

### 出版信息

| 列名 | 类型 | 说明 |
|------|------|------|
| **Word Count** | `Number` | 总字数 |
| **Publish Date** | `Date` | 出版日期 |

### 阅读状态

| 列名 | 类型 | 格式/选项 | 说明 |
|------|------|-----------|------|
| **Progress** | `Number` | `Percent` | 阅读进度，显示为 0%-100% |
| **Status** | `Select` | 未读/在读/已读 | 阅读状态 |
| **Total Reading Time** | `Number` | `Number` | 总阅读时长（秒） |
| **Reading Duration** | `Text` | - | 阅读时长（格式化，如"2小时30分钟"） |
| **Last Reading Time** | `Date` | - | 最后阅读时间 |
| **Finish Time** | `Date` | - | 读完时间 |
| **Started Reading** | `Checkbox` | - | 是否开始阅读 |

### 书架信息

| 列名 | 类型 | 说明 |
|------|------|------|
| **Pinned** | `Checkbox` | 是否置顶 |
| **Private** | `Checkbox` | 是否私密 |
| **Shelf Updated At** | `Date` | 书架更新时间 |

### 同步信息

| 列名 | 类型 | 说明 |
|------|------|------|
| **Synced At** | `Date` | 最后同步时间 |

## 项目结构

```
src/
├── index.ts              # Worker 入口 + Hono 路由
├── types/
│   ├── weread.ts         # 微信读书 API 类型
│   └── common.ts         # 通用类型
├── client/
│   ├── weread.ts         # 微信读书 API 客户端
│   └── notion.ts         # Notion SDK 封装 + 属性构建工具
├── service/
│   ├── notion.ts         # Notion Database 操作服务
│   └── sync-engine.ts    # 同步引擎
└── utils/
    ├── index.ts          # 通用工具函数
    └── logger.ts         # 日志工具
```

## 配置

| 变量名 | 必填 | 说明 |
|--------|------|------|
| `WEREAD_API_KEY` | ✅ | 微信读书 API Key（wrk-xxx） |
| `NOTION_TOKEN` | ✅ | Notion Integration Token |
| `NOTION_DATABASE_ID` | ✅ | 书籍 Database ID |
| `SYNC_ENABLED` | ❌ | 定时任务开关，默认 `"true"` |
| `LOG_LEVEL` | ❌ | 日志级别，默认 `"info"` |

## 注意事项

1. **API Key**：微信读书官方 API Key 不会过期
2. **Notion API 限速**：Notion 限制 3 requests/second，同步 100 本书约需 35 秒
3. **书籍去重**：使用微信读书 Book ID 作为唯一标识

## License

MIT
