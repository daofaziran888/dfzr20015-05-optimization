/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE?: string
  readonly VITE_APP_NAME?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

/** 手机端 PWA 的无框架 ES module，由同名 TS 领域服务保持规则一致。 */
declare module '*.js' {
  export const GRADING_VERSION: string
  export const PENDING_SEVERITY: string
  export const SEVERITY_THRESHOLDS: Record<
    string,
    { gradingRule: string; disposition: string; responseLimit: string }
  >
  export function createEmptyState(): Record<string, unknown>
  export function normalizeSeverity(value: unknown): string
  export function submitSample(state: Record<string, unknown>, input: Record<string, unknown>): { changed: boolean; message: string }
  export function registerReceipt(state: Record<string, unknown>, input: Record<string, unknown>): { changed: boolean; message: string }
  export function confirmReceipt(
    state: Record<string, unknown>,
    receiptId: string,
  ): { ok: boolean; message: string; basisSample?: { severity: string }; advice?: { severity: string; thresholdRule: string } }
  export function assignFollowUpOwner(state: Record<string, unknown>, taskId: string, owner: string): { changed: boolean; message: string }
  export function buildReview(state: Record<string, unknown>, occurrenceId: string): {
    occurrenceId: string
    currentSeverity: string
    advices: Array<{ severity: string; active: boolean }>
    samples: unknown[]
    receipts: unknown[]
    followUps: Array<{ taskId: string; owner: string }>
  }
  export function listReviews(state: Record<string, unknown>): Array<{ occurrenceId: string }>
}

