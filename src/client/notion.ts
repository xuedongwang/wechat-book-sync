// ============================================================
// Notion 客户端封装 + 属性构建工具
// ============================================================

import { Client } from '@notionhq/client';
import { truncate } from '../utils';

/**
 * 创建适配 Cloudflare Workers 的 Notion Client
 *
 * 官方 SDK 依赖 Node.js https 模块，需要注入 Workers 的原生 fetch。
 *
 * notionVersion 必须 >= 2025-09-03，否则查询包含多个数据源（child_data_source_ids）
 * 的数据库会报错："Databases with multiple data sources are not supported in this API version."
 */
export function createNotionClient(token: string): Client {
  return new Client({
    auth: token,
    notionVersion: '2025-09-03',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fetch: ((url: string, init?: any) =>
      fetch(url, init)) as unknown as typeof globalThis.fetch,
  });
}

// ============================================================
// Notion 属性值构建工具
// ============================================================

export const NotionProp = {
  /** 标题属性 */
  title(content: string) {
    return {
      title: [{ text: { content: truncate(content, 2000) } }],
    };
  },

  /** 富文本属性 */
  richText(content: string, maxLength = 2000) {
    return {
      rich_text: [{ text: { content: truncate(content, maxLength) } }],
    };
  },

  /** 数字属性 */
  number(value: number | undefined | null) {
    return {
      number: value !== undefined && value !== null && !isNaN(value) ? value : null,
    };
  },

  /** URL 属性 */
  url(value: string | undefined | null) {
    return { url: value || null };
  },

  /** 单选属性 */
  select(name: string | undefined | null) {
    return { select: name ? { name } : null };
  },

  /**
   * Status 属性（Notion 内置三态类型）
   *
   * API 接受该 status 属性下自定义的选项名（与 UI 显示一致）。
   * 例如数据库里配置了"计划中/在读/已读完"，就直接传对应的字符串。
   * 传 null 表示清空状态。
   */
  status(name: string | null) {
    if (!name) return { status: null };
    return { status: { name } };
  },

  /** 多选属性 */
  multiSelect(names: string[]) {
    return {
      multi_select: names.filter(Boolean).map((name) => ({ name })),
    };
  },

  /** 日期属性 */
  date(value: string | undefined | null) {
    if (!value) return { date: null };
    // 确保是合法的 ISO 日期格式
    const d = new Date(value);
    if (isNaN(d.getTime())) return { date: null };
    return { date: { start: d.toISOString() } };
  },

  /** 文件属性（外部 URL） */
  files(name: string, url: string | undefined | null) {
    if (!url) return { files: [] };
    return {
      files: [{ name: name || 'cover', type: 'external', external: { url } }],
    };
  },

  /** 关联属性 */
  relation(pageId: string) {
    return { relation: [{ id: pageId }] };
  },
};
