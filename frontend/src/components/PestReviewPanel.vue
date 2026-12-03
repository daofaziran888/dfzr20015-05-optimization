<template>
  <section class="review-panel" data-testid="pest-review-panel">
    <header class="review-head">
      <div>
        <h3>发生记录复核</h3>
        <p class="review-sub">复测只与同一作物、地块和本次发生记录比较 · 分级口径：{{ gradingVersion }}</p>
      </div>
      <button class="btn secondary" type="button" data-testid="open-sample-form" @click="showSampleForm = !showSampleForm">
        {{ showSampleForm ? '收起' : '补录测量/复测' }}
      </button>
    </header>

    <form v-if="showSampleForm" class="review-form" @submit.prevent="submitSampleForm">
      <label>发生记录编号
        <input v-model="sampleForm.occurrenceId" data-testid="sample-occurrence" placeholder="留空则按地块+病虫+作物自动归并" />
      </label>
      <label>地块编号<input v-model="sampleForm.plotId" data-testid="sample-plot" required placeholder="例如 A02" /></label>
      <label>种植作物<input v-model="sampleForm.crop" data-testid="sample-crop" required placeholder="例如 水稻" /></label>
      <label>病虫种类<input v-model="sampleForm.pestType" data-testid="sample-pest" required placeholder="例如 稻飞虱" /></label>
      <label>样本类型
        <select v-model="sampleForm.sampleKind" data-testid="sample-kind">
          <option value="首测">首测</option>
          <option value="复测">复测</option>
        </select>
      </label>
      <label>测量值<input v-model="sampleForm.measuredValue" data-testid="sample-value" placeholder="例如 百丛1800头" /></label>
      <label>发生程度（未测量请留空，按「待补」处理）
        <select v-model="sampleForm.severity" data-testid="sample-severity">
          <option value="">待补（暂不参与建议）</option>
          <option value="轻度">轻度</option>
          <option value="中度">中度</option>
          <option value="重度">重度</option>
        </select>
      </label>
      <label>测量时间<input v-model="sampleForm.sampledAt" data-testid="sample-at" type="date" /></label>
      <label>农技员<input v-model="sampleForm.inspector" data-testid="sample-inspector" /></label>
      <button class="btn primary" type="submit" data-testid="submit-sample">提交样本（重试不重复）</button>
    </form>

    <p v-if="!reviews.length" class="review-empty">暂无发生记录，先补录一次首测或复测。</p>

    <article v-for="review in reviews" :key="review.occurrenceId" class="review-card" :data-testid="`review-${review.occurrenceId}`">
      <div class="review-card-head">
        <div>
          <strong>{{ review.occurrenceId }}</strong>
          <p class="review-sub">{{ review.crop }} · {{ review.plotId }} · {{ review.pestType }}</p>
        </div>
        <span class="sev-badge" :class="sevClass(review.currentSeverity)">{{ review.currentSeverity }}</span>
      </div>
      <p class="review-status">复核状态：{{ review.reviewStatus }}</p>

      <div class="review-block">
        <h4>样本链（首测/复测/待补）</h4>
        <ul class="review-list">
          <li v-for="sample in review.samples" :key="sample.sampleId" :data-testid="`sample-row-${sample.sampleId}`">
            <span class="sev-tag" :class="sevClass(sample.severity)">{{ sample.severity }}</span>
            {{ sample.sampleKind }} · {{ sample.sampleId }}
            <small>测量 {{ sample.sampledAt }} · {{ sample.measuredValue || '无测量值' }} · 到达 {{ formatTime(sample.arrivedAt) }} · {{ sample.inspector || '未署名' }}</small>
          </li>
        </ul>
      </div>

      <div class="review-block">
        <h4>处置复核意见</h4>
        <ul class="review-list">
          <li v-for="advice in review.advices" :key="advice.adviceId" :class="{ inactive: !advice.active }" :data-testid="`advice-row-${advice.adviceId}`">
            <div>
              <strong>{{ advice.adviceId }} · {{ advice.severity }} · 威胁{{ advice.threat }}</strong>
              <span v-if="!advice.active" class="replaced-tag">已替代{{ advice.replacedBy ? ` → ${advice.replacedBy}` : '' }}</span>
            </div>
            <small>采用样本 {{ advice.basisSampleId }} · 分级依据：{{ advice.thresholdRule }} · {{ advice.gradingVersion }}</small>
            <small>处置口径：{{ advice.disposition }}</small>
            <small>建议：{{ advice.recommendations.join('、') }}</small>
          </li>
        </ul>
      </div>

      <div class="review-block">
        <h4>执行回执（已执行的中度处置仍可查，只登记一次）</h4>
        <ul class="review-list">
          <li v-for="receipt in review.receipts" :key="receipt.receiptId" :data-testid="`receipt-row-${receipt.receiptId}`">
            <div>
              <strong>{{ receipt.receiptId }} · {{ receipt.pesticide }}（{{ receipt.adviceSeverity }}建议）</strong>
              <span :class="receipt.confirmedAt ? 'confirmed-tag' : 'unconfirmed-tag'">
                {{ receipt.confirmedAt ? '已办理确认' : '待办理确认' }}
              </span>
            </div>
            <small>用量 {{ receipt.dosage || '—' }} · 施药 {{ toDate(receipt.appliedAt) }} · 操作人 {{ receipt.operator || '—' }} · 依据意见 {{ receipt.adviceId }}</small>
            <button
              v-if="!receipt.confirmedAt"
              class="btn small"
              type="button"
              :data-testid="`confirm-receipt-${receipt.receiptId}`"
              @click="confirmReceipt(receipt.receiptId)"
            >
              植保办理确认（核对依据）
            </button>
          </li>
        </ul>
        <form class="inline-form" @submit.prevent="submitReceipt(review.occurrenceId)">
          <input v-model="receiptDraft(review.occurrenceId).pesticide" :data-testid="`receipt-pesticide-${review.occurrenceId}`" placeholder="药剂名称，如 吡虫啉" required />
          <input v-model="receiptDraft(review.occurrenceId).dosage" :data-testid="`receipt-dosage-${review.occurrenceId}`" placeholder="施药用量，如 20克/亩" />
          <input v-model="receiptDraft(review.occurrenceId).operator" :data-testid="`receipt-operator-${review.occurrenceId}`" placeholder="操作人" />
          <input v-model="receiptDraft(review.occurrenceId).receiptId" :data-testid="`receipt-id-${review.occurrenceId}`" placeholder="回执编号（重试同号不重复）" />
          <button class="btn secondary small" type="submit" :data-testid="`submit-receipt-${review.occurrenceId}`">补记执行回执</button>
        </form>
      </div>

      <div class="review-block">
        <h4>后续处置接手（重度建议到达后的未完成动作）</h4>
        <ul class="review-list">
          <li v-for="task in review.followUps" :key="task.taskId" :data-testid="`followup-row-${task.taskId}`">
            <div>
              <strong>{{ task.taskId }} · {{ task.severity }}</strong>
              <span :class="task.accepted ? 'confirmed-tag' : 'unconfirmed-tag'">{{ task.accepted ? `已由 ${task.owner} 接手` : '待接手' }}</span>
            </div>
            <small>动作：{{ task.requiredActions.join('、') }} · 来源意见 {{ task.sourceAdviceId }}</small>
            <form v-if="!task.accepted" class="inline-form" @submit.prevent="submitOwner(task.taskId)">
              <input :value="ownerDraft(task.taskId)" @input="ownerDrafts[task.taskId] = ($event.target as HTMLInputElement).value" :data-testid="`owner-${task.taskId}`" placeholder="指定具体接手人" required />
              <button class="btn primary small" type="submit" :data-testid="`assign-owner-${task.taskId}`">安排接手</button>
            </form>
          </li>
        </ul>
      </div>
    </article>
  </section>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import {
  submitPestSample,
  registerTreatmentReceipt,
  confirmTreatmentReceipt,
  assignFollowUp,
  listOccurrenceReviews,
} from '@/api/pest-review-service'
import type { OccurrenceReview, SeverityOrPending } from '@/services/pest-review'
import { PENDING_SEVERITY } from '@/services/pest-review'
import { GRADING_RULE_VERSION } from '@/services/business-rules'

const emit = defineEmits<{ (event: 'notice', message: string, error?: boolean): void }>()

const gradingVersion = GRADING_RULE_VERSION
const showSampleForm = ref(false)
const tick = ref(0)
const reviews = computed<OccurrenceReview[]>(() => {
  void tick.value
  return listOccurrenceReviews()
})

const emptySampleForm = () => ({
  occurrenceId: '',
  plotId: '',
  crop: '',
  pestType: '',
  sampleKind: '首测' as '首测' | '复测',
  measuredValue: '',
  severity: '',
  sampledAt: '',
  inspector: '',
})
const sampleForm = ref(emptySampleForm())

const receiptDrafts = reactive<Record<string, { pesticide: string; dosage: string; operator: string; receiptId: string }>>({})
const ownerDrafts = reactive<Record<string, string>>({})

function receiptDraft(occurrenceId: string) {
  if (!receiptDrafts[occurrenceId]) {
    receiptDrafts[occurrenceId] = { pesticide: '', dosage: '', operator: '', receiptId: '' }
  }
  return receiptDrafts[occurrenceId]
}

function ownerDraft(taskId: string): string {
  return ownerDrafts[taskId] ?? ''
}

function refresh() {
  tick.value += 1
}

function submitSampleForm() {
  const form = sampleForm.value
  const result = submitPestSample({
    crop: form.crop,
    plotId: form.plotId,
    pestType: form.pestType,
    occurrenceId: form.occurrenceId,
    severity: form.severity,
    measuredValue: form.measuredValue,
    sampleKind: form.sampleKind,
    sampledAt: form.sampledAt,
    inspector: form.inspector,
  })
  emit('notice', result.message, false)
  refresh()
  if (result.changed) {
    sampleForm.value = emptySampleForm()
  }
}

function submitReceipt(occurrenceId: string) {
  const draft = receiptDraft(occurrenceId)
  if (!draft.pesticide.trim()) {
    emit('notice', '请填写药剂名称后再补记回执', true)
    return
  }
  const result = registerTreatmentReceipt({
    occurrenceId,
    receiptId: draft.receiptId,
    pesticide: draft.pesticide,
    dosage: draft.dosage,
    operator: draft.operator,
    executed: true,
  })
  emit('notice', result.message, false)
  refresh()
  if (result.changed) {
    receiptDrafts[occurrenceId] = { pesticide: '', dosage: '', operator: '', receiptId: '' }
  }
}

function confirmReceipt(receiptId: string) {
  const result = confirmTreatmentReceipt(receiptId)
  emit('notice', result.message, !result.ok)
  refresh()
}

function submitOwner(taskId: string) {
  const owner = ownerDrafts[taskId] ?? ''
  if (!owner.trim()) {
    emit('notice', '请填写具体接手人', true)
    return
  }
  const result = assignFollowUp(taskId, owner)
  emit('notice', result.message, false)
  refresh()
  if (result.changed) {
    ownerDrafts[taskId] = ''
  }
}

function sevClass(severity: SeverityOrPending): string {
  if (severity === PENDING_SEVERITY) return 'sev-pending'
  if (severity === '重度') return 'sev-heavy'
  if (severity === '中度') return 'sev-mid'
  return 'sev-light'
}

function formatTime(value: string): string {
  if (!value) return '—'
  return new Date(value).toLocaleString()
}

function toDate(value: string): string {
  return value ? value.slice(0, 10) : '—'
}
</script>

<style scoped>
.review-panel {
  background: #fff;
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: clamp(12px, 3vw, 22px);
  margin: 18px 0;
}
.review-head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 12px;
  flex-wrap: wrap;
}
.review-sub {
  color: var(--muted);
  font-size: 12px;
  margin: 4px 0 0;
}
.review-form {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
  margin: 14px 0;
  padding: 14px;
  background: #f4f8f4;
  border-radius: 10px;
}
.review-form label {
  display: grid;
  gap: 4px;
  font-size: 12px;
  color: var(--muted);
}
.review-form input,
.review-form select,
.inline-form input {
  width: 100%;
  border: 1px solid #9eafa4;
  border-radius: 6px;
  padding: 8px 10px;
  font: inherit;
}
.review-empty {
  color: var(--muted);
  padding: 18px 0;
}
.review-card {
  border: 1px solid var(--border);
  border-radius: 10px;
  padding: 14px;
  margin-top: 14px;
}
.review-card-head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: flex-start;
}
.review-status {
  font-size: 13px;
  color: var(--muted);
  margin: 6px 0;
}
.review-block {
  border-top: 1px dashed var(--border);
  padding-top: 10px;
  margin-top: 10px;
}
.review-block h4 {
  margin: 0 0 8px;
  font-size: 14px;
}
.review-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 8px;
}
.review-list li {
  background: #f8faf8;
  border-radius: 8px;
  padding: 8px 10px;
  display: grid;
  gap: 2px;
}
.review-list li.inactive {
  opacity: 0.72;
}
.review-list small {
  color: var(--muted);
  overflow-wrap: anywhere;
}
.sev-badge,
.sev-tag {
  border-radius: 999px;
  padding: 2px 10px;
  font-size: 12px;
  font-weight: 700;
  white-space: nowrap;
}
.sev-badge {
  font-size: 14px;
}
.sev-pending {
  background: #e2e8f0;
  color: #475569;
}
.sev-light {
  background: #dcfce7;
  color: #166534;
}
.sev-mid {
  background: #fef3c7;
  color: #92400e;
}
.sev-heavy {
  background: #fee2e2;
  color: #991b1b;
}
.replaced-tag,
.confirmed-tag,
.unconfirmed-tag {
  margin-left: 8px;
  border-radius: 6px;
  padding: 1px 8px;
  font-size: 12px;
}
.replaced-tag,
.unconfirmed-tag {
  background: #f1f5f9;
  color: #475569;
}
.confirmed-tag {
  background: #dcfce7;
  color: #166534;
}
.inline-form {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}
.inline-form input {
  flex: 1 1 140px;
}
.btn.small {
  min-height: 36px;
  padding: 4px 12px;
  font-size: 13px;
}
.btn.secondary {
  background: #edf2ef;
  color: var(--ink, #192e27);
}
@media (max-width: 520px) {
  .review-form {
    grid-template-columns: 1fr;
  }
  .inline-form {
    flex-direction: column;
  }
}
</style>
