import type { EntryRow } from '@/data/types'
import { recommendTreatment, threatLevel, GRADING_RULE_VERSION, SEVERITY_THRESHOLDS } from '@/services/business-rules'
import type { PestSeverity } from '@/services/business-rules'
import { PENDING_SEVERITY, normalizeSeverity } from '@/services/pest-review'

export const MODULE = 'pest'
export const ENTITY = '虫害记录'
export const NAME = '病虫害记录'
export const OPERATION_TERM = "上报虫情"
export const FIELDS = ["发现日期", "病虫种类", "发生程度", "危害部位", "地块编号", "种植作物", "登记编号", "负责人", "生效版本", "备注说明"]
export const REQUIRED_FIELDS = ["发现日期", "病虫种类"]
export const VALID_SEVERITIES = ["轻度", "中度", "重度"]
export const STATUS_ORDER = ["草稿", "待确认", "已确认", "已撤回"]
export const ACTION_RULES: Record<string, string> = {"上报虫情": "已确认", "提交确认": "待确认", "撤回记录": "已撤回"}

/**
 * 发生程度允许留空补录：留空/「待补」的复测不参与处置建议，绝不按轻度兜底；
 * 若填写则必须落在统一分级口径的三档之内。
 */
export function validate(values: Record<string, string>): string[] {
  const missing = REQUIRED_FIELDS.filter((field) => !values[field]?.trim())
  const severity = normalizeSeverity(values['发生程度'])
  if (!missing.length && values['发生程度']?.trim() && severity === PENDING_SEVERITY) {
    missing.push('发生程度（需为：轻度、中度、重度；暂未测量请留空，系统按「待补」处理）')
  }
  return missing
}

export function actionTarget(action: string): string | undefined {
  return ACTION_RULES[action]
}

export type PestRecommendation = {
  threat: string
  severity: string
  recommendations: string[]
  pending: boolean
  gradingVersion: string
  thresholdRule: string
  disposition: string
}

/**
 * 病虫害→植保联动：上报警情后按统一分级规则推荐防治措施。
 * 发生程度缺失时返回「待补」结论，不产出任何处置建议。
 */
export function getTreatmentRecommendation(values: Record<string, string>): PestRecommendation {
  const severity = normalizeSeverity(values['发生程度'])
  const pestType = values['病虫种类'] ?? ''
  if (severity === PENDING_SEVERITY) {
    return {
      threat: '待评估',
      severity: PENDING_SEVERITY,
      recommendations: [],
      pending: true,
      gradingVersion: GRADING_RULE_VERSION,
      thresholdRule: '发生程度待补，暂不参与分级与建议',
      disposition: '补录测量值与发生程度后再生成处置复核意见',
    }
  }
  const threshold = SEVERITY_THRESHOLDS[severity]
  return {
    threat: threatLevel(pestType, severity as PestSeverity),
    severity,
    recommendations: recommendTreatment(severity as PestSeverity),
    pending: false,
    gradingVersion: GRADING_RULE_VERSION,
    thresholdRule: threshold.gradingRule,
    disposition: threshold.disposition,
  }
}

export function domainSnapshot(rows: EntryRow[]) {
  const severityCounts: Record<string, number> = {}
  for (const row of rows) {
    const sev = normalizeSeverity(String(row['发生程度'] ?? ''))
    severityCounts[sev] = (severityCounts[sev] ?? 0) + 1
  }
  return {
    module: MODULE,
    entity: ENTITY,
    artifact: `${ENTITY}状态记录`,
    count: rows.length,
    abnormal: rows.filter((row) => row.abnormal).length,
    pendingFill: rows.filter((row) => normalizeSeverity(String(row['发生程度'] ?? '')) === PENDING_SEVERITY).length,
    severityCounts,
    byStatus: Object.fromEntries(
      STATUS_ORDER.map((status) => [status, rows.filter((row) => row.status === status).length]),
    ),
  }
}
