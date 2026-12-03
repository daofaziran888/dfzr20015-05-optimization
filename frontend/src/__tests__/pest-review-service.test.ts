/**
 * 复核应用服务与同步幂等测试
 * 验证 localStorage 持久化、台账镜像、同步队列重试不重复建单/不重复形成意见。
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
import {
  getPendingSyncs,
  incrementRetry,
} from '@/data/idb-store'
import { performSync, queueOfflineCreate } from '@/services/sync-service'
import { PENDING_SEVERITY } from '@/services/pest-review'

const occurrence = {
  crop: '水稻',
  plotId: 'A02',
  pestType: '稻飞虱',
  occurrenceId: 'OCC-SVC-01',
}

beforeEach(() => {
  localStorage.clear()
  globalThis.indexedDB = new IDBFactory()
  resetPestReview()
  resetRows('pest')
  resetRows('treatment')
  resetRows('task_assign')
})

describe('复核服务持久化与台账镜像', () => {
  it('提交样本后可跨读取周期取回，且镜像到病虫害台账', () => {
    const result = submitPestSample({
      ...occurrence,
      severity: '中度',
      sampleKind: '首测',
      sampledAt: '2026-08-01',
      measuredValue: '百丛900头',
      inspector: '张三',
    })
    expect(result.changed).toBe(true)

    const reviews = listOccurrenceReviews()
    expect(reviews).toHaveLength(1)
    expect(reviews[0].currentSeverity).toBe('中度')

    const pestRows = listEntries('pest').items
    const mirrored = pestRows.find((row) => String(row['登记编号']).startsWith('PRV-SMP'))
    expect(mirrored).toBeTruthy()
    expect(mirrored!['地块编号']).toBe('A02')
    expect(mirrored!['种植作物']).toBe('水稻')
  })

  it('待补样本镜像到台账时发生程度显示待补且状态为待确认', () => {
    submitPestSample({ ...occurrence, severity: '', sampleKind: '首测', sampledAt: '2026-08-01' })
    const row = listEntries('pest').items.find((r) => String(r['登记编号']).startsWith('PRV-SMP'))
    expect(row!['发生程度']).toBe(PENDING_SEVERITY)
    expect(row!.status).toBe('待确认')
  })

  it('回执镜像到植保措施，办理确认后台账备注可回溯分级依据', () => {
    submitPestSample({ ...occurrence, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01' })
    const receipt = registerTreatmentReceipt({
      occurrenceId: occurrence.occurrenceId,
      receiptId: 'RCP-SVC-1',
      pesticide: '吡虫啉',
      dosage: '20克/亩',
      operator: '李四',
    })
    expect(receipt.changed).toBe(true)

    const treatmentRows = listEntries('treatment').items
    expect(treatmentRows.some((r) => r['登记编号'] === 'PRV-RCP-SVC-1')).toBe(true)

    const confirmed = confirmTreatmentReceipt('RCP-SVC-1')
    expect(confirmed.ok).toBe(true)
    expect(confirmed.advice?.thresholdRule).toContain('500')
    const updated = listEntries('treatment').items.find((r) => r['登记编号'] === 'PRV-RCP-SVC-1')
    expect(updated!.status).toBe('已确认')
    expect(String(updated!['备注说明'])).toContain('分级依据')
  })

  it('重度复测后指派接手人，任务派发台账可见具体接手人', () => {
    submitPestSample({ ...occurrence, severity: '中度', sampleKind: '首测', sampledAt: '2026-08-01' })
    registerTreatmentReceipt({ occurrenceId: occurrence.occurrenceId, receiptId: 'RCP-SVC-1', pesticide: '吡虫啉' })
    submitPestSample({ ...occurrence, severity: '重度', sampleKind: '复测', sampledAt: '2026-08-04' })

    const review = getOccurrenceReview(occurrence.occurrenceId)
    expect(review.followUps).toHaveLength(1)
    assignFollowUp(review.followUps[0].taskId, '王五')

    const taskRow = listEntries('task_assign').items.find((r) => String(r['登记编号']).startsWith('PRV-TSK'))
    expect(taskRow!['执行人员']).toBe('王五')
    expect(taskRow!['完成状态']).toBe('已接手')
  })

  it('服务层重试提交同一样本与回执均不重复', () => {
    const input = { ...occurrence, severity: '中度', sampleKind: '首测' as const, sampledAt: '2026-08-01', measuredValue: '百丛900头' }
    submitPestSample(input)
    const retry = submitPestSample(input)
    expect(retry.changed).toBe(false)
    expect(listEntries('pest').items.filter((r) => String(r['登记编号']).startsWith('PRV-SMP'))).toHaveLength(1)

    const receiptInput = { occurrenceId: occurrence.occurrenceId, receiptId: 'RCP-DUP', pesticide: '吡虫啉' }
    registerTreatmentReceipt(receiptInput)
    const retryReceipt = registerTreatmentReceipt(receiptInput)
    expect(retryReceipt.changed).toBe(false)
    expect(listEntries('treatment').items.filter((r) => r['登记编号'] === 'PRV-RCP-DUP')).toHaveLength(1)
  })
})

describe('同步队列幂等', () => {
  it('同一 clientToken 的离线入队只保留一条队列项', async () => {
    const payload = {
      '种植作物': '水稻',
      '地块编号': 'A02',
      '病虫种类': '稻飞虱',
      '发生记录': 'OCC-SYNC-1',
      '发生程度': '中度',
      '测量值': '百丛900头',
      '样本类型': '首测',
      '发现日期': '2026-08-01',
    }
    const r1 = await queueOfflineCreate('pest_sample', payload, 'token-sample-1')
    const r2 = await queueOfflineCreate('pest_sample', payload, 'token-sample-1')
    expect(r1.ok).toBe(true)
    expect(r2.message).toContain('重试未重复提交')
    const pending = await getPendingSyncs()
    expect(pending.filter((i) => i.clientToken === 'token-sample-1')).toHaveLength(1)
  })

  it('同步重试同一份样本只落地一次，只形成一份处置意见', async () => {
    const payload = {
      '种植作物': '水稻',
      '地块编号': 'A02',
      '病虫种类': '稻飞虱',
      '发生记录': 'OCC-SYNC-2',
      '发生程度': '中度',
      '测量值': '百丛900头',
      '样本类型': '首测',
      '发现日期': '2026-08-01',
    }
    await queueOfflineCreate('pest_sample', payload, 'token-sample-2')
    const first = await performSync()
    expect(first.synced).toBe(1)

    // 模拟失败重试：重新入队同一 token 被拦截；即便再次同步也不会重复
    const requeue = await queueOfflineCreate('pest_sample', payload, 'token-sample-2')
    expect(requeue.message).toContain('重试未重复提交')
    const pending = await getPendingSyncs()
    const item = pending.find((i) => i.clientToken === 'token-sample-2')
    if (item) await incrementRetry(item.id)

    const review = getOccurrenceReview('OCC-SYNC-2')
    expect(review.samples).toHaveLength(1)
    expect(review.advices).toHaveLength(1)
  })

  it('普通台账模块按登记编号去重，重试 create 不产生第二条', async () => {
    const payload = {
      '药剂名称': '阿维菌素',
      '施药用量': '30毫升/亩',
      '施用日期': '2026-08-01',
      '登记编号': 'TREA-IDEMPOTENT-1',
      '负责人': '张三',
    }
    await queueOfflineCreate('treatment', payload, 'token-treatment-1')
    await performSync()
    await queueOfflineCreate('treatment', payload, 'token-treatment-1')
    await performSync()
    const rows = listEntries('treatment').items.filter((r) => r['登记编号'] === 'TREA-IDEMPOTENT-1')
    expect(rows).toHaveLength(1)
  })
})
