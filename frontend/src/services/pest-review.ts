/**
 * 病虫害复测与处置复核领域服务
 *
 * 设计要点（对应业务口径）：
 * 1. 以「本次发生记录」为聚合边界：同一作物、地块、病虫种类与发生编号的首测、复测才互相比较，
 *    别处地块的重度样本不会抬高本次风险。
 * 2. 分级口径全流程唯一：首测与复测共用 GRADING_RULE_VERSION，中度/重度阈值见 SEVERITY_THRESHOLDS。
 * 3. 所有写入均为幂等 upsert：按样本编号（样本令牌）、意见编号、回执编号去重，
 *    重试提交同一份样本或回执不会重复形成处置意见。
 * 4. 复测缺发生程度时记为「待补」，不按轻度参与建议，也不能作为分级依据样本。
 * 5. 迟到的重度复测到达后：已执行的中度回执仍可查且只登记一次；原中度意见标记「已替代」，
 *    按重度生成新意见，并为未完成的后续动作派具体接手人。
 */
import {
  GRADING_RULE_VERSION,
  SEVERITY_THRESHOLDS,
  recommendTreatment,
  threatLevel,
} from '@/services/business-rules'
import type { PestSeverity, SeverityThreshold } from '@/services/business-rules'

/** 复测缺发生程度时的展示与判定状态。 */
export const PENDING_SEVERITY = '待补' as const
export type PendingSeverity = typeof PENDING_SEVERITY
export type SeverityOrPending = PestSeverity | PendingSeverity

export type SampleKind = '首测' | '复测'
export type ReviewStatus = '待补' | '进行中' | '处置中' | '已闭环'

export interface PestSampleRecord {
  sampleId: string
  occurrenceId: string
  crop: string
  plotId: string
  pestType: string
  severity: SeverityOrPending
  measuredValue: string
  sampleKind: SampleKind
  inspector: string
  sampledAt: string
  arrivedAt: string
}

export interface PestAdviceRecord {
  adviceId: string
  occurrenceId: string
  basisSampleId: string
  severity: PestSeverity
  threat: string
  recommendations: string[]
  thresholdRule: string
  disposition: string
  gradingVersion: string
  active: boolean
  replacedBy: string | null
  createdAt: string
}

export interface TreatmentReceiptRecord {
  receiptId: string
  occurrenceId: string
  adviceId: string
  adviceSeverity: PestSeverity
  pesticide: string
  dosage: string
  appliedAt: string
  operator: string
  executed: boolean
  confirmedAt: string | null
  note: string
  createdAt: string
}

export interface FollowUpTaskRecord {
  taskId: string
  occurrenceId: string
  sourceAdviceId: string
  severity: PestSeverity
  requiredActions: string[]
  owner: string
  accepted: boolean
  acceptedAt: string | null
  status: '待接手' | '已接手'
  createdAt: string
}

export interface OccurrenceReview {
  occurrenceId: string
  crop: string
  plotId: string
  pestType: string
  samples: PestSampleRecord[]
  advices: PestAdviceRecord[]
  receipts: TreatmentReceiptRecord[]
  followUps: FollowUpTaskRecord[]
  basisSample: PestSampleRecord | null
  currentSeverity: SeverityOrPending
  reviewStatus: ReviewStatus
  latestArrivedAt: string
}

export interface PestReviewState {
  gradingVersion: string
  samples: PestSampleRecord[]
  advices: PestAdviceRecord[]
  receipts: TreatmentReceiptRecord[]
  followUps: FollowUpTaskRecord[]
}

export interface PestMutationResult {
  changed: boolean
  message: string
  review: OccurrenceReview
}

export function createEmptyReviewState(): PestReviewState {
  return {
    gradingVersion: GRADING_RULE_VERSION,
    samples: [],
    advices: [],
    receipts: [],
    followUps: [],
  }
}

/** 发生范围是否相同：作物、地块、病虫种类、本次发生编号全部一致才参与比较。 */
export function isSameOccurrence(a: {
  crop: string
  plotId: string
  pestType: string
  occurrenceId?: string
}, b: {
  crop: string
  plotId: string
  pestType: string
  occurrenceId?: string
}): boolean {
  return (
    a.crop.trim() === b.crop.trim() &&
    a.plotId.trim() === b.plotId.trim() &&
    a.pestType.trim() === b.pestType.trim() &&
    (a.occurrenceId ?? '').trim() === (b.occurrenceId ?? '').trim()
  )
}

/** 归一化发生程度：空值/待补/非法值一律视为「待补」，绝不按轻度兜底。 */
export function normalizeSeverity(value: string | undefined): SeverityOrPending {
  const text = (value ?? '').trim()
  if (text === '轻度' || text === '中度' || text === '重度') {
    return text
  }
  return PENDING_SEVERITY
}

const SEVERITY_RANK: Record<SeverityOrPending, number> = {
  [PENDING_SEVERITY]: -1,
  '轻度': 1,
  '中度': 2,
  '重度': 3,
}

/** 重试提交同一样本的判定令牌：同一发生记录下同一测量点、同一测量时间即同一份样本。 */
export function sampleToken(sample: {
  occurrenceId: string
  sampleKind: SampleKind
  measuredValue: string
  sampledAt: string
}): string {
  return [
    sample.occurrenceId,
    sample.sampleKind,
    sample.sampledAt,
    (sample.measuredValue ?? '').trim(),
  ].join('|')
}

/** 依据样本选择：只在有明确程度的样本中取最高程度，程度并列时取较晚到达的复测。 */
export function pickBasisSample(samples: PestSampleRecord[]): PestSampleRecord | null {
  const graded = samples.filter((sample) => sample.severity !== PENDING_SEVERITY)
  if (!graded.length) {
    return null
  }
  return graded.reduce((best, current) => {
    const rankGap = SEVERITY_RANK[current.severity] - SEVERITY_RANK[best.severity]
    if (rankGap > 0) {
      return current
    }
    if (rankGap < 0) {
      return best
    }
    if (current.sampleKind === '复测' && best.sampleKind !== '复测') {
      return current
    }
    return current.arrivedAt > best.arrivedAt ? current : best
  })
}

function buildOccurrenceId(input: { crop: string; plotId: string; pestType: string; occurrenceId?: string }): string {
  const explicit = (input.occurrenceId ?? '').trim()
  if (explicit) {
    return explicit
  }
  return `${input.plotId.trim()}#${input.pestType.trim()}#${input.crop.trim()}`
}

type CollectionKey = 'samples' | 'advices' | 'receipts' | 'followUps'

function nextId(state: PestReviewState, key: CollectionKey): string {
  let prefix = ''
  let max = 0
  if (key === 'samples') {
    prefix = 'SMP'
    for (const item of state.samples) {
      const matched = /(\d+)$/.exec(item.sampleId)
      if (matched) max = Math.max(max, Number(matched[1]))
    }
  } else if (key === 'advices') {
    prefix = 'ADV'
    for (const item of state.advices) {
      const matched = /(\d+)$/.exec(item.adviceId)
      if (matched) max = Math.max(max, Number(matched[1]))
    }
  } else if (key === 'receipts') {
    prefix = 'RCP'
    for (const item of state.receipts) {
      const matched = /(\d+)$/.exec(item.receiptId)
      if (matched) max = Math.max(max, Number(matched[1]))
    }
  } else {
    prefix = 'TSK'
    for (const item of state.followUps) {
      const matched = /(\d+)$/.exec(item.taskId)
      if (matched) max = Math.max(max, Number(matched[1]))
    }
  }
  return `${prefix}-${String(max + 1).padStart(4, '0')}`
}

/**
 * 幂等提交一份样本（首测或复测，可能迟到）。
 * 同一令牌的样本重复/重试提交时直接复用原记录，不会产生第二份样本或第二份意见。
 */
export function submitSample(
  state: PestReviewState,
  input: {
    crop: string
    plotId: string
    pestType: string
    occurrenceId?: string
    severity?: string
    measuredValue?: string
    sampleKind?: SampleKind
    inspector?: string
    sampledAt?: string
    sampleId?: string
  },
): PestMutationResult {
  const occurrenceId = buildOccurrenceId(input)
  const severity = normalizeSeverity(input.severity)
  const now = new Date().toISOString()
  const incoming: PestSampleRecord = {
    sampleId: (input.sampleId ?? '').trim() || nextId(state, 'samples'),
    occurrenceId,
    crop: input.crop.trim(),
    plotId: input.plotId.trim(),
    pestType: input.pestType.trim(),
    severity,
    measuredValue: (input.measuredValue ?? '').trim(),
    sampleKind: input.sampleKind === '复测' ? '复测' : '首测',
    inspector: (input.inspector ?? '').trim(),
    sampledAt: (input.sampledAt ?? '').trim() || now,
    arrivedAt: now,
  }

  const duplicate = state.samples.find(
    (sample) =>
      isSameOccurrence(sample, incoming) &&
      sampleToken(sample) === sampleToken(incoming),
  )
  if (duplicate) {
    return {
      changed: false,
      message: severity === PENDING_SEVERITY
        ? `样本 ${duplicate.sampleId} 已存在（待补），重试提交未重复登记`
        : `样本 ${duplicate.sampleId} 已存在，重试提交未重复形成处置意见`,
      review: buildReview(state, occurrenceId),
    }
  }

  state.samples = [...state.samples, incoming]
  reconcileAdvices(state, occurrenceId)
  const review = buildReview(state, occurrenceId)
  const message = severity === PENDING_SEVERITY
    ? `样本 ${incoming.sampleId} 已登记，发生程度待补，暂不参与处置建议`
    : `样本 ${incoming.sampleId} 已登记，处置复核意见已按${GRADING_RULE_VERSION}核对`
  return { changed: true, message, review }
}

/** 依据最新样本集合重算处置复核意见；已有等价意见保持不变，保证幂等。 */
function reconcileAdvices(state: PestReviewState, occurrenceId: string): void {
  const samples = state.samples.filter((sample) => sample.occurrenceId === occurrenceId)
  const basis = pickBasisSample(samples)
  if (!basis || basis.severity === PENDING_SEVERITY) {
    return
  }
  const severity = basis.severity as PestSeverity
  const threshold = SEVERITY_THRESHOLDS[severity]
  const activeAdvice = state.advices.find((advice) => advice.occurrenceId === occurrenceId && advice.active)

  if (activeAdvice && activeAdvice.basisSampleId === basis.sampleId && activeAdvice.severity === severity) {
    return
  }

  const createdAt = new Date().toISOString()
  const advice: PestAdviceRecord = {
    adviceId: nextId(state, 'advices'),
    occurrenceId,
    basisSampleId: basis.sampleId,
    severity,
    threat: threatLevel(basis.pestType, severity),
    recommendations: recommendTreatment(severity),
    thresholdRule: threshold.gradingRule,
    disposition: threshold.disposition,
    gradingVersion: state.gradingVersion,
    active: true,
    replacedBy: null,
    createdAt,
  }

  const previousActive = state.advices.find(
    (item) => item.occurrenceId === occurrenceId && item.active,
  ) ?? null
  state.advices = state.advices.map((item) => {
    if (item.occurrenceId === occurrenceId && item.active) {
      return { ...item, active: false, replacedBy: advice.adviceId }
    }
    return item
  })

  state.advices = [...state.advices, advice]

  // 迟到的更高级别建议到达：已完成的回执只登记一次；未完成的后续动作派具体接手人。
  if (previousActive && SEVERITY_RANK[advice.severity] > SEVERITY_RANK[previousActive.severity]) {
    const replaced: PestAdviceRecord = previousActive
    const alreadyHasTask = state.followUps.some(
      (task) => task.occurrenceId === occurrenceId && task.sourceAdviceId === replaced.adviceId,
    )
    if (!alreadyHasTask) {
      state.followUps = [
        ...state.followUps,
        {
          taskId: nextId(state, 'followUps'),
          occurrenceId,
          sourceAdviceId: replaced.adviceId,
          severity: advice.severity,
          requiredActions: advice.recommendations,
          owner: '',
          accepted: false,
          acceptedAt: null,
          status: '待接手',
          createdAt,
        },
      ]
    }
  }
}

/**
 * 幂等登记执行回执（手机补记线下已完成的处置）。
 * 回执按回执编号去重；重试提交同一回执只返回原记录，不重复登记。
 */
export function registerReceipt(
  state: PestReviewState,
  input: {
    occurrenceId: string
    receiptId?: string
    adviceId?: string
    pesticide: string
    dosage?: string
    appliedAt?: string
    operator?: string
    executed?: boolean
    note?: string
  },
): PestMutationResult {
  const occurrenceId = input.occurrenceId.trim()
  const review = buildReview(state, occurrenceId)
  if (!review.samples.length) {
    return { changed: false, message: '未找到对应发生记录，无法登记执行回执', review }
  }

  const explicitId = (input.receiptId ?? '').trim()
  const duplicate = explicitId
    ? state.receipts.find((receipt) => receipt.receiptId === explicitId)
    : undefined
  if (duplicate) {
    return {
      changed: false,
      message: `回执 ${duplicate.receiptId} 已登记，重试提交未重复登记，处置仍只记录一次`,
      review: buildReview(state, occurrenceId),
    }
  }

  const advice =
    state.advices.find((item) => item.adviceId === (input.adviceId ?? '').trim() && item.occurrenceId === occurrenceId)
    ?? review.advices.find((item) => item.active)
    ?? review.advices[0]
    ?? null
  if (!advice) {
    return { changed: false, message: '该发生记录暂无处置复核意见，回执暂不能登记', review }
  }

  const receipt: TreatmentReceiptRecord = {
    receiptId: explicitId || nextId(state, 'receipts'),
    occurrenceId,
    adviceId: advice.adviceId,
    adviceSeverity: advice.severity,
    pesticide: input.pesticide.trim(),
    dosage: (input.dosage ?? '').trim(),
    appliedAt: (input.appliedAt ?? '').trim() || new Date().toISOString(),
    operator: (input.operator ?? '').trim(),
    executed: input.executed !== false,
    confirmedAt: null,
    note: (input.note ?? '').trim(),
    createdAt: new Date().toISOString(),
  }
  state.receipts = [...state.receipts, receipt]
  return {
    changed: true,
    message: `回执 ${receipt.receiptId} 已按${advice.severity}建议登记一次`,
    review: buildReview(state, occurrenceId),
  }
}

/** 植保办理确认：通过复核意见回溯实际采用的样本与分级依据。 */
export function confirmReceipt(
  state: PestReviewState,
  receiptId: string,
): { ok: boolean; message: string; receipt: TreatmentReceiptRecord | null; advice: PestAdviceRecord | null; basisSample: PestSampleRecord | null } {
  const receipt = state.receipts.find((item) => item.receiptId === receiptId) ?? null
  if (!receipt) {
    return { ok: false, message: `回执 ${receiptId} 不存在`, receipt: null, advice: null, basisSample: null }
  }
  const advice = state.advices.find((item) => item.adviceId === receipt.adviceId) ?? null
  const basisSample = advice
    ? state.samples.find((sample) => sample.sampleId === advice.basisSampleId) ?? null
    : null
  if (receipt.confirmedAt) {
    return {
      ok: true,
      message: `回执 ${receiptId} 已确认过，办理依据仍可查：${advice?.adviceId ?? '—'} / 样本 ${advice?.basisSampleId ?? '—'}`,
      receipt,
      advice,
      basisSample,
    }
  }
  state.receipts = state.receipts.map((item) =>
    item.receiptId === receiptId ? { ...item, confirmedAt: new Date().toISOString() } : item,
  )
  return {
    ok: true,
    message: `回执 ${receiptId} 已确认，采用样本 ${advice?.basisSampleId ?? '—'}，分级依据：${advice?.thresholdRule ?? '—'}（${advice?.gradingVersion ?? '—'}）`,
    receipt: { ...receipt, confirmedAt: new Date().toISOString() },
    advice,
    basisSample,
  }
}

/** 重度建议到达后，未完成的后续动作指定具体接手人。 */
export function assignFollowUpOwner(
  state: PestReviewState,
  taskId: string,
  owner: string,
): PestMutationResult {
  const task = state.followUps.find((item) => item.taskId === taskId)
  if (!task) {
    const empty = buildReview(state, '')
    return { changed: false, message: `后续任务 ${taskId} 不存在`, review: empty }
  }
  const name = owner.trim()
  if (!name) {
    return { changed: false, message: '接手人不能为空', review: buildReview(state, task.occurrenceId) }
  }
  if (task.accepted && task.owner === name) {
    return { changed: false, message: `任务 ${taskId} 已由 ${name} 接手`, review: buildReview(state, task.occurrenceId) }
  }
  state.followUps = state.followUps.map((item) =>
    item.taskId === taskId
      ? { ...item, owner: name, accepted: true, acceptedAt: new Date().toISOString(), status: '已接手' }
      : item,
  )
  return {
    changed: true,
    message: `剩余处置已明确接手人 ${name}`,
    review: buildReview(state, task.occurrenceId),
  }
}

/** 按发生记录汇总复核视图，供手机面板和办理确认页使用。 */
export function buildReview(state: PestReviewState, occurrenceId: string): OccurrenceReview {
  const samples = state.samples.filter((sample) => sample.occurrenceId === occurrenceId)
  const advices = state.advices.filter((advice) => advice.occurrenceId === occurrenceId)
  const receipts = state.receipts.filter((receipt) => receipt.occurrenceId === occurrenceId)
  const followUps = state.followUps.filter((task) => task.occurrenceId === occurrenceId)
  const basisSample = pickBasisSample(samples)
  const currentSeverity: SeverityOrPending = basisSample ? basisSample.severity : PENDING_SEVERITY

  let reviewStatus: ReviewStatus
  if (!basisSample) {
    reviewStatus = '待补'
  } else if (receipts.some((receipt) => receipt.executed && receipt.confirmedAt)) {
    const hasOpenFollowUp = followUps.some((task) => !task.accepted)
    reviewStatus = hasOpenFollowUp ? '处置中' : '已闭环'
  } else if (receipts.length || advices.length) {
    reviewStatus = '处置中'
  } else {
    reviewStatus = '进行中'
  }

  return {
    occurrenceId,
    crop: samples[0]?.crop ?? '',
    plotId: samples[0]?.plotId ?? '',
    pestType: samples[0]?.pestType ?? '',
    samples,
    advices,
    receipts,
    followUps,
    basisSample,
    currentSeverity,
    reviewStatus,
    latestArrivedAt: samples.reduce((latest, sample) => (sample.arrivedAt > latest ? sample.arrivedAt : latest), ''),
  }
}

/** 列出全部发生记录的复核视图（按最近到达时间倒序）。 */
export function listReviews(state: PestReviewState): OccurrenceReview[] {
  const ids = [...new Set(state.samples.map((sample) => sample.occurrenceId))]
  return ids
    .map((id) => buildReview(state, id))
    .sort((a, b) => (a.latestArrivedAt < b.latestArrivedAt ? 1 : -1))
}

/** 处置复核意见 → 实际采用的样本与分级依据（办理确认时追溯用）。 */
export function traceAdviceBasis(
  state: PestReviewState,
  adviceId: string,
): { advice: PestAdviceRecord | null; basisSample: PestSampleRecord | null; threshold: SeverityThreshold | null } {
  const advice = state.advices.find((item) => item.adviceId === adviceId) ?? null
  const basisSample = advice
    ? state.samples.find((sample) => sample.sampleId === advice.basisSampleId) ?? null
    : null
  const threshold = advice ? SEVERITY_THRESHOLDS[advice.severity] : null
  return { advice, basisSample, threshold }
}
