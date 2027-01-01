// 消息流水与审计日志的共享保留策略（叶子模块，无依赖，避免循环引用）。
// 各清理/查询处必须引用这里的常量，不要散落魔法数，以免口径漂移。

// 消息流水保留含当前业务日在内的业务日数；清理起点为
// (当前业务日 - (MESSAGE_RETENTION_BUSINESS_DAYS - 1)) 的窗口起点。
export const MESSAGE_RETENTION_BUSINESS_DAYS = 7;

// 审计日志的保留天数口径（对外报告用，如 diagnostics 的 retentionDays）。
export const AUDIT_RETENTION_DAYS = 7;

// 审计文件按 UTC 日期分文件，但业务日以 04:05+08 切分、跨两个 UTC 日期。
// 最老业务日（当前业务日 - 6）的窗口起点落在 UTC 日期上可达「当前 UTC 日期 - 7」
// （例如当前业务日 12-31 白天时，最老窗口起点 12-25 04:05+08 = 12-24 20:05Z），
// 因此 UTC 日期文件须保留今 + 前 7 共 8 个，才能完整覆盖 7 个业务日窗口。
export const AUDIT_RETENTION_UTC_FILE_DAYS = AUDIT_RETENTION_DAYS + 1;
