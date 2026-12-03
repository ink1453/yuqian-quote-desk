(function () {
  "use strict";

  const STORAGE_KEY = "fresh-quote-state-v2";
  const LEGACY_STORAGE_KEY = "fresh-quote-state-v1";
  const DEFAULT_FEES = {
    warehouse: "1",
    business: "1",
    headquarters: "1",
    logistics: "1",
    contract: "4",
    tax: "1",
    promotion: "1",
    penalty: "1"
  };
  const DEFAULT_STATE = {
    productName: "",
    boxPrice: "",
    boxWeightKg: "",
    finishedWeightKg: "",
    weeklyQuote: "",
    clientPrice: "",
    overRate: "10",
    lossRate: "10",
    materials: "0.50",
    processing: "0.20",
    fees: { ...DEFAULT_FEES }
  };
  const RATE_LIMITS = {
    overRate: { min: 0, max: 50, label: "溢秤率" },
    lossRate: { min: 0, max: 50, label: "损耗率" }
  };

  const state = loadState();
  const fieldInputs = Array.from(document.querySelectorAll("[data-field]"));
  const feeInputs = Array.from(document.querySelectorAll("[data-fee]"));
  const rateValueInputs = Array.from(document.querySelectorAll("[data-rate-value]"));
  const rateSliders = Array.from(document.querySelectorAll("[data-rate-slider]"));
  const form = document.getElementById("quote-form");
  const fullCost = document.getElementById("full-cost");
  const marginValue = document.getElementById("margin-value");
  const pricingMargin = document.getElementById("pricing-margin");
  const feeTotal = document.getElementById("fee-total");
  const validationMessage = document.getElementById("validation-message");
  const copyButton = document.getElementById("copy-button");
  const toast = document.getElementById("toast");
  let toastTimer = null;
  let latestResult = null;

  function loadState() {
    const next = {
      ...DEFAULT_STATE,
      fees: { ...DEFAULT_FEES }
    };
    try {
      const legacy = !localStorage.getItem(STORAGE_KEY);
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY) || "null");
      if (!saved || typeof saved !== "object") return next;
      for (const key of Object.keys(DEFAULT_STATE)) {
        if (key !== "fees" && typeof saved[key] === "string") next[key] = saved[key];
      }
      if (legacy) {
        for (const [oldKey, newKey] of [["boxWeightG", "boxWeightKg"], ["finishedWeightG", "finishedWeightKg"]]) {
          const raw = saved[oldKey];
          if (next[newKey] === "" && typeof raw === "string" && /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(raw.trim())) {
            next[newKey] = String(Number(raw) / 1000);
          }
        }
      }
      if (saved.fees && typeof saved.fees === "object") {
        for (const key of Object.keys(DEFAULT_FEES)) {
          if (typeof saved.fees[key] === "string") next.fees[key] = saved.fees[key];
        }
      }
    } catch (error) {
      return next;
    }
    return next;
  }

  function persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (error) {
      showToast("本机存储不可用，本次参数仍可计算");
    }
  }

  function hydrateControls() {
    for (const input of fieldInputs) {
      input.value = state[input.dataset.field];
    }
    for (const input of feeInputs) {
      input.value = state.fees[input.dataset.fee];
    }
    for (const input of rateValueInputs) {
      input.value = state[input.dataset.rateValue];
    }
    for (const slider of rateSliders) {
      slider.value = getSliderValue(slider.dataset.rateSlider);
    }
  }

  function getSliderValue(key) {
    const slider = rateSliders.find((item) => item.dataset.rateSlider === key);
    const number = Number(state[key]);
    if (!slider || state[key].trim() === "" || !Number.isFinite(number)) return slider ? slider.min : "0";
    return String(Math.min(RATE_LIMITS[key].max, Math.max(RATE_LIMITS[key].min, number)));
  }

  function updateSlider(slider, key) {
    const number = Number(state[key]);
    const min = Number(slider.min);
    const max = Number(slider.max);
    const visualValue = state[key].trim() === "" || !Number.isFinite(number)
      ? min
      : Math.min(max, Math.max(min, number));
    slider.value = String(visualValue);
    const progress = (visualValue - min) / (max - min) * 100;
    slider.style.setProperty("--progress", `${progress}%`);
    slider.setAttribute("aria-valuetext", `${state[key] || "0"}%`);
  }

  function normalizeNumber(value) {
    const trimmed = value.trim();
    if (trimmed === "") return "";
    return /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed) ? String(Number(trimmed)) : value;
  }

  function toCalcInput() {
    return {
      productName: state.productName,
      boxPrice: state.boxPrice,
      boxWeightKg: state.boxWeightKg,
      finishedWeightKg: state.finishedWeightKg,
      weeklyQuote: state.weeklyQuote,
      clientPrice: state.clientPrice,
      overRate: state.overRate,
      lossRate: state.lossRate,
      materials: state.materials,
      processing: state.processing,
      fees: { ...state.fees }
    };
  }

  function validateRateRanges(result) {
    for (const input of rateValueInputs) {
      const key = input.dataset.rateValue;
      const raw = state[key];
      if (raw.trim() === "") continue;
      const value = Number(raw);
      const limit = RATE_LIMITS[key];
      if (!Number.isFinite(value) || value < limit.min || value > limit.max) {
        result.errors[key] = `${limit.label}范围为 ${limit.min}%–${limit.max}%`;
        result.values.nakedCost = null;
        result.values.overCost = null;
        result.values.lossCost = null;
        result.values.directCost = null;
        result.values.fullCost = null;
        result.values.margin = null;
        result.values.pricingMargin = null;
      }
    }
    result.messages = Object.values(result.errors);
    return result;
  }

  function formatMoney(value, digits) {
    if (value === null || !Number.isFinite(value)) return "—";
    return value.toLocaleString("zh-CN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    });
  }

  function formatPercent(value, digits) {
    if (value === null || !Number.isFinite(value)) return "—";
    return `${value.toLocaleString("zh-CN", {
      minimumFractionDigits: digits,
      maximumFractionDigits: digits
    })}%`;
  }

  function render() {
    latestResult = validateRateRanges(window.FreshQuoteCalc.calculate(toCalcInput()));
    const values = latestResult.values;
    const coreEmpty = !state.boxPrice && !state.boxWeightKg && !state.finishedWeightKg;

    fullCost.textContent = formatMoney(values.fullCost, 2);
    marginValue.textContent = values.margin === null ? "—" : formatPercent(values.margin * 100, 2);
    marginValue.classList.toggle("is-negative", values.margin !== null && values.margin < 0);
    pricingMargin.textContent = values.pricingMargin === null ? "—" : formatPercent(values.pricingMargin * 100, 2);
    pricingMargin.classList.toggle("is-negative", values.pricingMargin !== null && values.pricingMargin < 0);

    const feeTotalText = values.feeRate === null ? "—" : formatPercent(values.feeRate * 100, 2);
    feeTotal.textContent = feeTotalText;

    for (const slider of rateSliders) updateSlider(slider, slider.dataset.rateSlider);

    const invalidFields = coreEmpty ? new Set() : new Set(Object.keys(latestResult.errors));
    for (const input of fieldInputs) {
      input.setAttribute("aria-invalid", String(invalidFields.has(input.dataset.field)));
    }
    for (const input of feeInputs) {
      input.setAttribute("aria-invalid", String(invalidFields.has(input.dataset.fee)));
    }
    for (const input of rateValueInputs) {
      input.setAttribute("aria-invalid", String(invalidFields.has(input.dataset.rateValue)));
    }

    validationMessage.classList.toggle("is-error", !coreEmpty && latestResult.messages.length > 0);
    if (coreEmpty) {
      validationMessage.textContent = "填写原箱与成品信息后自动计算";
    } else if (latestResult.messages.length > 0) {
      validationMessage.textContent = latestResult.messages[0];
    } else if (values.margin === null && values.pricingMargin === null) {
      validationMessage.textContent = "成本已计算，填写本周报价或甲方定价后显示毛利率";
    } else {
      validationMessage.textContent = "计算完成";
    }
  }

  function fillRoundedRect(context, x, y, width, height, radius, color) {
    context.beginPath();
    context.moveTo(x + radius, y);
    context.arcTo(x + width, y, x + width, y + height, radius);
    context.arcTo(x + width, y + height, x, y + height, radius);
    context.arcTo(x, y + height, x, y, radius);
    context.arcTo(x, y, x + width, y, radius);
    context.closePath();
    context.fillStyle = color;
    context.fill();
  }

  function ellipsize(context, text, maxWidth) {
    if (context.measureText(text).width <= maxWidth) return text;
    let value = text;
    while (value.length > 1 && context.measureText(`${value}…`).width > maxWidth) {
      value = value.slice(0, -1);
    }
    return `${value}…`;
  }

  function fitFontSize(context, text, maxWidth, startSize, minSize) {
    let size = startSize;
    while (size > minSize) {
      context.font = `700 ${size}px ui-monospace, "SFMono-Regular", Menlo, monospace`;
      if (context.measureText(text).width <= maxWidth) break;
      size -= 2;
    }
    return size;
  }

  async function createShareCard(result) {
    const values = result.values;
    const canvas = document.createElement("canvas");
    canvas.width = 1080;
    canvas.height = 1080;
    const context = canvas.getContext("2d");
    const numericFont = 'ui-monospace, "SFMono-Regular", Menlo, monospace';
    const textFont = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

    context.fillStyle = "#f2f4ef";
    context.fillRect(0, 0, 1080, 1080);
    fillRoundedRect(context, 54, 54, 972, 972, 48, "#ffffff");

    const logo = new Image();
    logo.src = "./icons/brand-logo.png";
    try {
      await logo.decode();
      context.drawImage(logo, 108, 108, 78, 78);
    } catch (error) {
      fillRoundedRect(context, 108, 108, 78, 78, 20, "#e8f2e9");
    }

    context.textBaseline = "middle";
    context.fillStyle = "#203128";
    context.font = `750 46px ${textFont}`;
    context.fillText("快速报价", 214, 140);
    context.fillStyle = "#778279";
    context.font = `400 24px ${textFont}`;
    context.fillText("生鲜成本 · 本地计算", 214, 182);

    context.fillStyle = "#778279";
    context.font = `500 24px ${textFont}`;
    context.fillText("商品名称", 108, 274);
    context.fillStyle = "#203128";
    context.font = `650 40px ${textFont}`;
    context.fillText(ellipsize(context, state.productName.trim() || "未命名商品", 864), 108, 326);

    context.strokeStyle = "#e5eae1";
    context.lineWidth = 2;
    context.beginPath();
    context.moveTo(108, 382);
    context.lineTo(972, 382);
    context.stroke();

    context.fillStyle = "#778279";
    context.font = `500 25px ${textFont}`;
    context.fillText("成品完全成本", 108, 448);

    const costText = values.fullCost === null ? "—" : `¥${formatMoney(values.fullCost, 2)}`;
    const costSize = fitFontSize(context, costText, 864, 84, 48);
    context.fillStyle = "#1f5a43";
    context.font = `700 ${costSize}px ${numericFont}`;
    context.fillText(costText, 108, 532);

    context.strokeStyle = "#e5eae1";
    context.beginPath();
    context.moveTo(108, 610);
    context.lineTo(972, 610);
    context.stroke();

    context.fillStyle = "#778279";
    context.font = `500 25px ${textFont}`;
    context.fillText("本周报价", 108, 684);
    context.fillText("甲方定价", 586, 684);

    const weeklyText = result.errors.weeklyQuote || state.weeklyQuote.trim() === "" ? "—" : `¥${formatMoney(Number(state.weeklyQuote), 2)}`;
    const clientText = result.errors.clientPrice || state.clientPrice.trim() === "" ? "—" : `¥${formatMoney(Number(state.clientPrice), 2)}`;
    const weeklySize = fitFontSize(context, weeklyText, 386, 58, 36);
    const clientSize = fitFontSize(context, clientText, 386, 58, 36);
    context.fillStyle = "#1f5a43";
    context.font = `700 ${weeklySize}px ${numericFont}`;
    context.fillText(weeklyText, 108, 758);
    context.font = `700 ${clientSize}px ${numericFont}`;
    context.fillText(clientText, 586, 758);

    context.fillStyle = "#778279";
    context.font = `400 24px ${textFont}`;
    context.fillText("实际毛利率", 108, 846);
    context.fillText("定价毛利率", 586, 846);
    context.font = `700 34px ${numericFont}`;
    context.fillStyle = values.margin !== null && values.margin < 0 ? "#b84f45" : "#2f7657";
    context.fillText(values.margin === null ? "—" : formatPercent(values.margin * 100, 2), 326, 846);
    context.fillStyle = values.pricingMargin !== null && values.pricingMargin < 0 ? "#b84f45" : "#2f7657";
    context.fillText(values.pricingMargin === null ? "—" : formatPercent(values.pricingMargin * 100, 2), 804, 846);

    context.fillStyle = "#929c93";
    context.font = `400 21px ${textFont}`;
    context.fillText("采购价格仅在本机计算与保存，不上传。", 108, 952);

    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error("screenshot failed")), "image/png");
    });
  }

  async function copyImage(blob) {
    if (!navigator.clipboard || !window.ClipboardItem || !window.isSecureContext) return false;
    try {
      await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
      return true;
    } catch (error) {
      return false;
    }
  }

  function downloadImage(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function showToast(message) {
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add("is-visible");
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 1800);
  }

  form.addEventListener("submit", (event) => event.preventDefault());

  for (const input of fieldInputs) {
    input.addEventListener("input", () => {
      state[input.dataset.field] = input.value;
      persist();
      render();
    });
    input.addEventListener("blur", () => {
      if (input.dataset.field !== "productName") input.value = normalizeNumber(input.value);
      state[input.dataset.field] = input.value;
      persist();
      render();
    });
  }

  for (const input of feeInputs) {
    input.addEventListener("input", () => {
      state.fees[input.dataset.fee] = input.value;
      persist();
      render();
    });
    input.addEventListener("blur", () => {
      input.value = normalizeNumber(input.value);
      state.fees[input.dataset.fee] = input.value;
      persist();
      render();
    });
  }

  for (const input of rateValueInputs) {
    input.addEventListener("focus", () => input.select());
    input.addEventListener("input", () => {
      const key = input.dataset.rateValue;
      state[key] = input.value;
      const slider = rateSliders.find((item) => item.dataset.rateSlider === key);
      if (slider) updateSlider(slider, key);
      persist();
      render();
    });
    input.addEventListener("blur", () => {
      const key = input.dataset.rateValue;
      state[key] = normalizeNumber(input.value);
      input.value = state[key];
      persist();
      render();
    });
  }

  for (const slider of rateSliders) {
    slider.addEventListener("input", () => {
      const key = slider.dataset.rateSlider;
      const valueInput = rateValueInputs.find((item) => item.dataset.rateValue === key);
      state[key] = slider.value;
      if (valueInput) valueInput.value = slider.value;
      updateSlider(slider, key);
      persist();
      render();
    });
  }

  copyButton.addEventListener("click", async () => {
    if (!latestResult || latestResult.values.fullCost === null) {
      showToast(latestResult?.messages[0] || "请先补全有效参数");
      return;
    }
    try {
      const blob = await createShareCard(latestResult);
      const copied = await copyImage(blob);
      if (copied) {
        showToast("报价卡截图已复制");
        return;
      }
      const safeName = (state.productName.trim() || "未命名商品").replace(/[\\/:*?"<>|]/g, "-");
      downloadImage(blob, `报价卡-${safeName}.png`);
      showToast("报价卡截图已生成");
    } catch (error) {
      showToast("截图生成失败，请重试");
    }
  });

  hydrateControls();
  render();
  persist();

  if ("serviceWorker" in navigator && /^https?:$/.test(window.location.protocol)) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }
})();
