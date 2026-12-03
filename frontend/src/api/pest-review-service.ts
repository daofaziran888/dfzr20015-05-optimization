/**
 * 病虫害复核应用服务
 *
 * 在 pest-review 领域服务之上负责：
 * - 复核状态持久化（独立 localStorage 键，与业务台账隔离）
 * - 样本/回执/后续任务镜像到 pest / treatment / task_assign 台账，工作台可直接检索
 * - 所有入口均为幂等调用，同步重试不会重复建单或重复形成处置意见
 */
import { readReviewState, writeReviewState, resetReviewState } from '@/data/pest-review-store'
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { MODULE_BY_KEY } from '@/data/modules'
import * as review from '@/services/pest-review'
import { GRADING_RULE_VERSION } from '@/services/business-rules'
import type {
  FollowUpTaskRecord,
  OccurrenceReview,
  PestMutationResult,
  PestReviewState,
  PestSampleRecord,
  TreatmentReceiptRecord,
} from '@/services/pest-review'

export type SampleSubmission = {
  crop: string
  plotId: string
  pestType: string
  occurrenceId?: string
  severity?: string
  measuredValue?: string
  sampleKind?: '首测' | '复测'
  inspector?: string
  sampledAt?: string
  sampleId?: string
}

export type ReceiptSubmission = {
  occurrenceId: string
  receiptId?: string
  adviceId?: string
  pesticide: string
  dosage?: string
  appliedAt?: string
  operator?: string
  executed?: boolean
  note?: string
}

function withState<T>(fn: (state: PestReviewState) => T): T {
  const state = readReviewState()
  const result = fn(state)
  writeReviewState(state)
  return result
}

function toDateText(value: string): string {
  if (!value) return ''
  return value.length >= 10 ? value.slice(0, 10) : value
}

function nextRowId(rows: EntryRow[]): number {
  return Math.max(0, ...rows.map((row) => Number(row.id) || 0)) + 1
}

function blankRow(id: number, status: string, pending: boolean): EntryRow {
  return { id, status, pending, abnormal: false }
}

/** 样本镜像到病虫害台账；同一 sampleId 只镜像一次。 */
function mirrorSample(sample: PestSampleRecord, state: PestReviewState): void {
  const meta = MODULE_BY_KEY.get('pest')
  if (!meta) return
  const rows = listRows('pest')
  const registerNo = `PRV-${sample.sampleId}`
  if (rows.some((row) => String(row['登记编号']) === registerNo)) {
    return
  }
  const pendingFill = sample.severity === review.PENDING_SEVERITY
  const row: EntryRow = {
    ...blankRow(nextRowId(rows), pendingFill ? '待确认' : '已确认', pendingFill),
    ...Object.fromEntries(meta.fields.map((field) => [field, ''])),
    '发现日期': toDateText(sample.sampledAt),
    '病虫种类': sample.pestType,
    '发生程度': sample.severity,
    '危害部位': '',
    '地块编号': sample.plotId,
    '种植作物': sample.crop,
    '登记编号': registerNo,
    '负责人': sample.inspector,
    '生效版本': state.gradingVersion,
    '备注说明': `发生记录 ${sample.occurrenceId} · ${sample.sampleKind} · 测量值 ${sample.measuredValue || '—'}${
      pendingFill ? ' · 发生程度待补，不参与处置建议' : ''
    }`,
  }
  saveRows('pest', [...rows, row])
}

/** 回执镜像到植保措施台账；同一 receiptId 只镜像一次。 */
function mirrorReceipt(receipt: TreatmentReceiptRecord, state: PestReviewState): void {
  const meta = MODULE_BY_KEY.get('treatment')
  if (!meta) return
  const rows = listRows('treatment')
  const registerNo = `PRV-${receipt.receiptId}`
  if (rows.some((row) => String(row['登记编号']) === registerNo)) {
    return
  }
  const row: EntryRow = {
    ...blankRow(nextRowId(rows), receipt.executed ? '已确认' : '待确认', !receipt.executed),
    ...Object.fromEntries(meta.fields.map((field) => [field, ''])),
    '药剂名称': receipt.pesticide,
    '施药用量': receipt.dosage,
    '施用日期': toDateText(receipt.appliedAt),
    '安全间隔': '',
    '登记编号': registerNo,
    '负责人': receipt.operator,
    '生效版本': state.gradingVersion,
    '备注说明': `发生记录 ${receipt.occurrenceId} · 依据意见 ${receipt.adviceId}（${receipt.adviceSeverity}建议）`,
  }
  saveRows('treatment', [...rows, row])
}

/** 回执办理确认后，同步台账状态并补记依据，保证线下台账也能追溯分级依据。 */
function syncMirroredReceipt(receipt: TreatmentReceiptRecord, basisSampleId: string, thresholdRule: string): void {
  const rows = listRows('treatment')
  const registerNo = `PRV-${receipt.receiptId}`
  const next = rows.map((row) => {
    if (String(row['登记编号']) !== registerNo) return row
    return {
      ...row,
      status: '已确认',
      pending: false,
      '备注说明': `${String(row['备注说明'] ?? '')} · 已办理确认，采用样本 ${basisSampleId}，分级依据：${thresholdRule}（${GRADING_RULE_VERSION}）`,
    }
  })
  saveRows('treatment', next)
}

/** 后续处置任务镜像到任务派发台账，重度建议到达后接手人可查。 */
function mirrorFollowUp(task: FollowUpTaskRecord): void {
  const meta = MODULE_BY_KEY.get('task_assign')
  if (!meta) return
  const rows = listRows('task_assign')
  const registerNo = `PRV-${task.taskId}`
  const base = {
    '任务内容': `发生记录 ${task.occurrenceId} 后续处置：${task.requiredActions.join('、')}`,
    '执行人员': task.owner,
    '截止日期': '',
    '完成状态': task.accepted ? '已接手' : '待接手',
    '登记编号': registerNo,
    '负责人': task.owner,
    '生效版本': GRADING_RULE_VERSION,
    '备注说明': `来源意见 ${task.sourceAdviceId}（${task.severity}）· 接手时间 ${task.acceptedAt ?? '—'}`,
  }
  const index = rows.findIndex((row) => String(row['登记编号']) === registerNo)
  if (index >= 0) {
    const next = [...rows]
    next[index] = { ...next[index], ...base }
    saveRows('task_assign', next)
    return
  }
  const row: EntryRow = {
    ...blankRow(nextRowId(rows), '已确认', false),
    ...Object.fromEntries(meta.fields.map((field) => [field, ''])),
    ...base,
  }
  saveRows('task_assign', [...rows, row])
}

/** 幂等提交样本（首测/复测/迟到复测/待补测量）。 */
export function submitPestSample(input: SampleSubmission): PestMutationResult {
  return withState((state) => {
    const result = review.submitSample(state, input)
    if (result.changed) {
      const latest = state.samples
        .filter((item) => item.occurrenceId === result.review.occurrenceId)
        .sort((a, b) => (a.arrivedAt < b.arrivedAt ? 1 : -1))[0]
      if (latest) mirrorSample(latest, state)
    }
    return result
  })
}

/** 幂等补记执行回执（线下已完成处置的手机补录）。 */
export function registerTreatmentReceipt(input: ReceiptSubmission): PestMutationResult {
  return withState((state) => {
    const result = review.registerReceipt(state, input)
    if (result.changed) {
      const receipt = state.receipts
        .filter((item) => item.occurrenceId === input.occurrenceId.trim())
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))[0]
      if (receipt) mirrorReceipt(receipt, state)
    }
    return result
  })
}

/** 植保办理确认：回执 → 复核意见 → 采用样本 → 分级依据全链路可查。 */
export function confirmTreatmentReceipt(receiptId: string) {
  return withState((state) => {
    const result = review.confirmReceipt(state, receiptId)
    if (result.ok && result.advice) {
      syncMirroredReceipt(
        result.receipt!,
        result.advice.basisSampleId,
        result.advice.thresholdRule,
      )
    }
    return result
  })
}

/** 为重度建议产生的后续任务指定接手人。 */
export function assignFollowUp(taskId: string, owner: string): PestMutationResult {
  return withState((state) => {
    const result = review.assignFollowUpOwner(state, taskId, owner)
    if (result.changed) {
      const task = state.followUps.find((item) => item.taskId === taskId)
      if (task) mirrorFollowUp(task)
    }
    return result
  })
}

export function listOccurrenceReviews(): OccurrenceReview[] {
  return review.listReviews(readReviewState())
}

export function getOccurrenceReview(occurrenceId: string): OccurrenceReview {
  return review.buildReview(readReviewState(), occurrenceId)
}

export function traceAdvice(adviceId: string) {
  return review.traceAdviceBasis(readReviewState(), adviceId)
}

export function listPendingFollowUps(): FollowUpTaskRecord[] {
  return readReviewState().followUps.filter((task) => !task.accepted)
}

export function resetPestReview(): OccurrenceReview[] {
  const state = resetReviewState()
  return review.listReviews(state)
}
