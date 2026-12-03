/**
 * Domain 层业务验证单元测试（病虫害、收割测产、土壤检测、生长监测、GPS标点）
 */
import { describe, it, expect } from 'vitest'
import * as pest from '@/domain/pest'
import * as harvest from '@/domain/harvest'
import * as soil from '@/domain/soil'
import * as growth from '@/domain/growth'
import * as marker from '@/domain/marker'

describe('pest domain validate', () => {
  it('缺少必填字段时返回缺失列表（发生程度允许待补）', () => {
    const result = pest.validate({})
    expect(result).toContain('发现日期')
    expect(result).toContain('病虫种类')
    expect(result).not.toContain('发生程度')
  })

  it('发生程度留空可以通过验证，按「待补」处理', () => {
    const result = pest.validate({ '发现日期': '2026-07-20', '病虫种类': '稻飞虱', '发生程度': '' })
    expect(result).toEqual([])
  })

  it('有效数据通过验证', () => {
    const result = pest.validate({ '发现日期': '2026-07-20', '病虫种类': '稻飞虱', '发生程度': '重度' })
    expect(result).toEqual([])
  })

  it('非法的发生程度被拒绝并提示可留空待补', () => {
    const result = pest.validate({ '发现日期': '2026-07-20', '病虫种类': '蚜虫', '发生程度': '严重' })
    expect(result.some((msg) => msg.startsWith('发生程度'))).toBe(true)
    expect(result[0]).toContain('待补')
  })

  it('重度稻飞虱返回紧急威胁和高效化学药剂推荐', () => {
    const rec = pest.getTreatmentRecommendation({ '病虫种类': '稻飞虱', '发生程度': '重度' })
    expect(rec.threat).toBe('紧急')
    expect(rec.recommendations).toContain('高效化学药剂')
    expect(rec.recommendations).toContain('应急处理')
    expect(rec.pending).toBe(false)
    expect(rec.gradingVersion).toContain('v2.0')
  })

  it('轻度蚜虫返回物理/生物防治', () => {
    const rec = pest.getTreatmentRecommendation({ '病虫种类': '蚜虫', '发生程度': '轻度' })
    expect(rec.threat).toBe('低')
    expect(rec.recommendations).toContain('物理防治')
  })

  it('发生程度缺失时显示待补，不按轻度产出任何建议', () => {
    const rec = pest.getTreatmentRecommendation({ '病虫种类': '稻飞虱', '发生程度': '' })
    expect(rec.severity).toBe('待补')
    expect(rec.pending).toBe(true)
    expect(rec.threat).toBe('待评估')
    expect(rec.recommendations).toEqual([])
  })
})

describe('harvest domain validate & analyzeYield', () => {
  it('理论亩产为0或负数时报错', () => {
    const result = harvest.validate({ '地块编号': 'PLOT-A01', '理论亩产': '0', '实际亩产': '500' })
    expect(result).toContain('理论亩产（需为大于0的数字）')
  })

  it('非数字理论亩产报错', () => {
    const result = harvest.validate({ '地块编号': 'PLOT-A01', '理论亩产': 'abc', '实际亩产': '500' })
    expect(result).toContain('理论亩产（需为大于0的数字）')
  })

  it('analyzeYield 返回欠产', () => {
    const result = harvest.analyzeYield({ '理论亩产': '500', '实际亩产': '400' })
    expect(result.status).toBe('欠产')
    expect(result.ratio).toBe(0.8)
  })

  it('analyzeYield 返回超产', () => {
    const result = harvest.analyzeYield({ '理论亩产': '500', '实际亩产': '620' })
    expect(result.status).toBe('超产')
  })
})

describe('soil domain validate & analyzeSoil', () => {
  it('pH值超出范围报错', () => {
    const result = soil.validate({ '取样地点': 'A01', 'pH值': '15', '有机质': '2.5' })
    expect(result).toContain('pH值（需为 0-14 之间的数字）')
  })

  it('酸性土壤预警', () => {
    const result = soil.analyzeSoil({ 'pH值': '4.8', '有机质': '2.5' })
    expect(result.level).toBe('预警')
    expect(result.phWarning).not.toBeNull()
  })

  it('低有机质预警', () => {
    const result = soil.analyzeSoil({ 'pH值': '6.5', '有机质': '0.8' })
    expect(result.level).toBe('预警')
    expect(result.organicWarning).not.toBeNull()
  })
})

describe('growth domain validate & assessGrowth', () => {
  it('非数字株高报错', () => {
    const result = growth.validate({ '株高厘米': 'abc', '叶片数量': '5', '果穗状态': '正常' })
    expect(result).toContain('株高厘米（需为非负数字）')
  })

  it('非整数叶片报错', () => {
    const result = growth.validate({ '株高厘米': '30', '叶片数量': '-1', '果穗状态': '正常' })
    expect(result).toContain('叶片数量（需为非负整数）')
  })

  it('正常数据通过验证', () => {
    const result = growth.validate({ '株高厘米': '65', '叶片数量': '8', '果穗状态': '正常' })
    expect(result).toEqual([])
  })

  it('拔节期65cm+8叶评估为良', () => {
    const result = growth.assessGrowth({ '株高厘米': '65', '叶片数量': '8' }, '拔节期')
    expect(result.score).toBe('良')
  })
})

describe('marker domain validate', () => {
  it('合法GPS坐标通过验证', () => {
    const result = marker.validate({ '经度坐标': '120.1523', '纬度坐标': '30.2841', '标记描述': '测试点' })
    expect(result).toEqual([])
  })

  it('非法纬度被拒绝', () => {
    const result = marker.validate({ '经度坐标': '120.1523', '纬度坐标': '100', '标记描述': '测试' })
    expect(result).toContain('纬度坐标（需为 -90 到 90 之间的数字）')
  })

  it('非法经度被拒绝', () => {
    const result = marker.validate({ '经度坐标': '200', '纬度坐标': '30.2841', '标记描述': '测试' })
    expect(result).toContain('经度坐标（需为 -180 到 180 之间的数字）')
  })
})