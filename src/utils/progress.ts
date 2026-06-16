// ============================================================
// 控制台进度条工具
//
// 纯文本渲染，不依赖 Node.js TTY API，兼容 Cloudflare Workers 控制台。
// 每次 update() 输出一行新日志（不做原地覆盖），在 wrangler dev 终端中可读。
// ============================================================

/** 进度条字符 */
const FILLED = '█';
const EMPTY = '░';

export class ProgressLogger {
  private prefix: string;
  private total: number;
  private barWidth: number;

  /**
   * @param prefix  日志前缀，例如 "同步进度"
   * @param total   总步数
   * @param barWidth 进度条字符宽度（默认 20）
   */
  constructor(prefix: string, total: number, barWidth = 20) {
    this.prefix = prefix;
    this.total = Math.max(total, 1);
    this.barWidth = barWidth;
  }

  /**
   * 输出一条进度行
   *
   * @param current  当前完成步数（从 1 开始）
   * @param label    可选的附加说明（如当前处理的书籍名）
   */
  update(current: number, label?: string): void {
    const clamped = Math.min(Math.max(current, 0), this.total);
    const ratio = clamped / this.total;
    const filled = Math.round(this.barWidth * ratio);
    const bar = FILLED.repeat(filled) + EMPTY.repeat(this.barWidth - filled);
    const pct = Math.round(ratio * 100);

    const parts = [
      `[${this.prefix}]`,
      bar,
      `${String(clamped).padStart(String(this.total).length, ' ')}/${this.total}`,
      `(${pct}%)`,
    ];
    if (label) parts.push(label);

    console.log(parts.join(' '));
  }

  /** 完成时调用，输出最终状态 */
  done(label?: string): void {
    this.update(this.total, label ?? '完成');
  }
}
