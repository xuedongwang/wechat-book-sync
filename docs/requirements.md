# 微信读书书架同步到 Notion — 需求文档

## 1. 项目概述

### 1.1 项目背景

微信读书是腾讯旗下的数字阅读平台，用户可以在上面阅读、标注、做笔记。许多用户希望将书架数据和阅读笔记持久化到个人知识库中，以便长期管理和检索。

Notion 是一款流行的知识管理工具，支持数据库形式管理结构化数据。本项目旨在将微信读书的书架数据自动同步到 Notion Database，实现阅读数据的结构化管理。

### 1.2 项目目标

- 将微信读书书架上的书籍信息自动同步到 Notion Database
- 支持定时同步和手动触发同步
- 支持增量同步，避免重复创建已存在的书籍记录
- 同步书籍的基本信息、阅读进度、笔记和高亮标注
- 部署在 Cloudflare Workers 上，零运维成本

### 1.3 目标用户

- 微信读书重度用户
- Notion 知识库使用者
- 希望管理和归档阅读数据的技术用户

---

## 2. 功能需求

### 2.1 核心功能（P0）

#### F1: 书架同步

| 项目 | 描述 |
|------|------|
| **功能描述** | 从微信读书获取用户书架上的所有书籍，同步到 Notion Database |
| **触发方式** | HTTP 手动触发 / Cron 定时触发 |
| **输入** | 微信读书用户凭证 |
| **输出** | Notion Database 中创建/更新书籍记录 |
| **同步字段** | 书名、作者、译者、封面、分类、ISBN、简介、评分、出版日期 |

**书籍同步字段明细：**

| 字段名 | Notion 属性类型 | 数据来源 | 必填 | 说明 |
|--------|----------------|----------|------|------|
| 书名 (Title) | `title` | `title` | ✅ | 书籍标题，作为 Notion 页面标题 |
| Book ID | `rich_text` | `bookId` | ✅ | 微信读书唯一标识，用于去重 |
| 作者 (Author) | `rich_text` | `author` | ❌ | 书籍作者 |
| 译者 (Translator) | `rich_text` | `translator` | ❌ | 书籍译者 |
| 分类 (Category) | `multi_select` | `category` | ❌ | 书籍分类标签 |
| 封面 (Cover) | `url` | `cover` | ❌ | 封面图片 URL |
| ISBN | `rich_text` | `isbn` | ❌ | 国际标准书号 |
| 简介 (Intro) | `rich_text` | `intro` | ❌ | 书籍简介（截断到 2000 字符） |
| 评分 (Rating) | `number` | `newRating` | ❌ | 微信读书评分（0-10） |
| 评分人数 | `number` | `newRatingCount` | ❌ | 评分人数 |
| 字数 | `number` | `wordCount` | ❌ | 书籍总字数 |
| 出版日期 | `date` | `publishTime` | ❌ | 出版日期 |
| 同步时间 | `date` | 系统生成 | ✅ | 最后一次同步的时间 |

#### F2: 增量同步

| 项目 | 描述 |
|------|------|
| **功能描述** | 基于 Book ID 判断书籍是否已存在于 Notion，避免重复创建 |
| **去重逻辑** | 以 `Book ID` 字段为唯一键，查询 Notion Database |
| **更新逻辑** | 已存在的书籍：更新变化的字段；不存在的书籍：创建新记录 |
| **状态管理** | 使用 Cloudflare KV 存储上次同步时间戳 |

#### F3: 手动触发同步

| 项目 | 描述 |
|------|------|
| **功能描述** | 通过 HTTP POST 请求手动触发一次同步 |
| **端点** | `POST /sync` |
| **认证** | 通过请求头 `Authorization: Bearer <SYNC_TOKEN>` 验证 |
| **响应** | 返回同步结果（新增数量、更新数量、失败数量） |

#### F4: 定时同步

| 项目 | 描述 |
|------|------|
| **功能描述** | 通过 Cloudflare Cron Trigger 定时执行同步 |
| **默认频率** | 每天执行一次（可配置） |
| **配置方式** | 在 `wrangler.toml` 中配置 cron 表达式 |

### 2.2 扩展功能（P1）

#### F5: 阅读进度同步

| 项目 | 描述 |
|------|------|
| **功能描述** | 同步每本书的阅读进度到 Notion |
| **同步字段** | 阅读进度百分比、阅读状态 |

| 字段名 | Notion 属性类型 | 数据来源 | 说明 |
|--------|----------------|----------|------|
| 阅读进度 (Progress) | `number` | `readingProgress` | 百分比（0-100） |
| 阅读状态 (Status) | `select` | 根据进度推算 | 未读 / 在读 / 已读 |

**阅读状态规则：**
- 进度 = 0 → "未读"
- 0 < 进度 < 100 → "在读"
- 进度 = 100 → "已读"

#### F6: 笔记和高亮同步

| 项目 | 描述 |
|------|------|
| **功能描述** | 同步书籍的划线标注和笔记到 Notion |
| **同步方式** | 作为独立的 Notion Database，通过 Relation 关联到书籍 Database |
| **同步字段** | 笔记内容、划线内容、章节位置、创建时间 |

**笔记同步字段明细：**

| 字段名 | Notion 属性类型 | 数据来源 | 说明 |
|--------|----------------|----------|------|
| 书籍 (Book) | `relation` | 关联书籍页面 | 关联到书籍记录 |
| 类型 (Type) | `select` | `type` | 划线 / 笔记 / 想法 |
| 内容 (Content) | `rich_text` | `content` | 笔记或划线文本 |
| 章节 (Chapter) | `rich_text` | `chapterName` | 所在章节 |
| 创建时间 | `date` | `createTime` | 笔记创建时间 |

#### F7: 同步状态查询

| 项目 | 描述 |
|------|------|
| **功能描述** | 查询当前同步状态和历史记录 |
| **端点** | `GET /sync/status` |
| **响应内容** | 上次同步时间、同步结果、书籍总数 |

### 2.3 运维功能（P2）

#### F8: 健康检查

| 项目 | 描述 |
|------|------|
| **端点** | `GET /health` |
| **响应** | 返回服务状态、配置检查结果 |

#### F9: 日志和监控

| 项目 | 描述 |
|------|------|
| **功能描述** | 记录同步过程的关键日志 |
| **日志内容** | 同步开始/结束、处理数量、错误信息、耗时 |

---

## 3. 非功能需求

### 3.1 性能要求

| 指标 | 目标 |
|------|------|
| 单次同步耗时 | < 60 秒（100 本书以内） |
| API 响应时间 | < 5 秒（手动触发） |
| 并发限制 | 不支持并发同步（加锁防止重复执行） |

### 3.2 可靠性要求

| 指标 | 目标 |
|------|------|
| 同步成功率 | > 99% |
| 数据一致性 | 不丢失、不重复 |
| 错误恢复 | 失败后重试不影响已有数据 |

### 3.3 安全要求

| 要求 | 说明 |
|------|------|
| 凭证保护 | 微信读书 Cookie / API Key 和 Notion Token 使用 Cloudflare Secrets 管理 |
| 接口认证 | 手动触发接口需要 Bearer Token 认证 |
| 数据传输 | 全链路 HTTPS |

### 3.4 可维护性要求

| 要求 | 说明 |
|------|------|
| 配置化 | 关键参数可通过环境变量配置 |
| 可观测性 | 关键操作有日志记录 |
| 代码质量 | TypeScript 编写，类型安全 |

---

## 4. 数据模型

### 4.1 微信读书侧数据

```typescript
interface WeReadBook {
  bookId: string;           // 唯一标识
  title: string;            // 书名
  author: string;           // 作者
  translator?: string;      // 译者
  cover: string;            // 封面 URL
  category?: string;        // 分类
  isbn?: string;            // ISBN
  intro?: string;           // 简介
  newRating?: number;       // 评分 (0-10)
  newRatingCount?: number;  // 评分人数
  wordCount?: number;       // 字数
  publishTime?: string;     // 出版日期
  readingProgress?: number; // 阅读进度 (0-100)
}
```

### 4.2 Notion 侧数据

```
Notion Database: "微信读书书架"
├── Properties (列)
│   ├── Title: title                    // 书名
│   ├── Book ID: rich_text              // 微信读书 Book ID
│   ├── Author: rich_text               // 作者
│   ├── Translator: rich_text           // 译者
│   ├── Category: multi_select          // 分类
│   ├── Cover: url                      // 封面 URL
│   ├── ISBN: rich_text                 // ISBN
│   ├── Intro: rich_text                // 简介
│   ├── Rating: number                  // 评分
│   ├── Rating Count: number            // 评分人数
│   ├── Word Count: number              // 字数
│   ├── Publish Date: date              // 出版日期
│   ├── Progress: number                // 阅读进度
│   ├── Status: select                  // 阅读状态
│   └── Synced At: date                 // 同步时间
└── Pages (行)
    └── 每本书对应一个 Page
```

### 4.3 同步状态数据（KV 存储）

```typescript
interface SyncState {
  lastSyncTime: string;        // ISO 时间戳
  lastSyncResult: {
    total: number;
    created: number;
    updated: number;
    failed: number;
  };
  isSyncing: boolean;          // 同步锁
  syncStartTime?: string;      // 同步开始时间（用于超时检测）
}
```

---

## 5. 用户故事

### US1: 首次同步
> 作为用户，我希望首次触发同步时，微信读书书架上的所有书籍都能被创建到 Notion Database 中。

### US2: 增量同步
> 作为用户，我希望后续同步只处理新增和变化的书籍，不重复创建已有记录。

### US3: 定时自动同步
> 作为用户，我希望服务每天自动运行一次，保持 Notion 中的数据与微信读书书架同步。

### US4: 手动触发同步
> 作为用户，我希望可以通过发送 HTTP 请求来手动触发同步，方便在添加新书后立即同步。

### US5: 查看同步状态
> 作为用户，我希望可以查询上次同步的时间和结果，了解同步是否正常执行。

### US6: 阅读进度跟踪
> 作为用户，我希望在 Notion 中能看到每本书的阅读进度和状态，方便追踪阅读计划。

---

## 6. 约束和假设

### 6.1 约束

1. 微信读书 API 为只读接口，不支持写入操作
2. 微信读书 Cookie 有时效性，需要定期更新（如使用官方 API Key 则无此问题）
3. Notion API 有速率限制（3 requests/second）
4. Cloudflare Workers 有 CPU 时间限制（免费版 10ms，付费版 50s）
5. Cloudflare Workers 无文件系统，状态需存储在 KV 或外部存储

### 6.2 假设

1. 用户已拥有微信读书账号并能获取有效的 API 凭证
2. 用户已创建 Notion Integration 并拥有 Database 的管理权限
3. 用户能自行部署 Cloudflare Worker（拥有 Cloudflare 账号）
4. 网络环境允许访问微信读书和 Notion 的 API

---

## 7. 里程碑

| 阶段 | 内容 | 预计工时 |
|------|------|----------|
| M1 | 基础架构搭建 + 书架同步（P0 功能） | 1-2 天 |
| M2 | 阅读进度同步 + 笔记同步（P1 功能） | 1 天 |
| M3 | 运维功能 + 测试 + 文档（P2 功能） | 0.5-1 天 |
