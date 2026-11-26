(function () {
  "use strict";

  const STORAGE_KEY = "capacity-price-comparison-v1";
  const UNITS = ["g", "ml", "個"];

  function parseJapaneseNumber(raw) {
    if (typeof raw !== "string") return NaN;
    const value = raw.trim();
    if (!value || /[eE]/u.test(value)) return NaN;
    const negative = value.startsWith("-");
    const unsigned = negative ? value.slice(1).trim() : value;
    if (/[^0-9\s,.]/u.test(unsigned)) return NaN;
    const compact = unsigned.replace(/[,\s]/g, "");
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(compact)) return NaN;
    const number = negative ? -Number(compact) : Number(compact);
    return Number.isFinite(number) ? number : NaN;
  }

  function validateInput(quantityRaw, unit, priceRaw) {
    const errors = {};
    const quantity = parseJapaneseNumber(quantityRaw);
    const price = parseJapaneseNumber(priceRaw);
    if (!String(quantityRaw || "").trim()) errors.quantity = "容量または個数を入力してください";
    else if (!Number.isFinite(quantity)) errors.quantity = "容量または個数は数値で入力してください";
    else if (quantity <= 0) errors.quantity = "容量または個数は0より大きくしてください";
    else if (quantity < 0.1) errors.quantity = "容量が小さすぎます。より大きな値を入力してください";
    if (!UNITS.includes(unit)) errors.form = "単位を正しく選択してください";
    if (!String(priceRaw || "").trim()) errors.price = "価格を入力してください";
    else if (!Number.isFinite(price)) errors.price = "価格は数値で入力してください";
    else if (price <= 0) errors.price = "価格は0より大きくしてください";
    else if (!Number.isInteger(price)) errors.price = "価格は円単位の整数で入力してください";
    if (Object.values(errors).length) return { valid: false, errors };
    if (!Number.isFinite(price / quantity) || price / quantity <= 0) {
      return { valid: false, errors: { form: "単価を計算できません。入力値を確認してください" } };
    }
    return { valid: true, baseQuantity: quantity, unit, basePriceYen: price, errors: {} };
  }

  function calculateUnitPrice(basePriceYen, baseQuantity, unit) {
    const raw = unit === "個" ? basePriceYen / baseQuantity : (basePriceYen / baseQuantity) * 100;
    if (!Number.isFinite(raw)) throw new Error("単価を計算できません");
    return raw;
  }

  function roundYen(value) {
    if (!Number.isFinite(value)) throw new Error("価格を計算できません");
    return Math.round(value + Number.EPSILON);
  }

  function roundThree(value) {
    if (!Number.isFinite(value)) throw new Error("数値を計算できません");
    return Math.round((value + Number.EPSILON) * 1000) / 1000;
  }

  function getEffectiveRange(baseQuantity, range) {
    const upper = Number.isFinite(baseQuantity + range) ? baseQuantity + range : baseQuantity;
    const lower = Math.max(0, baseQuantity - range);
    return { lower, upper };
  }

  function calculateCandidates(baseQuantity, unit, basePriceYen, range) {
    const effective = getEffectiveRange(baseQuantity, range);
    const width = effective.upper - effective.lower;
    if (!Number.isFinite(width) || width < 0) throw new Error("範囲を計算できません");
    const minimumStep = unit === "個" ? 1 : 10;
    let step = Math.max(minimumStep, Math.ceil(width / 200));
    if (unit !== "個" && step % 10 !== 0) step = Math.ceil(step / 10) * 10;

    const values = new Set();
    values.add(effective.lower);
    values.add(baseQuantity);
    values.add(effective.upper);

    for (let value = baseQuantity - step; value >= effective.lower; value -= step) {
      values.add(Number(value.toFixed(6)));
    }
    for (let value = baseQuantity + step; value <= effective.upper; value += step) {
      values.add(Number(value.toFixed(6)));
    }

    let ordered = Array.from(values)
      .filter((quantity) => Number.isFinite(quantity) && quantity >= 0 && quantity <= effective.upper)
      .sort((a, b) => a - b);
    if (ordered.length > 201) {
      const keep = new Set([
        ordered.reduce((nearest, item) => Math.abs(item - effective.lower) < Math.abs(nearest - effective.lower) ? item : nearest),
        ordered.reduce((nearest, item) => Math.abs(item - baseQuantity) < Math.abs(nearest - baseQuantity) ? item : nearest),
        ordered.reduce((nearest, item) => Math.abs(item - effective.upper) < Math.abs(nearest - effective.upper) ? item : nearest)
      ]);
      const removable = ordered.filter((quantity) => !keep.has(quantity));
      const interval = removable.length / (201 - keep.size);
      const sampled = [];
      for (let index = 0; index < removable.length && sampled.length < 201 - keep.size; index += interval) {
        sampled.push(removable[Math.floor(index)]);
      }
      ordered = ordered.filter((quantity) => keep.has(quantity) || sampled.includes(quantity)).sort((a, b) => a - b);
    }
    const candidates = ordered
      .map((quantity) => {
        const rawPrice = (basePriceYen * quantity) / baseQuantity;
        if (!Number.isFinite(rawPrice)) throw new Error("候補価格を計算できません");
        const roundedPrice = roundYen(rawPrice);
        return {
          quantity,
          rawPrice,
          roundedPrice,
          difference: quantity === baseQuantity ? 0 : Math.round(roundedPrice - basePriceYen)
        };
      });
    if (candidates.length > 201) throw new Error("候補数が上限を超えました");
    return { candidates, effective, step };
  }

  const formatNumber = (value, maxDigits = 2) =>
    new Intl.NumberFormat("ja-JP", { maximumFractionDigits: maxDigits }).format(value);
  const formatYen = (value) => `${new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 0 }).format(value)}円`;

  const quantityInput = document.getElementById("baseQuantity");
  const unitSelect = document.getElementById("unit");
  const priceInput = document.getElementById("basePrice");
  const form = document.getElementById("compareForm");
  const resultArea = document.getElementById("resultArea");
  const inputCard = document.getElementById("inputCard");
  const rangeSlider = document.getElementById("rangeSlider");
  const candidateList = document.getElementById("candidateList");
  let state = null;
  let scrollFrame = null;

  function saveState() {
    if (!state) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        baseQuantity: state.baseQuantity,
        unit: state.unit,
        basePriceYen: state.basePriceYen,
        range: state.range
      }));
    } catch (_) {}
  }

  function restoreState() {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
      if (!saved || typeof saved !== "object") return;
      if (!UNITS.includes(saved.unit) || !Number.isFinite(saved.baseQuantity) ||
          !Number.isFinite(saved.basePriceYen) || !Number.isFinite(saved.range)) {
        localStorage.removeItem(STORAGE_KEY);
        return;
      }
      const validation = validateInput(String(saved.baseQuantity), saved.unit, String(saved.basePriceYen));
      if (!validation.valid || saved.range < 100 || saved.range > 5000) {
        localStorage.removeItem(STORAGE_KEY);
        return;
      }
      quantityInput.value = formatNumber(saved.baseQuantity, 6);
      unitSelect.value = saved.unit;
      priceInput.value = String(saved.basePriceYen);
      rangeSlider.value = String(saved.range);
      applyComparison(validation, saved.range, false);
    } catch (_) {
      try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    }
  }

  function clearErrors() {
    document.getElementById("quantityError").textContent = "";
    document.getElementById("priceError").textContent = "";
    document.getElementById("formError").textContent = "";
  }

  function showErrors(errors) {
    document.getElementById("quantityError").textContent = errors.quantity || "";
    document.getElementById("priceError").textContent = errors.price || "";
    document.getElementById("formError").textContent = errors.form || "";
  }

  function unitLabel(unit) {
    return unit === "個" ? "円 / 個" : `円 / 100 ${unit}`;
  }

  function applyComparison(validation, range, shouldSave) {
    clearErrors();
    try {
      state = {
        baseQuantity: validation.baseQuantity,
        unit: validation.unit,
        basePriceYen: validation.basePriceYen,
        range
      };
      renderResults();
      if (shouldSave) saveState();
    } catch (error) {
      state = null;
      resultArea.hidden = true;
      document.getElementById("formError").textContent = error.message || "計算できませんでした";
    }
  }

  form.addEventListener("submit", (event) => {
    event.preventEvent?.();
    event.preventDefault();
    const validation = validateInput(quantityInput.value, unitSelect.value, priceInput.value);
    if (!validation.valid) {
      resultArea.hidden = true;
      showErrors(validation.errors);
      state = null;
      return;
    }
    applyComparison(validation, Number(rangeSlider.value) || 1000, true);
  });

  document.getElementById("editBase").addEventListener("click", () => {
    inputCard.hidden = false;
    resultArea.hidden = true;
    quantityInput.focus();
  });

  document.getElementById("clearData").addEventListener("click", () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch (_) {}
    quantityInput.value = "";
    priceInput.value = "";
    unitSelect.value = "g";
    rangeSlider.value = "1000";
    clearErrors();
    state = null;
    resultArea.hidden = true;
    quantityInput.focus();
  });

  rangeSlider.addEventListener("input", () => {
    if (!state) return;
    state.range = Number(rangeSlider.value);
    renderResults();
    saveState();
  });

  function renderResults() {
    const unitPrice = calculateUnitPrice(state.basePriceYen, state.baseQuantity, state.unit);
    if (!Number.isFinite(unitPrice)) throw new Error("単価を計算できません");
    document.getElementById("baseUnitPrice").textContent =
      `${formatNumber(roundThree(unitPrice), 3)} ${unitLabel(state.unit)}`;
    document.getElementById("rangeValue").textContent =
      `±${formatNumber(state.range, 0)} ${state.unit}`;

    const result = calculateCandidates(state.baseQuantity, state.unit, state.basePriceYen, state.range);
    const effectiveText = `実際の範囲：${formatNumber(result.effective.lower, 6)} ${state.unit} 〜 ${formatNumber(result.effective.upper, 6)} ${state.unit}`;
    document.getElementById("effectiveRange").textContent = effectiveText;
    document.getElementById("stepLabel").textContent =
      `${formatNumber(result.step, 6)} ${state.unit} ごと`;

    candidateList.replaceChildren();
    const fragment = document.createDocumentFragment();
    result.candidates.forEach((candidate) => {
      const row = document.createElement("button");
      row.type = "button";
      row.className = "candidate-row";
      row.dataset.quantity = String(candidate.quantity);
      const isBase = Math.abs(candidate.quantity - state.baseQuantity) < 1e-8;
      if (isBase) row.classList.add("is-base");
      row.innerHTML =
        `<span><span class="row-capacity">${formatNumber(candidate.quantity, 6)} ${state.unit}</span>` +
        `${isBase ? '<span class="row-badge">入力した商品</span>' : '<span class="row-badge">参考価格・同じ単価なら</span>'}</span>` +
        `<span class="row-price"><strong>${formatYen(candidate.roundedPrice)}</strong><span>換算参考価格</span></span>`;
      row.addEventListener("click", () => selectCandidate(candidate.quantity, true));
      fragment.appendChild(row);
    });
    candidateList.appendChild(fragment);
    resultArea.hidden = false;
    inputCard.hidden = true;

    const baseCandidate = result.candidates.reduce((nearest, candidate) =>
      Math.abs(candidate.quantity - state.baseQuantity) < Math.abs(nearest.quantity - state.baseQuantity)
        ? candidate : nearest
    );
    selectCandidate(baseCandidate.quantity, false);
    requestAnimationFrame(() => {
      const baseRow = candidateList.querySelector(".is-base");
      if (baseRow) baseRow.scrollIntoView({ block: "center" });
    });

    candidateList.onscroll = () => {
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      scrollFrame = requestAnimationFrame(() => selectByViewportCenter());
    };
  }

  function selectByViewportCenter() {
    const listRect = candidateList.getBoundingClientRect();
    const centerY = listRect.top + listRect.height / 2;
    let closest = null;
    let closestDistance = Infinity;
    candidateList.querySelectorAll(".candidate-row").forEach((row) => {
      const rect = row.getBoundingClientRect();
      const rowCenter = rect.top + rect.height / 2;
      const distance = Math.abs(rowCenter - centerY);
      if (distance < closestDistance) {
        closestDistance = distance;
        closest = row;
      }
    });
    if (closest) selectCandidate(Number(closest.dataset.quantity), false);
  }

  function selectCandidate(quantity, shouldScroll) {
    if (!state) return;
    const candidate = calculateCandidates(state.baseQuantity, state.unit, state.basePriceYen, state.range)
      .candidates.find((item) => Math.abs(item.quantity - quantity) < 1e-8);
    if (!candidate) return;
    candidateList.querySelectorAll(".candidate-row").forEach((row) => {
      const isSelected = Math.abs(Number(row.dataset.quantity) - quantity) < 1e-8;
      row.setAttribute("aria-pressed", String(isSelected));
    });
    document.getElementById("selectionQuantity").textContent =
      `${formatNumber(quantity, 6)} ${state.unit}`;
    document.getElementById("selectionPrice").textContent = formatYen(candidate.roundedPrice);
    const difference = quantity === state.baseQuantity ? 0 : Math.round(candidate.roundedPrice - state.basePriceYen);
    document.getElementById("selectionDifference").textContent =
      difference === 0 ? "0円" : `${difference > 0 ? "+" : ""}${formatYen(difference)}`;
    if (shouldScroll) {
      const row = Array.from(candidateList.querySelectorAll(".candidate-row"))
        .find((item) => Math.abs(Number(item.dataset.quantity) - quantity) < 1e-8);
      if (row) row.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }

  window.AppLogic = {
    parseJapaneseNumber,
    validateInput,
    calculateUnitPrice,
    calculateCandidates,
    roundYen,
    roundThree
  };
  if (typeof module !== "undefined") module.exports = window.AppLogic;

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
  }
  restoreState();
})();
