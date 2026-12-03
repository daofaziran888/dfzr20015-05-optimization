/**
 * 手机端 PWA 复核核心测试
 * 验证 desk/pest-review.js 与 TS 侧共用同一套分级口径与幂等规则。
 */
import { describe, expect, it } from 'vitest'
import * as desk from '../../public/desk/pest-review.js'

const {
  GRADING_VERSION,
  PENDING_SEVERITY,
  SEVERITY_THRESHOLDS,
  createEmptyState,
  submitSample,
  registerReceipt,
  confirmReceipt,
  assignFollowUpOwner,
  buildReview,
  listReviews,
  normalizeSeverity,
} = desk

const base = {
  crop: '水稻',
  plotId: 'A02',
  pestType: '稻飞虱',
  occurrenceId: 'OCC-DESK-1',
}

describe('手机端分级口径与 TS 侧一致', () => {
  it('规则版本为 v2.0，中度/重度阈值明确', () => {
    expect(GRADING_VERSION).toBe('病虫害分级规则 v2.0')
    expect(SEVERITY_THRESHOLDS['中度'].gradingRule).toContain('500头至1500头')
    expect(SEVERITY_THRESHOLDS['重度'].gradingRule).toContain('1500头')
  })

  it('缺程度归一化为待补，不产出建议', () => {
    expect(normalizeSeverity('')).toBe(PENDING_SEVERITY)
    const state = createEmptyState()
    submitSample(state, { ...base, severity: '', sampleKind: '首测', sampledAt: '2026-08-01' })
    const review = buildReview(state, base.occurrenceId)
    expect(review.currentSeverity).toBe(PENDING_SEVERITY)
    expect(review.advices).toHaveLength(0)
  })

  it('同令牌样本重试不重复，同编号回执重试不重复', () => {
    const state = createEmptyState()
    const input = { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01', measuredValue: '百丛900头' }
    expect(submitSample(state, input).changed).toBe(true)
    expect(submitSample(state, input).changed).toBe(false)
    expect(state.samples).toHaveLength(1)
    expect(state.advices).toHaveLength(1)

    const receipt = { occurrenceId: base.occurrenceId, receiptId: 'RCP-D-1', pesticide: '吡虫啉' }
    expect(registerReceipt(state, receipt).changed).toBe(true)
    expect(registerReceipt(state, receipt).changed).toBe(false)
    expect(state.receipts).toHaveLength(1)
  })

  it('迟到重度复测：中度回执保留一次、意见被替代、后续任务可派接手人', () => {
    const state = createEmptyState()
    submitSample(state, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01' })
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-D-1', pesticide: '吡虫啉' })
    submitSample(state, { ...base, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-04' })

    const review = buildReview(state, base.occurrenceId)
    expect(review.receipts).toHaveLength(1)
    expect(review.advices.find((a) => a.active)?.severity).toBe('重度')
    expect(review.followUps).toHaveLength(1)

    assignFollowUpOwner(state, review.followUps[0].taskId, '王五')
    const after = buildReview(state, base.occurrenceId)
    expect(after.followUps[0].owner).toBe('王五')
  })

  it('办理确认可回溯采用样本与分级依据', () => {
    const state = createEmptyState()
    submitSample(state, { ...base, severity: '重度', sampleKind: '首测', sampledAt: '2026-08-01' })
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-D-2', pesticide: '高效氯氰菊酯' })
    const result = confirmReceipt(state, 'RCP-D-2')
    expect(result.ok).toBe(true)
    expect(result.basisSample?.severity).toBe('重度')
    expect(result.advice?.thresholdRule).toContain('1500头')
    expect(listReviews(state)).toHaveLength(1)
  })

  it('别处地块的重度样本不抬高本次风险', () => {
    const state = createEmptyState()
    submitSample(state, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01' })
    submitSample(state, { ...base, plotId: 'Z09', occurrenceId: 'OCC-DESK-2', severity: '重度', sampleKind: '复测', sampledAt: '2026-08-02' })
    expect(buildReview(state, base.occurrenceId).currentSeverity).toBe('中度')
  })
})
