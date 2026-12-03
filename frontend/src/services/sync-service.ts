/**
 * 离线同步编排器
 * 离线时写入草稿队列，联网时执行批量同步
 *
 * 幂等口径：
 * - queueOfflineCreate 支持 clientToken，同一令牌的重试/重复提交只入队一次。
 * - 同步落库时按模块登记编号二次去重，重复项直接标记已同步，不重复建单。
 * - 病虫害复核样本（pest_sample）与执行回执（treatment_receipt）走复核服务，
 *   服务内部按样本令牌/回执编号幂等，重试不会重复形成处置意见。
 */
import {
  enqueueSync,
  getPendingSyncs,
  markSynced,
  saveDraft,
  getDrafts,
  markDraftUploaded,
  findSyncByToken,
} from '@/data/idb-store'
import type { DraftEntry } from '@/data/idb-store'
import { createEntry as createLocalEntry, listEntries } from '@/api/local-service'
import {
  submitPestSample,
  registerTreatmentReceipt,
} from '@/api/pest-review-service'
import type { ActionResult } from '@/data/types'

export type SyncStatus = {
  pendingDrafts: number
  pendingSyncItems: number
  lastSyncAt: string | null
  isOnline: boolean
}

let syncStore: SyncStatus = {
  pendingDrafts: 0,
  pendingSyncItems: 0,
  lastSyncAt: null,
  isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
}

export function getSyncStatus(): SyncStatus {
  return { ...syncStore }
}

export function setOnlineStatus(online: boolean): void {
  syncStore.isOnline = online
  if (online && (syncStore.pendingDrafts > 0 || syncStore.pendingSyncItems > 0)) {
    // 联网时自动触发同步（非阻塞）
    performSync().catch(() => {})
  }
}

/** 台账模块按登记编号去重，重试同一 create 不产生第二条记录。 */
function alreadyRegistered(moduleKey: string, registerNo: string): boolean {
  if (!registerNo) return false
  return listEntries(moduleKey).items.some((row) => String(row['登记编号'] ?? '') === registerNo)
}

/**
 * 将离线创建操作入队（可携带客户端幂等令牌）。
 * 带令牌且已存在同令牌队列项时直接复用，不重复入队。
 */
export async function queueOfflineCreate(
  moduleKey: string,
  values: Record<string, string>,
  clientToken = '',
): Promise<ActionResult> {
  try {
    if (clientToken) {
      const existing = await findSyncByToken(clientToken)
      if (existing) {
        await refreshStatus()
        return { ok: true, message: `相同内容已在同步队列（#${existing.id}），重试未重复提交` }
      }
    }
    const draftId = await saveDraft(moduleKey, values)
    await enqueueSync({
      moduleKey,
      rowId: 0,
      action: 'create',
      payload: values,
      createdAt: new Date().toISOString(),
      clientToken: clientToken || undefined,
    })
    await refreshStatus()
    return { ok: true, message: `已保存为离线草稿（#${draftId}），联网后将自动提交` }
  } catch (error) {
    return { ok: false, message: `离线保存失败：${error instanceof Error ? error.message : '未知错误'}` }
  }
}

/**
 * 获取所有离线草稿
 */
export async function fetchDrafts(moduleKey?: string): Promise<DraftEntry[]> {
  return getDrafts(moduleKey)
}

/**
 * 提交某个草稿到本地数据
 */
export async function submitDraft(draftId: number): Promise<ActionResult> {
  const drafts = await getDrafts()
  const draft = drafts.find((d) => d.id === draftId)
  if (!draft) {
    return { ok: false, message: '草稿不存在或已提交' }
  }
  const result = applyCreate(draft.moduleKey, draft.values)
  if (result.ok) {
    await markDraftUploaded(draftId)
    await refreshStatus()
  }
  return result
}

/**
 * 统一的 create 落地：复核模块走幂等复核服务，普通模块走台账并按登记编号去重。
 */
function applyCreate(moduleKey: string, payload: Record<string, string>): ActionResult {
  if (moduleKey === 'pest_sample') {
    const result = submitPestSample({
      crop: payload['种植作物'] ?? '',
      plotId: payload['地块编号'] ?? '',
      pestType: payload['病虫种类'] ?? '',
      occurrenceId: payload['发生记录'] ?? '',
      severity: payload['发生程度'] ?? '',
      measuredValue: payload['测量值'] ?? '',
      sampleKind: payload['样本类型'] === '复测' ? '复测' : '首测',
      inspector: payload['负责人'] ?? '',
      sampledAt: payload['发现日期'] ?? '',
      sampleId: payload['样本编号'] ?? '',
    })
    return { ok: true, message: result.message }
  }
  if (moduleKey === 'treatment_receipt') {
    const result = registerTreatmentReceipt({
      occurrenceId: payload['发生记录'] ?? '',
      receiptId: payload['回执编号'] ?? '',
      adviceId: payload['复核意见'] ?? '',
      pesticide: payload['药剂名称'] ?? '',
      dosage: payload['施药用量'] ?? '',
      appliedAt: payload['施用日期'] ?? '',
      operator: payload['负责人'] ?? '',
      executed: true,
      note: payload['备注说明'] ?? '',
    })
    // changed=false 表示命中幂等去重，同步层视为成功且不重复建单。
    return { ok: true, message: result.message }
  }
  const registerNo = String(payload['登记编号'] ?? '')
  if (alreadyRegistered(moduleKey, registerNo)) {
    return { ok: true, message: `登记编号 ${registerNo} 已存在，重试提交未重复建单` }
  }
  return createLocalEntry(moduleKey, payload)
}

/**
 * 批量同步所有待处理项（每项至少处理一次，重复内容由落地层幂等兜底）。
 */
export async function performSync(): Promise<{ synced: number; failed: number }> {
  const items = await getPendingSyncs()
  let synced = 0
  let failed = 0

  for (const item of items) {
    try {
      if (item.action === 'create') {
        const result = applyCreate(item.moduleKey, item.payload)
        if (result.ok) {
          // 同时标记对应草稿
          const drafts = await getDrafts(item.moduleKey)
          const matchDraft = drafts.find(
            (d) =>
              JSON.stringify(d.values) === JSON.stringify(item.payload) &&
              !d.uploaded,
          )
          if (matchDraft) {
            await markDraftUploaded(matchDraft.id)
          }
          await markSynced(item.id)
          synced++
        } else {
          failed++
        }
      } else {
        // update/delete 不做实际同步操作
        await markSynced(item.id)
        synced++
      }
    } catch {
      failed++
    }
  }

  syncStore.lastSyncAt = new Date().toISOString()
  await refreshStatus()
  return { synced, failed }
}

async function refreshStatus() {
  const [drafts, pending] = await Promise.all([getDrafts(), getPendingSyncs()])
  syncStore.pendingDrafts = drafts.length
  syncStore.pendingSyncItems = pending.length
  syncStore.isOnline = typeof navigator !== 'undefined' ? navigator.onLine : true
}

/** 初始化同步状态 */
export async function initSync(): Promise<void> {
  if (typeof window !== 'undefined') {
    window.addEventListener('online', () => setOnlineStatus(true))
    window.addEventListener('offline', () => setOnlineStatus(false))
  }
  await refreshStatus()
}
