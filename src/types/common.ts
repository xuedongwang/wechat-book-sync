// ============================================================
// 通用类型定义
// ============================================================

/** 同步结果 */
export interface SyncResult {
  /** 总数 */
  total: number;
  /** 新增数量 */
  created: number;
  /** 更新数量 */
  updated: number;
  /** 失败数量 */
  failed: number;
  /** 错误信息列表 */
  errors: string[];
  /** 耗时（毫秒） */
  duration: number;
}
