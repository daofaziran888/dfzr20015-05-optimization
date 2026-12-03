/**
 * 端到端口径测试：完整复刻业务叙述
 *
 * 在手机按中度稻飞虱建议提交一次已经实际完成的处置，回执尚未返回就补报同地块重度复测。
 * 重开办理核对：中度行动仍只登记一次，剩余处置有人接手，采用依据可查。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { IDBFactory } from 'fake-indexeddb'
import {
  assignFollowUp,
  confirmTreatmentReceipt,
  getOccurrenceReview,
  listOccurrenceReviews,
  registerTreatmentReceipt,
  resetPestReview,
  submitPestSample,
} from '@/api/pest-review-service'
import { listEntries } from '@/api/local-service'
import { resetRows } from '@/data/local-store'
import { queueOfflineCreate, performSync } from '@/services/sync-service'

const occurrenceId = 'OCC-RICE-PLANTHOPPER-01'
const scope = { crop: '水稻', plotId: 'A02', pestType: '稻飞虱', occurrenceId }

beforeEach(() => {
  localStorage.clear()
  globalThis.indexedDB = new IDBFactory()
  resetPestReview()
  resetRows('pest')
  resetRows('treatment')
  resetRows('task_assign')
})

describe('稻飞虱中度处置后迟到重度复测的完整办理链路', () => {
  it('中度行动只登记一次、剩余处置有人接手、依据全程可查', async () => {
    // 1. 首测：同地块稻飞虱中度，生成中度处置复核意见
    const first = submitPestSample({
      ...scope,
      severity: '中度',
      measuredValue: '百丛900头',
      sampleKind: '首测',
      sampledAt: '2026-08-01',
      inspector: '张三',
    })
    expect(first.changed).toBe(true)
    let review = getOccurrenceReview(occurrenceId)
    expect(review.advices).toHaveLength(1)
    expect(review.advices[0].severity).toBe('中度')
    expect(review.advices[0].recommendations).toContain('低毒化学药剂')

    // 2. 植保人员已按中度建议在线下完成第一次处置，手机补记执行回执
    const receipt = registerTreatmentReceipt({
      occurrenceId,
      receiptId: 'RCP-RICE-01',
      pesticide: '吡虫啉',
      dosage: '20克/亩',
      operator: '李四',
      note: '线下已完成第一次施药，补记回执',
    })
    expect(receipt.changed).toBe(true)

    // 3. 回执尚未返回（未办理确认）就补报同地块重度复测（迟到样本）
    const late = submitPestSample({
      ...scope,
      severity: '重度',
      measuredValue: '百丛1800头',
      sampleKind: '复测',
      sampledAt: '2026-08-04',
      inspector: '张三',
    })
    expect(late.changed).toBe(true)

    review = getOccurrenceReview(occurrenceId)
    // 4. 中度意见被替代、重度意见生效；中度回执仍在且只有一条
    expect(review.advices).toHaveLength(2)
    expect(review.advices[0].active).toBe(false)
    expect(review.advices[1].active).toBe(true)
    expect(review.advices[1].severity).toBe('重度')
    expect(review.advices[1].threat).toBe('紧急')
    expect(review.receipts).toHaveLength(1)
    expect(review.receipts[0].adviceSeverity).toBe('中度')

    // 5. 重度建议产生未完成的后续动作，先处于待接手
    expect(review.followUps).toHaveLength(1)
    expect(review.followUps[0].status).toBe('待接手')

    // 6. 重试提交同一份中度回执（网络重发）——仍只登记一次
    const retryReceipt = registerTreatmentReceipt({
      occurrenceId,
      receiptId: 'RCP-RICE-01',
      pesticide: '吡虫啉',
      dosage: '20克/亩',
      operator: '李四',
    })
    expect(retryReceipt.changed).toBe(false)
    expect(getOccurrenceReview(occurrenceId).receipts).toHaveLength(1)

    // 7. 重试提交同一份重度样本——不重复形成意见
    const retrySample = submitPestSample({
      ...scope,
      severity: '重度',
      measuredValue: '百丛1800头',
      sampleKind: '复测',
      sampledAt: '2026-08-04',
      inspector: '张三',
    })
    expect(retrySample.changed).toBe(false)
    review = getOccurrenceReview(occurrenceId)
    expect(review.samples).toHaveLength(2)
    expect(review.advices).toHaveLength(2)

    // 8. 为剩余处置指定具体接手人
    assignFollowUp(review.followUps[0].taskId, '王五')
    review = getOccurrenceReview(occurrenceId)
    expect(review.followUps[0].owner).toBe('王五')
    expect(review.followUps[0].accepted).toBe(true)

    // 9. 重开办理核对：办理确认时通过复核意见查到实际采用的样本和分级依据
    const confirmation = confirmTreatmentReceipt('RCP-RICE-01')
    expect(confirmation.ok).toBe(true)
    expect(confirmation.receipt?.receiptId).toBe('RCP-RICE-01')
    expect(confirmation.advice?.severity).toBe('中度')
    expect(confirmation.basisSample?.sampleId).toBe(confirmation.advice?.basisSampleId)
    expect(confirmation.basisSample?.plotId).toBe('A02')
    expect(confirmation.basisSample?.crop).toBe('水稻')
    expect(confirmation.advice?.thresholdRule).toContain('500头至1500头')
    expect(confirmation.advice?.gradingVersion).toContain('v2.0')

    // 10. 台账侧：病虫害/植保/任务派发镜像均可检索
    const pestRows = listEntries('pest').items.filter((r) => String(r['登记编号']).startsWith('PRV-SMP'))
    expect(pestRows).toHaveLength(2)
    const treatmentRow = listEntries('treatment').items.find((r) => r['登记编号'] === 'PRV-RCP-RICE-01')
    expect(treatmentRow?.status).toBe('已确认')
    expect(String(treatmentRow?.['备注说明'])).toContain('分级依据')
    const taskRow = listEntries('task_assign').items.find((r) => String(r['登记编号']).startsWith('PRV-TSK'))
    expect(taskRow?.['执行人员']).toBe('王五')

    // 11. 复核状态最终闭环
    expect(getOccurrenceReview(occurrenceId).reviewStatus).toBe('已闭环')
    expect(listOccurrenceReviews()).toHaveLength(1)
  })

  it('离线队列重试同一重度样本，同步落地仍只形成一份意见', async () => {
    const payload = {
      '种植作物': scope.crop,
      '地块编号': scope.plotId,
      '病虫种类': scope.pestType,
      '发生记录': occurrenceId,
      '发生程度': '重度',
      '测量值': '百丛1800头',
      '样本类型': '复测',
      '发现日期': '2026-08-04',
      '负责人': '张三',
    }
    await queueOfflineCreate('pest_sample', payload, 'e2e-token-heavy')
    await performSync()
    // 网络抖动导致重复入队同一令牌
    const duplicate = await queueOfflineCreate('pest_sample', payload, 'e2e-token-heavy')
    expect(duplicate.message).toContain('重试未重复提交')
    await performSync()

    const review = getOccurrenceReview(occurrenceId)
    expect(review.samples).toHaveLength(1)
    expect(review.advices).toHaveLength(1)
    expect(review.advices[0].severity).toBe('重度')
  })

  it('待补的复测先显示待补、不参与建议，补录后再升级', () => {
    submitPestSample({ ...scope, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01' })
    const pending = submitPestSample({ ...scope, severity: '', sampleKind: '复测', sampledAt: '2026-08-03' })
    expect(pending.changed).toBe(true)

    let review = getOccurrenceReview(occurrenceId)
    expect(review.samples.some((s) => s.severity === '待补')).toBe(true)
    // 待补复测不抬高也不改变当前依据，仍只有中度意见
    expect(review.currentSeverity).toBe('中度')
    expect(review.advices).toHaveLength(1)

    // 工作台台账里待补行明确标识
    const pendingRow = listEntries('pest').items.find((r) => r['发生程度'] === '待补')
    expect(pendingRow).toBeTruthy()
    expect(pendingRow?.status).toBe('待确认')

    // 补录为重度后才生成新意见
    submitPestSample({ ...scope, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-05', measuredValue: '百丛2000头' })
    review = getOccurrenceReview(occurrenceId)
    expect(review.currentSeverity).toBe('重度')
    expect(review.advices).toHaveLength(2)
  })
})
