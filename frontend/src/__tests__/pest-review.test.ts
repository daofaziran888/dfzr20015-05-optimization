/**
 * 病虫害复测与处置复核领域规则测试
 * 覆盖：统一分级口径、迟到重度、幂等重试、待补不参与建议、
 * 同发生记录比较边界、回执只登记一次、办理确认依据可查、后续接手人。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import {
  GRADING_RULE_VERSION,
  SEVERITY_THRESHOLDS,
} from '@/services/business-rules'
import {
  PENDING_SEVERITY,
  assignFollowUpOwner,
  buildReview,
  confirmReceipt,
  createEmptyReviewState,
  isSameOccurrence,
  listReviews,
  normalizeSeverity,
  pickBasisSample,
  registerReceipt,
  sampleToken,
  submitSample,
  traceAdviceBasis,
} from '@/services/pest-review'
import type { PestReviewState } from '@/services/pest-review'

const base = {
  crop: '水稻',
  plotId: 'A02',
  pestType: '稻飞虱',
  occurrenceId: 'OCC-2026-001',
}

function stateWith(...steps: Array<(state: PestReviewState) => void>): PestReviewState {
  const state = createEmptyReviewState()
  for (const step of steps) step(state)
  return state
}

describe('统一分级规则与阈值口径', () => {
  it('中度与重度阈值和处置口径明确且互不重叠', () => {
    expect(SEVERITY_THRESHOLDS['中度'].gradingRule).toContain('500')
    expect(SEVERITY_THRESHOLDS['中度'].gradingRule).toContain('1500')
    expect(SEVERITY_THRESHOLDS['重度'].gradingRule).toContain('1500')
    expect(SEVERITY_THRESHOLDS['中度'].disposition).toContain('低毒化学药剂')
    expect(SEVERITY_THRESHOLDS['重度'].disposition).toContain('应急')
  })

  it('首测与复测生成的意见都带同一个规则版本', () => {
    const state = stateWith(
      (s) => {
        submitSample(s, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
      },
      (s) => {
        submitSample(s, { ...base, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-03T08:00:00Z' })
      },
    )
    expect(state.advices.every((a) => a.gradingVersion === GRADING_RULE_VERSION)).toBe(true)
  })
})

describe('发生记录比较边界', () => {
  it('作物、地块、病虫、发生编号全一致才算同一发生记录', () => {
    expect(isSameOccurrence(base, { ...base })).toBe(true)
    expect(isSameOccurrence(base, { ...base, plotId: 'A03' })).toBe(false)
    expect(isSameOccurrence(base, { ...base, crop: '玉米' })).toBe(false)
    expect(isSameOccurrence(base, { ...base, pestType: '螟虫' })).toBe(false)
  })

  it('别处地块的重度样本不会抬高本次发生记录的风险', () => {
    const state = stateWith(
      (s) => {
        submitSample(s, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
      },
      (s) => {
        submitSample(s, {
          ...base,
          plotId: 'B09',
          occurrenceId: 'OCC-OTHER',
          severity: '重度',
          sampleKind: '复测',
          sampledAt: '2026-08-02T08:00:00Z',
        })
      },
    )
    const review = buildReview(state, base.occurrenceId)
    expect(review.currentSeverity).toBe('中度')
    expect(review.basisSample?.plotId).toBe('A02')
    expect(state.advices.filter((a) => a.occurrenceId === base.occurrenceId).at(-1)?.severity).toBe('中度')
  })
})

describe('待补样本不参与建议', () => {
  it('缺发生程度归一化为待补，且不作为依据样本', () => {
    expect(normalizeSeverity('')).toBe(PENDING_SEVERITY)
    expect(normalizeSeverity('严重')).toBe(PENDING_SEVERITY)
    const state = stateWith((s) => {
      submitSample(s, { ...base, severity: '', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    })
    const review = buildReview(state, base.occurrenceId)
    expect(review.currentSeverity).toBe(PENDING_SEVERITY)
    expect(review.reviewStatus).toBe('待补')
    expect(review.advices).toHaveLength(0)
    expect(pickBasisSample(review.samples)).toBeNull()
  })

  it('待补测量后补录为中度，才生成处置意见', () => {
    const state = createEmptyReviewState()
    const first = submitSample(state, { ...base, severity: '', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    expect(first.changed).toBe(true)
    expect(state.advices).toHaveLength(0)
    submitSample(state, { ...base, severity: '中度', sampleKind: '复测', sampledAt: '2026-08-02T08:00:00Z' })
    const review = buildReview(state, base.occurrenceId)
    expect(review.currentSeverity).toBe('中度')
    expect(review.advices).toHaveLength(1)
  })
})

describe('幂等：重试提交不重复', () => {
  it('同一令牌样本重复提交只保留一份样本和一份意见', () => {
    const state = createEmptyReviewState()
    const input = { ...base, severity: '中度', sampleKind: '首测' as const, sampledAt: '2026-08-01T08:00:00Z', measuredValue: '百丛900头' }
    const r1 = submitSample(state, input)
    const r2 = submitSample(state, input)
    const r3 = submitSample(state, input)
    expect(r1.changed).toBe(true)
    expect(r2.changed).toBe(false)
    expect(r3.changed).toBe(false)
    expect(state.samples).toHaveLength(1)
    expect(state.advices).toHaveLength(1)
    expect(sampleToken(state.samples[0])).toContain(base.occurrenceId)
  })

  it('同一回执编号重试只登记一次', () => {
    const state = stateWith((s) => {
      submitSample(s, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    })
    const receiptInput = {
      occurrenceId: base.occurrenceId,
      receiptId: 'RCP-FIXED-01',
      pesticide: '吡虫啉',
      dosage: '20克/亩',
      operator: '李四',
    }
    const r1 = registerReceipt(state, receiptInput)
    const r2 = registerReceipt(state, receiptInput)
    expect(r1.changed).toBe(true)
    expect(r2.changed).toBe(false)
    expect(state.receipts).toHaveLength(1)
  })
})

describe('迟到的重度复测与已执行的中度回执', () => {
  function setupScenario(): PestReviewState {
    const state = createEmptyReviewState()
    // 首测中度，植保人员已在线下完成第一次处置并补记回执
    submitSample(state, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    registerReceipt(state, {
      occurrenceId: base.occurrenceId,
      receiptId: 'RCP-MID-01',
      pesticide: '吡虫啉',
      dosage: '20克/亩',
      operator: '李四',
    })
    return state
  }

  it('重度复测迟到后：中度意见标记已替代、中度回执仍可查且只登记一次', () => {
    const state = setupScenario()
    submitSample(state, { ...base, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-04T08:00:00Z' })
    const review = buildReview(state, base.occurrenceId)

    expect(review.advices).toHaveLength(2)
    const mid = review.advices.find((a) => a.severity === '中度')!
    const heavy = review.advices.find((a) => a.severity === '重度')!
    expect(mid.active).toBe(false)
    expect(mid.replacedBy).toBe(heavy.adviceId)
    expect(heavy.active).toBe(true)
    expect(review.currentSeverity).toBe('重度')

    // 已执行的中度回执保留、可查，未被重复登记
    expect(review.receipts).toHaveLength(1)
    expect(review.receipts[0].receiptId).toBe('RCP-MID-01')
    expect(review.receipts[0].adviceSeverity).toBe('中度')
  })

  it('重度建议到达后生成待接手任务，指派后能找到具体接手人', () => {
    const state = setupScenario()
    submitSample(state, { ...base, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-04T08:00:00Z' })
    const review = buildReview(state, base.occurrenceId)
    expect(review.followUps).toHaveLength(1)
    const task = review.followUps[0]
    expect(task.status).toBe('待接手')
    expect(task.owner).toBe('')

    const assigned = assignFollowUpOwner(state, task.taskId, '王五')
    expect(assigned.changed).toBe(true)
    const after = buildReview(state, base.occurrenceId)
    expect(after.followUps[0].owner).toBe('王五')
    expect(after.followUps[0].accepted).toBe(true)
    // 重复指派同一人幂等
    const again = assignFollowUpOwner(state, task.taskId, '王五')
    expect(again.changed).toBe(false)
  })

  it('迟到的中度回执与重度回执同时到达时，各自只登记一次且都可查', () => {
    const state = setupScenario()
    submitSample(state, { ...base, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-04T08:00:00Z' })
    // 网络恢复后两份回执同时补报
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-MID-01', pesticide: '吡虫啉' })
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-HEAVY-01', pesticide: '高效氯氰菊酯' })
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-HEAVY-01', pesticide: '高效氯氰菊酯' })
    const review = buildReview(state, base.occurrenceId)
    expect(review.receipts.map((r) => r.receiptId).sort()).toEqual(['RCP-HEAVY-01', 'RCP-MID-01'])
  })
})

describe('办理确认：依据样本与分级依据可追溯', () => {
  it('确认回执时能回溯复核意见、采用样本和分级阈值', () => {
    const state = createEmptyReviewState()
    submitSample(state, { ...base, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z', measuredValue: '百丛900头' })
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-1', pesticide: '吡虫啉' })
    const result = confirmReceipt(state, 'RCP-1')
    expect(result.ok).toBe(true)
    expect(result.advice?.severity).toBe('中度')
    expect(result.basisSample?.severity).toBe('中度')
    expect(result.advice?.thresholdRule).toBe(SEVERITY_THRESHOLDS['中度'].gradingRule)

    const traced = traceAdviceBasis(state, result.advice!.adviceId)
    expect(traced.basisSample?.sampleId).toBe(result.advice?.basisSampleId)
    expect(traced.threshold?.disposition).toContain('低毒化学药剂')

    // 重复确认幂等，依据仍可查
    const again = confirmReceipt(state, 'RCP-1')
    expect(again.ok).toBe(true)
    expect(again.message).toContain('已确认过')
  })

  it('没有复核意见时拒绝登记回执，避免无依据处置', () => {
    const state = createEmptyReviewState()
    submitSample(state, { ...base, severity: '', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    const result = registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-X', pesticide: '吡虫啉' })
    expect(result.changed).toBe(false)
    expect(result.message).toContain('暂无处置复核意见')
  })
})

describe('发生记录列表与状态流转', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('按最近样本到达时间倒序列出全部发生记录', () => {
    const state = createEmptyReviewState()
    submitSample(state, { ...base, severity: '轻度', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    submitSample(state, { ...base, occurrenceId: 'OCC-2', plotId: 'C03', severity: '中度', sampleKind: '首测', sampledAt: '2026-08-02T08:00:00Z' })
    const reviews = listReviews(state)
    expect(reviews).toHaveLength(2)
    expect(reviews[0].occurrenceId).toBe('OCC-2')
  })

  it('全流程：待补 → 中度处置确认闭环 → 迟到重度重新进入处置中并接手', () => {
    const state = createEmptyReviewState()
    submitSample(state, { ...base, severity: '', sampleKind: '首测', sampledAt: '2026-08-01T08:00:00Z' })
    expect(buildReview(state, base.occurrenceId).reviewStatus).toBe('待补')

    submitSample(state, { ...base, severity: '中度', sampleKind: '复测', sampledAt: '2026-08-02T08:00:00Z' })
    registerReceipt(state, { occurrenceId: base.occurrenceId, receiptId: 'RCP-1', pesticide: '吡虫啉' })
    confirmReceipt(state, 'RCP-1')
    expect(buildReview(state, base.occurrenceId).reviewStatus).toBe('已闭环')

    submitSample(state, { ...base, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-05T08:00:00Z' })
    const during = buildReview(state, base.occurrenceId)
    expect(during.reviewStatus).toBe('处置中')
    assignFollowUpOwner(state, during.followUps[0].taskId, '赵六')
    expect(buildReview(state, base.occurrenceId).reviewStatus).toBe('已闭环')
  })
})
