/**
 * 手机端病虫害复核核心（无框架 ES module）
 *
 * 与 Vue 侧 src/services/pest-review.ts 共用：
 * - 同一 localStorage 键 field-patrol:pest-review
 * - 同一分级规则版本与中/重度阈值口径（GRADING / SEVERITY_THRESHOLDS）
 * - 同一幂等口径：样本按令牌去重、回执按编号去重、同令牌重试不重复形成处置意见
 *
 * 纯函数式状态流转：所有变更返回新状态，由调用方负责持久化。
 */

export const GRADING_VERSION = "病虫害分级规则 v2.0";
export const PENDING_SEVERITY = "待补";

export const SEVERITY_THRESHOLDS = {
  轻度: {
    gradingRule: "百丛虫量低于500头，或病株率低于5%",
    disposition: "以田间巡查和物理、生物防治为主，不启动化学应急施药",
    responseLimit: "纳入常规巡查，7日内复查",
  },
  中度: {
    gradingRule: "百丛虫量500头至1500头，或病株率5%至15%（含边界）",
    disposition: "启动化学防治：低毒化学药剂搭配生物农药，留存执行回执",
    responseLimit: "24小时内安排施药并回填执行回执",
  },
  重度: {
    gradingRule: "百丛虫量超过1500头，或病株率达到15%及以上",
    disposition:
      "启动应急处置：高效化学药剂、应急处理并隔离处理，安排专人接手后续防治",
    responseLimit: "12小时内接手处置，未完成动作持续跟进入手人",
  },
};

const SEVERITY_TREATMENT_MAP = {
  轻度: ["物理防治", "生物防治"],
  中度: ["低毒化学药剂", "生物农药"],
  重度: ["高效化学药剂", "应急处理", "隔离处理"],
};

const HIGH_RISK_TYPES = ["稻飞虱", "螟虫", "稻瘟病", "锈病", "白粉病", "根腐病"];
const RANK = { 待补: -1, 轻度: 1, 中度: 2, 重度: 3 };

export function normalizeSeverity(value) {
  const text = String(value ?? "").trim();
  return text === "轻度" || text === "中度" || text === "重度"
    ? text
    : PENDING_SEVERITY;
}

function recommendTreatment(severity) {
  return SEVERITY_TREATMENT_MAP[severity] ?? [];
}

function threatLevel(pestType, severity) {
  const isHighRisk = HIGH_RISK_TYPES.some((t) => String(pestType).includes(t));
  if (severity === "重度") return isHighRisk ? "紧急" : "高";
  if (severity === "中度") return isHighRisk ? "高" : "中";
  return "低";
}

export function createEmptyState() {
  return {
    gradingVersion: GRADING_VERSION,
    samples: [],
    advices: [],
    receipts: [],
    followUps: [],
  };
}

function isSameOccurrence(a, b) {
  return (
    String(a.crop).trim() === String(b.crop).trim() &&
    String(a.plotId).trim() === String(b.plotId).trim() &&
    String(a.pestType).trim() === String(b.pestType).trim() &&
    String(a.occurrenceId ?? "").trim() === String(b.occurrenceId ?? "").trim()
  );
}

function buildOccurrenceId(input) {
  const explicit = String(input.occurrenceId ?? "").trim();
  return explicit || `${input.plotId.trim()}#${input.pestType.trim()}#${input.crop.trim()}`;
}

export function sampleToken(sample) {
  return [
    sample.occurrenceId,
    sample.sampleKind,
    sample.sampledAt,
    String(sample.measuredValue ?? "").trim(),
  ].join("|");
}

function nextId(state, key, prefix, idField) {
  const max = state[key].reduce((highest, item) => {
    const matched = /(\d+)$/.exec(item[idField]);
    return matched ? Math.max(highest, Number(matched[1])) : highest;
  }, 0);
  return `${prefix}-${String(max + 1).padStart(4, "0")}`;
}

/** 只在有明确程度的样本中取最高程度；并列时复测优先、较晚到达优先。 */
export function pickBasisSample(samples) {
  const graded = samples.filter((s) => s.severity !== PENDING_SEVERITY);
  if (!graded.length) return null;
  return graded.reduce((best, current) => {
    const gap = RANK[current.severity] - RANK[best.severity];
    if (gap > 0) return current;
    if (gap < 0) return best;
    if (current.sampleKind === "复测" && best.sampleKind !== "复测") return current;
    return current.arrivedAt > best.arrivedAt ? current : best;
  });
}

function reconcileAdvices(state, occurrenceId) {
  const samples = state.samples.filter((s) => s.occurrenceId === occurrenceId);
  const basis = pickBasisSample(samples);
  if (!basis) return;
  const severity = basis.severity;
  const threshold = SEVERITY_THRESHOLDS[severity];
  const activeAdvice = state.advices.find(
    (a) => a.occurrenceId === occurrenceId && a.active,
  );
  if (
    activeAdvice &&
    activeAdvice.basisSampleId === basis.sampleId &&
    activeAdvice.severity === severity
  ) {
    return;
  }

  const createdAt = new Date().toISOString();
  const advice = {
    adviceId: nextId(state, "advices", "ADV", "adviceId"),
    occurrenceId,
    basisSampleId: basis.sampleId,
    severity,
    threat: threatLevel(basis.pestType, severity),
    recommendations: recommendTreatment(severity),
    thresholdRule: threshold.gradingRule,
    disposition: threshold.disposition,
    gradingVersion: state.gradingVersion,
    active: true,
    replacedBy: null,
    createdAt,
  };

  let replacedAdvice = null;
  state.advices = state.advices.map((item) => {
    if (item.occurrenceId === occurrenceId && item.active) {
      replacedAdvice = item;
      return { ...item, active: false, replacedBy: advice.adviceId };
    }
    return item;
  });
  state.advices = [...state.advices, advice];

  // 迟到的更高级别建议：已执行回执保留，未完成的后续动作生成待接手任务。
  if (replacedAdvice && RANK[advice.severity] > RANK[replacedAdvice.severity]) {
    const alreadyHasTask = state.followUps.some(
      (t) =>
        t.occurrenceId === occurrenceId &&
        t.sourceAdviceId === replacedAdvice.adviceId,
    );
    if (!alreadyHasTask) {
      state.followUps = [
        ...state.followUps,
        {
          taskId: nextId(state, "followUps", "TSK", "taskId"),
          occurrenceId,
          sourceAdviceId: replacedAdvice.adviceId,
          severity: advice.severity,
          requiredActions: advice.recommendations,
          owner: "",
          accepted: false,
          acceptedAt: null,
          status: "待接手",
          createdAt,
        },
      ];
    }
  }
}

/** 幂等提交样本；同一令牌重试直接复用原记录。 */
export function submitSample(state, input) {
  const occurrenceId = buildOccurrenceId(input);
  const severity = normalizeSeverity(input.severity);
  const now = new Date().toISOString();
  const incoming = {
    sampleId: String(input.sampleId ?? "").trim() || nextId(state, "samples", "SMP", "sampleId"),
    occurrenceId,
    crop: String(input.crop ?? "").trim(),
    plotId: String(input.plotId ?? "").trim(),
    pestType: String(input.pestType ?? "").trim(),
    severity,
    measuredValue: String(input.measuredValue ?? "").trim(),
    sampleKind: input.sampleKind === "复测" ? "复测" : "首测",
    inspector: String(input.inspector ?? "").trim(),
    sampledAt: String(input.sampledAt ?? "").trim() || now,
    arrivedAt: now,
  };

  const duplicate = state.samples.find(
    (s) => isSameOccurrence(s, incoming) && sampleToken(s) === sampleToken(incoming),
  );
  if (duplicate) {
    return {
      changed: false,
      message:
        severity === PENDING_SEVERITY
          ? `样本 ${duplicate.sampleId} 已存在（待补），重试提交未重复登记`
          : `样本 ${duplicate.sampleId} 已存在，重试提交未重复形成处置意见`,
    };
  }

  state.samples = [...state.samples, incoming];
  reconcileAdvices(state, occurrenceId);
  return {
    changed: true,
    message:
      severity === PENDING_SEVERITY
        ? `样本 ${incoming.sampleId} 已登记，发生程度待补，暂不参与处置建议`
        : `样本 ${incoming.sampleId} 已登记，处置复核意见已按${state.gradingVersion}核对`,
  };
}

/** 幂等登记回执；同一回执编号重试只返回原记录。 */
export function registerReceipt(state, input) {
  const occurrenceId = String(input.occurrenceId ?? "").trim();
  const review = buildReview(state, occurrenceId);
  if (!review.samples.length) {
    return { changed: false, message: "未找到对应发生记录，无法登记执行回执" };
  }
  const explicitId = String(input.receiptId ?? "").trim();
  const duplicate = explicitId
    ? state.receipts.find((r) => r.receiptId === explicitId)
    : null;
  if (duplicate) {
    return {
      changed: false,
      message: `回执 ${duplicate.receiptId} 已登记，重试提交未重复登记，处置仍只记录一次`,
    };
  }
  const advice =
    state.advices.find(
      (a) =>
        a.adviceId === String(input.adviceId ?? "").trim() &&
        a.occurrenceId === occurrenceId,
    ) ||
    review.advices.find((a) => a.active) ||
    review.advices[0] ||
    null;
  if (!advice) {
    return { changed: false, message: "该发生记录暂无处置复核意见，回执暂不能登记" };
  }

  const receipt = {
    receiptId: explicitId || nextId(state, "receipts", "RCP", "receiptId"),
    occurrenceId,
    adviceId: advice.adviceId,
    adviceSeverity: advice.severity,
    pesticide: String(input.pesticide ?? "").trim(),
    dosage: String(input.dosage ?? "").trim(),
    appliedAt: String(input.appliedAt ?? "").trim() || new Date().toISOString(),
    operator: String(input.operator ?? "").trim(),
    executed: input.executed !== false,
    confirmedAt: null,
    note: String(input.note ?? "").trim(),
    createdAt: new Date().toISOString(),
  };
  state.receipts = [...state.receipts, receipt];
  return {
    changed: true,
    message: `回执 ${receipt.receiptId} 已按${advice.severity}建议登记一次`,
  };
}

/** 办理确认：返回回执、意见、采用样本与分级依据。 */
export function confirmReceipt(state, receiptId) {
  const receipt = state.receipts.find((r) => r.receiptId === receiptId);
  if (!receipt) return { ok: false, message: `回执 ${receiptId} 不存在` };
  const advice = state.advices.find((a) => a.adviceId === receipt.adviceId) ?? null;
  const basisSample = advice
    ? state.samples.find((s) => s.sampleId === advice.basisSampleId) ?? null
    : null;
  if (receipt.confirmedAt) {
    return {
      ok: true,
      message: `回执 ${receiptId} 已确认过，办理依据仍可查：${advice?.adviceId ?? "—"} / 样本 ${advice?.basisSampleId ?? "—"}`,
      receipt,
      advice,
      basisSample,
    };
  }
  state.receipts = state.receipts.map((r) =>
    r.receiptId === receiptId ? { ...r, confirmedAt: new Date().toISOString() } : r,
  );
  return {
    ok: true,
    message: `回执 ${receiptId} 已确认，采用样本 ${advice?.basisSampleId ?? "—"}，分级依据：${advice?.thresholdRule ?? "—"}（${advice?.gradingVersion ?? "—"}）`,
    receipt: { ...receipt, confirmedAt: new Date().toISOString() },
    advice,
    basisSample,
  };
}

/** 为后续任务指定具体接手人。 */
export function assignFollowUpOwner(state, taskId, owner) {
  const task = state.followUps.find((t) => t.taskId === taskId);
  if (!task) return { changed: false, message: `后续任务 ${taskId} 不存在` };
  const name = String(owner ?? "").trim();
  if (!name) return { changed: false, message: "接手人不能为空" };
  if (task.accepted && task.owner === name) {
    return { changed: false, message: `任务 ${taskId} 已由 ${name} 接手` };
  }
  state.followUps = state.followUps.map((t) =>
    t.taskId === taskId
      ? {
          ...t,
          owner: name,
          accepted: true,
          acceptedAt: new Date().toISOString(),
          status: "已接手",
        }
      : t,
  );
  return { changed: true, message: `剩余处置已明确接手人 ${name}` };
}

export function buildReview(state, occurrenceId) {
  const samples = state.samples.filter((s) => s.occurrenceId === occurrenceId);
  const advices = state.advices.filter((a) => a.occurrenceId === occurrenceId);
  const receipts = state.receipts.filter((r) => r.occurrenceId === occurrenceId);
  const followUps = state.followUps.filter((t) => t.occurrenceId === occurrenceId);
  const basisSample = pickBasisSample(samples);
  const currentSeverity = basisSample ? basisSample.severity : PENDING_SEVERITY;

  let reviewStatus;
  if (!basisSample) {
    reviewStatus = "待补";
  } else if (receipts.some((r) => r.executed && r.confirmedAt)) {
    reviewStatus = followUps.some((t) => !t.accepted) ? "处置中" : "已闭环";
  } else if (receipts.length || advices.length) {
    reviewStatus = "处置中";
  } else {
    reviewStatus = "进行中";
  }

  return {
    occurrenceId,
    crop: samples[0]?.crop ?? "",
    plotId: samples[0]?.plotId ?? "",
    pestType: samples[0]?.pestType ?? "",
    samples,
    advices,
    receipts,
    followUps,
    basisSample,
    currentSeverity,
    reviewStatus,
    latestArrivedAt: samples.reduce(
      (latest, s) => (s.arrivedAt > latest ? s.arrivedAt : latest),
      "",
    ),
  };
}

export function listReviews(state) {
  const ids = [...new Set(state.samples.map((s) => s.occurrenceId))];
  return ids
    .map((id) => buildReview(state, id))
    .sort((a, b) => (a.latestArrivedAt < b.latestArrivedAt ? 1 : -1));
}
