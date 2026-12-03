/**
 * 病虫害复核状态持久化
 * 与业务台账（field-patrol:entries）分开存放，避免污染既有模块数据。
 */
import { createEmptyReviewState } from '@/services/pest-review'
import type { PestReviewState } from '@/services/pest-review'

const STORAGE_KEY = 'field-patrol:pest-review'

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

export function readReviewState(): PestReviewState {
  const fallback = createEmptyReviewState()
  if (typeof window === 'undefined' || !window.localStorage) {
    return fallback
  }
  const raw = window.localStorage.getItem(STORAGE_KEY)
  if (!raw) {
    return fallback
  }
  try {
    const parsed = JSON.parse(raw) as Partial<PestReviewState>
    const state = createEmptyReviewState()
    return {
      gradingVersion: parsed.gradingVersion ?? state.gradingVersion,
      samples: Array.isArray(parsed.samples) ? parsed.samples : [],
      advices: Array.isArray(parsed.advices) ? parsed.advices : [],
      receipts: Array.isArray(parsed.receipts) ? parsed.receipts : [],
      followUps: Array.isArray(parsed.followUps) ? parsed.followUps : [],
    }
  } catch {
    return fallback
  }
}

export function writeReviewState(state: PestReviewState): void {
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(clone(state)))
  }
}

export function resetReviewState(): PestReviewState {
  const state = createEmptyReviewState()
  writeReviewState(state)
  return state
}

export function reviewStorageKey(): string {
  return STORAGE_KEY
}
