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
