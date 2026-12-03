/**
 * 手机端病虫害复核界面
 * 读写与 Vue 工作台相同的 localStorage 键，保证两端看到同一份复核状态。
 */
import { $, notify } from "./client.js";
import {
  GRADING_VERSION,
  PENDING_SEVERITY,
  SEVERITY_THRESHOLDS,
  assignFollowUpOwner,
  buildReview,
  confirmReceipt,
  createEmptyState,
  listReviews,
  registerReceipt,
  submitSample,
} from "./pest-review.js";

const STORAGE_KEY = "field-patrol:pest-review";

function loadState() {
  const fallback = createEmptyState();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      gradingVersion: parsed.gradingVersion ?? fallback.gradingVersion,
      samples: Array.isArray(parsed.samples) ? parsed.samples : [],
      advices: Array.isArray(parsed.advices) ? parsed.advices : [],
      receipts: Array.isArray(parsed.receipts) ? parsed.receipts : [],
      followUps: Array.isArray(parsed.followUps) ? parsed.followUps : [],
    };
  } catch {
    return fallback;
  }
}

function saveState(state) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function sevClass(severity) {
  if (severity === PENDING_SEVERITY) return "tag tag-pending";
  if (severity === "重度") return "tag tag-heavy";
  if (severity === "中度") return "tag tag-mid";
  return "tag tag-light";
}

function timeText(value) {
  if (!value) return "—";
  return new Date(value).toLocaleString();
}

function renderSamples(review) {
  const wrap = el("div", "block");
  wrap.append(el("h4", null, "样本链（复测只比较同一作物、地块、本次发生记录）"));
  const ul = el("ul", "plain-list");
  for (const sample of review.samples) {
    const li = el("li");
    const tag = el("span", sevClass(sample.severity), sample.severity);
    li.append(tag);
    li.appendChild(
      document.createTextNode(
        ` ${sample.sampleKind} · ${sample.sampleId} · 测量值 ${sample.measuredValue || "—"} · ${timeText(sample.sampledAt)} 到达 · ${sample.inspector || "未署名"}`,
      ),
    );
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

function renderAdvices(review) {
  const wrap = el("div", "block");
  wrap.append(el("h4", null, "处置复核意见"));
  const ul = el("ul", "plain-list");
  if (!review.advices.length) {
    wrap.append(el("p", "muted", "发生程度待补，暂未生成处置建议。"));
    return wrap;
  }
  for (const advice of review.advices) {
    const li = el("li", advice.active ? "" : "inactive");
    const head = el("p");
    head.append(el("strong", null, `${advice.adviceId} · ${advice.severity} · 威胁${advice.threat}`));
    if (!advice.active) {
      head.append(el("span", "state-tag", `已替代 → ${advice.replacedBy ?? ""}`));
    }
    li.append(head);
    li.append(el("small", null, `采用样本 ${advice.basisSampleId}`));
    li.append(el("small", null, `分级依据：${advice.thresholdRule}`));
    li.append(el("small", null, `处置口径：${advice.disposition}`));
    li.append(el("small", null, `建议：${advice.recommendations.join("、")}`));
    li.append(el("small", "muted", advice.gradingVersion));
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

function renderReceipts(review, state) {
  const wrap = el("div", "block");
  wrap.append(el("h4", null, "执行回执（已执行处置只登记一次，可办理确认）"));
  const ul = el("ul", "plain-list");
  for (const receipt of review.receipts) {
    const li = el("li");
    const head = el("p");
    head.append(
      el("strong", null, `${receipt.receiptId} · ${receipt.pesticide}（${receipt.adviceSeverity}建议）`),
    );
    head.append(
      el(
        "span",
        receipt.confirmedAt ? "state-tag ok" : "state-tag wait",
        receipt.confirmedAt ? "已办理确认" : "待办理确认",
      ),
    );
    li.append(head);
    li.append(
      el(
        "small",
        null,
        `用量 ${receipt.dosage || "—"} · 施药 ${timeText(receipt.appliedAt)} · 操作人 ${receipt.operator || "—"} · 依据意见 ${receipt.adviceId}`,
      ),
    );
    if (!receipt.confirmedAt) {
      const button = el("button", "secondary small", "植保办理确认（核对依据）");
      button.type = "button";
      button.addEventListener("click", () => {
        const result = confirmReceipt(state, receipt.receiptId);
        saveState(state);
        notify(result.message, !result.ok);
        render();
      });
      li.append(button);
    }
    ul.append(li);
  }
  wrap.append(ul);

  const form = el("form", "inline-form");
  const pesticide = el("input");
  pesticide.placeholder = "药剂名称，如 吡虫啉";
  pesticide.required = true;
  const dosage = el("input");
  dosage.placeholder = "施药用量，如 20克/亩";
  const operator = el("input");
  operator.placeholder = "操作人";
  const receiptId = el("input");
  receiptId.placeholder = "回执编号（同号重试不重复）";
  const submit = el("button", "secondary small", "补记执行回执");
  submit.type = "submit";
  form.append(pesticide, dosage, operator, receiptId, submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const result = registerReceipt(state, {
      occurrenceId: review.occurrenceId,
      receiptId: receiptId.value,
      pesticide: pesticide.value,
      dosage: dosage.value,
      operator: operator.value,
      executed: true,
    });
    notify(result.message, !result.changed && result.message.includes("不能"));
    if (result.changed) {
      saveState(state);
      form.reset();
      render();
    }
  });
  wrap.append(form);
  return wrap;
}

function renderFollowUps(review, state) {
  const wrap = el("div", "block");
  wrap.append(el("h4", null, "后续处置接手（重度建议到达后的未完成动作）"));
  const ul = el("ul", "plain-list");
  if (!review.followUps.length) {
    wrap.append(el("p", "muted", "暂无待接手的后续动作。"));
    return wrap;
  }
  for (const task of review.followUps) {
    const li = el("li");
    const head = el("p");
    head.append(el("strong", null, `${task.taskId} · ${task.severity}`));
    head.append(
      el(
        "span",
        task.accepted ? "state-tag ok" : "state-tag wait",
        task.accepted ? `已由 ${task.owner} 接手` : "待接手",
      ),
    );
    li.append(head);
    li.append(el("small", null, `动作：${task.requiredActions.join("、")} · 来源意见 ${task.sourceAdviceId}`));
    if (!task.accepted) {
      const form = el("form", "inline-form");
      const owner = el("input");
      owner.placeholder = "指定具体接手人";
      owner.required = true;
      const button = el("button", "small", "安排接手");
      button.type = "submit";
      form.append(owner, button);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        const result = assignFollowUpOwner(state, task.taskId, owner.value);
        notify(result.message, !result.changed);
        if (result.changed) {
          saveState(state);
          render();
        }
      });
      li.append(form);
    }
    ul.append(li);
  }
  wrap.append(ul);
  return wrap;
}

function render() {
  const state = loadState();
  const container = $("pest-reviews");
  container.replaceChildren();
  const reviews = listReviews(state);
  if (!reviews.length) {
    container.append(el("p", "muted", "暂无发生记录，先在上方补录一次首测或复测。"));
    return;
  }
  for (const review of reviews) {
    const card = el("article", "review-card");
    const head = el("div", "review-card-head");
    const title = el("div");
    title.append(el("strong", null, review.occurrenceId));
    title.append(el("p", "muted", `${review.crop} · ${review.plotId} · ${review.pestType}`));
    head.append(title);
    head.append(el("span", sevClass(review.currentSeverity), review.currentSeverity));
    card.append(head);
    card.append(el("p", "muted", `复核状态：${review.reviewStatus}`));
    card.append(renderSamples(review));
    card.append(renderAdvices(review));
    card.append(renderReceipts(review, state));
    card.append(renderFollowUps(review, state));
    container.append(card);
  }
}

export function initPestReview() {
  $("grading-version").textContent = GRADING_VERSION;
  const thresholdList = $("severity-thresholds");
  for (const [severity, info] of Object.entries(SEVERITY_THRESHOLDS)) {
    const li = el("li");
    li.append(el("span", sevClass(severity), severity));
    li.appendChild(document.createTextNode(` ${info.gradingRule}｜${info.disposition}｜${info.responseLimit}`));
    thresholdList.append(li);
  }

  const form = $("pest-sample-form");
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const state = loadState();
    const result = submitSample(state, {
      occurrenceId: $("pr-occurrence").value,
      plotId: $("pr-plot").value,
      crop: $("pr-crop").value,
      pestType: $("pr-pest").value,
      sampleKind: $("pr-kind").value,
      measuredValue: $("pr-value").value,
      severity: $("pr-severity").value,
      sampledAt: $("pr-at").value,
      inspector: $("pr-inspector").value,
    });
    if (result.changed) {
      saveState(state);
      form.reset();
    }
    notify(result.message, false);
    render();
  });

  render();
  // 跨标签页（如手机端与工作台同时打开）同步后自动刷新。
  window.addEventListener("storage", (event) => {
    if (event.key === STORAGE_KEY) render();
  });
  // 暴露给手动冒烟与自动化测试。
  window.__pestReview = {
    buildReview: (id) => buildReview(loadState(), id),
    listReviews: () => listReviews(loadState()),
  };
}
