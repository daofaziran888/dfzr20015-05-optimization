<template>
  <section class="trace-panel" data-testid="treatment-trace-panel">
    <header class="trace-head">
      <h3>处置复核追溯</h3>
      <p class="trace-sub">办理确认时按「回执 → 复核意见 → 采用样本 → 分级依据」全链路核对，处置口径与分级规则前后一致。</p>
    </header>

    <p v-if="!rows.length" class="trace-empty">暂无复核回执；可在「病虫害记录」页补记执行回执。</p>

    <article v-for="row in rows" :key="row.receipt.receiptId" class="trace-card" :data-testid="`trace-${row.receipt.receiptId}`">
      <div class="trace-title">
        <strong>{{ row.receipt.receiptId }} · {{ row.receipt.pesticide }}（{{ row.receipt.adviceSeverity }}建议）</strong>
        <span :class="row.receipt.confirmedAt ? 'ok-tag' : 'wait-tag'">
          {{ row.receipt.confirmedAt ? '已办理确认' : '待办理确认' }}
        </span>
      </div>
      <dl class="trace-grid">
        <div><dt>发生记录</dt><dd>{{ row.receipt.occurrenceId }}</dd></div>
        <div><dt>复核意见</dt><dd>{{ row.advice?.adviceId ?? '—' }}（{{ row.advice?.severity ?? '—' }}，{{ row.advice?.active ? '生效中' : '已替代' }}）</dd></div>
        <div><dt>实际采用样本</dt><dd>{{ row.basisSample ? `${row.basisSample.sampleId} · ${row.basisSample.sampleKind} · ${row.basisSample.severity} · ${row.basisSample.plotId} / ${row.basisSample.crop} / ${row.basisSample.pestType}` : '—' }}</dd></div>
        <div><dt>分级依据</dt><dd>{{ row.advice?.thresholdRule ?? '—' }}</dd></div>
        <div><dt>处置口径</dt><dd>{{ row.advice?.disposition ?? '—' }}</dd></div>
        <div><dt>规则版本</dt><dd>{{ row.advice?.gradingVersion ?? '—' }}</dd></div>
        <div><dt>施药信息</dt><dd>{{ row.receipt.dosage || '—' }} · {{ toDate(row.receipt.appliedAt) }} · {{ row.receipt.operator || '未署名' }}</dd></div>
      </dl>
      <button
        v-if="!row.receipt.confirmedAt"
        class="btn primary small"
        type="button"
        :data-testid="`trace-confirm-${row.receipt.receiptId}`"
        @click="confirm(row.receipt.receiptId)"
      >
        植保办理确认
      </button>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import {
  confirmTreatmentReceipt,
  listOccurrenceReviews,
} from '@/api/pest-review-service'
import type {
  PestAdviceRecord,
  PestSampleRecord,
  TreatmentReceiptRecord,
} from '@/services/pest-review'

const emit = defineEmits<{ (event: 'notice', message: string, error?: boolean): void }>()
const tick = ref(0)

type TraceRow = {
  receipt: TreatmentReceiptRecord
  advice: PestAdviceRecord | null
  basisSample: PestSampleRecord | null
}

const rows = computed<TraceRow[]>(() => {
  void tick.value
  const result: TraceRow[] = []
  for (const review of listOccurrenceReviews()) {
    for (const receipt of review.receipts) {
      const advice = review.advices.find((item) => item.adviceId === receipt.adviceId) ?? null
      const basisSample = advice
        ? review.samples.find((sample) => sample.sampleId === advice.basisSampleId) ?? null
        : null
      result.push({ receipt, advice, basisSample })
    }
  }
  return result.sort((a, b) => (a.receipt.createdAt < b.receipt.createdAt ? 1 : -1))
})

function confirm(receiptId: string) {
  const result = confirmTreatmentReceipt(receiptId)
  emit('notice', result.message, !result.ok)
  tick.value += 1
}

function toDate(value: string): string {
  return value ? value.slice(0, 10) : '—'
}
</script>

<style scoped>
.trace-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: clamp(12px, 3vw, 22px);
  margin: 18px 0;
}
.trace-sub {
  color: var(--muted);
  font-size: 12px;
  margin: 4px 0 0;
}
.trace-empty {
  color: var(--muted);
  padding: 16px 0;
}
.trace-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 12px 14px;
  margin-top: 12px;
}
.trace-title {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  align-items: center;
}
.trace-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 8px 18px;
  margin: 10px 0;
}
.trace-grid dt {
  font-size: 12px;
  color: var(--muted);
}
.trace-grid dd {
  margin: 2px 0 0;
  font-size: 13px;
  overflow-wrap: anywhere;
}
.ok-tag,
.wait-tag {
  border-radius: 6px;
  padding: 2px 10px;
  font-size: 12px;
}
.ok-tag {
  background: #dcfce7;
  color: #166534;
}
.wait-tag {
  background: #f1f5f9;
  color: #475569;
}
.btn.small {
  min-height: 36px;
  padding: 4px 12px;
  font-size: 13px;
}
</style>
