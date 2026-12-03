/**
 * 复核面板组件挂载与交互冒烟测试
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import { IDBFactory } from 'fake-indexeddb'
import PestReviewPanel from '@/components/PestReviewPanel.vue'
import TreatmentTracePanel from '@/components/TreatmentTracePanel.vue'
import { resetPestReview, submitPestSample, registerTreatmentReceipt } from '@/api/pest-review-service'
import { resetRows } from '@/data/local-store'

beforeEach(() => {
  localStorage.clear()
  globalThis.indexedDB = new IDBFactory()
  resetPestReview()
  resetRows('pest')
  resetRows('treatment')
  resetRows('task_assign')
})

describe('PestReviewPanel 组件', () => {
  it('挂载后展示分级版本，提交样本后出现发生记录卡片', async () => {
    const wrapper = mount(PestReviewPanel)
    expect(wrapper.text()).toContain('病虫害分级规则 v2.0')

    await wrapper.get('[data-testid="open-sample-form"]').trigger('click')
    await wrapper.get('[data-testid="sample-plot"]').setValue('A02')
    await wrapper.get('[data-testid="sample-crop"]').setValue('水稻')
    await wrapper.get('[data-testid="sample-pest"]').setValue('稻飞虱')
    await wrapper.get('[data-testid="sample-severity"]').setValue('中度')
    await wrapper.get('[data-testid="sample-at"]').setValue('2026-08-01')
    await wrapper.get('form.review-form').trigger('submit.prevent')

    expect(wrapper.text()).toContain('A02#稻飞虱#水稻')
    expect(wrapper.text()).toContain('中度')
    expect(wrapper.text()).toContain('处置复核意见')
  })

  it('待补样本在面板中以待补标签呈现且无意见', async () => {
    submitPestSample({
      crop: '水稻',
      plotId: 'A02',
      pestType: '稻飞虱',
      occurrenceId: 'OCC-UI-1',
      severity: '',
      sampleKind: '首测',
      sampledAt: '2026-08-01',
    })
    const wrapper = mount(PestReviewPanel)
    expect(wrapper.text()).toContain('待补')
    expect(wrapper.text()).toContain('复核状态：待补')
    // 待补时没有任何处置复核意见条目
    expect(wrapper.text()).not.toContain('ADV-')
  })

  it('补记回执并办理确认后，追溯面板展示采用样本与分级依据', async () => {
    submitPestSample({
      crop: '水稻',
      plotId: 'A02',
      pestType: '稻飞虱',
      occurrenceId: 'OCC-UI-2',
      severity: '重度',
      sampleKind: '首测',
      sampledAt: '2026-08-01',
    })
    registerTreatmentReceipt({
      occurrenceId: 'OCC-UI-2',
      receiptId: 'RCP-UI-1',
      pesticide: '高效氯氰菊酯',
      operator: '李四',
    })

    const trace = mount(TreatmentTracePanel)
    expect(trace.text()).toContain('RCP-UI-1')
    expect(trace.text()).toContain('分级依据')
    expect(trace.text()).toContain('1500头')
    await trace.get('[data-testid="trace-confirm-RCP-UI-1"]').trigger('click')
    expect(trace.text()).toContain('已办理确认')
  })
})
