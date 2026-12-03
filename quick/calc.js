(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.FreshQuoteCalc = api;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  const feeKeys = ["warehouse", "business", "headquarters", "logistics", "contract", "tax", "promotion", "penalty"];

  function readNumber(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed === "") return null;
      if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
      return Number(trimmed);
    }
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
  }

  function calculate(input) {
    const source = input || {};
    const errors = {};
    const boxPrice = readNumber(source.boxPrice);
    const boxWeightKg = readNumber(source.boxWeightKg);
    const finishedWeightKg = readNumber(source.finishedWeightKg);
    const overRate = readNumber(source.overRate);
    const lossRate = readNumber(source.lossRate);
    const materials = readNumber(source.materials);
    const processing = readNumber(source.processing);
    const weeklyQuote = readNumber(source.weeklyQuote);
    const weeklyRaw = source.weeklyQuote;
    const weeklyFilled = weeklyRaw !== null && weeklyRaw !== undefined && String(weeklyRaw).trim() !== "";
    const clientPrice = readNumber(source.clientPrice);
    const clientRaw = source.clientPrice;
    const clientFilled = clientRaw !== null && clientRaw !== undefined && String(clientRaw).trim() !== "";
    const fees = source.fees || {};

    if (boxPrice === null) errors.boxPrice = "请填写有效的原箱价格";
    else if (boxPrice < 0) errors.boxPrice = "原箱价格不能小于 0";

    if (boxWeightKg === null) errors.boxWeightKg = "请填写有效的原箱重量";
    else if (boxWeightKg <= 0) errors.boxWeightKg = "原箱重量须大于 0";

    if (finishedWeightKg === null) errors.finishedWeightKg = "请填写有效的成品规格";
    else if (finishedWeightKg < 0) errors.finishedWeightKg = "成品规格不能小于 0";

    if (overRate === null) errors.overRate = "请填写有效的溢秤率";
    else if (overRate < 0 || overRate >= 100) errors.overRate = "溢秤率须在 0% 至 100% 之间";

    if (lossRate === null) errors.lossRate = "请填写有效的损耗率";
    else if (lossRate < 0 || lossRate >= 100) errors.lossRate = "损耗率须在 0% 至 100% 之间";

    if (materials === null) errors.materials = "请填写有效的物料辅料";
    else if (materials < 0) errors.materials = "物料辅料不能小于 0";

    if (processing === null) errors.processing = "请填写有效的仓加工费";
    else if (processing < 0) errors.processing = "仓加工费不能小于 0";

    const feeValues = {};
    for (const key of feeKeys) {
      const value = readNumber(fees[key]);
      feeValues[key] = value;
      if (value === null) errors[key] = "请填写有效的渠道费率";
      else if (value < 0 || value > 100) errors[key] = "渠道费率须在 0% 至 100% 之间";
    }

    const feeRate = feeKeys.every((key) => feeValues[key] !== null)
      ? feeKeys.reduce((sum, key) => sum + feeValues[key], 0) / 100
      : null;

    if (feeRate !== null && feeRate >= 1) errors.feeRate = "综合费率须低于 100%";

    if (weeklyFilled && weeklyQuote === null) errors.weeklyQuote = "请填写有效的本周报价";
    else if (weeklyQuote !== null && weeklyQuote <= 0) errors.weeklyQuote = "本周报价须大于 0";

    if (clientFilled && clientPrice === null) errors.clientPrice = "请填写有效的甲方定价";
    else if (clientPrice !== null && clientPrice <= 0) errors.clientPrice = "甲方定价须大于 0";

    const coreKeys = ["boxPrice", "boxWeightKg", "finishedWeightKg", "overRate", "lossRate", "materials", "processing"];
    const coreValid = coreKeys.every((key) => !errors[key]);
    const values = {
      nakedCost: null,
      overCost: null,
      lossCost: null,
      directCost: null,
      feeRate: feeRate !== null && feeRate < 1 ? feeRate : null,
      fullCost: null,
      margin: null,
      pricingMargin: null
    };

    if (coreValid) {
      const overRatio = overRate / 100;
      const lossRatio = lossRate / 100;
      const nakedCost = boxPrice / boxWeightKg * finishedWeightKg;
      const overCost = nakedCost / (1 - overRatio) - nakedCost;
      const lossCost = nakedCost / (1 - lossRatio) - nakedCost;
      const directCost = nakedCost + overCost + lossCost + materials + processing;

      values.nakedCost = nakedCost;
      values.overCost = overCost;
      values.lossCost = lossCost;
      values.directCost = directCost;

      if (values.feeRate !== null) {
        values.fullCost = directCost / (1 - values.feeRate);
        if (weeklyQuote !== null && !errors.weeklyQuote) {
          values.margin = 1 - values.fullCost / weeklyQuote;
        }
        if (clientPrice !== null && !errors.clientPrice) {
          values.pricingMargin = 1 - values.fullCost / clientPrice;
        }
      }
    }

    return {
      values,
      errors,
      messages: Object.values(errors)
    };
  }

  return {
    calculate,
    feeKeys
  };
});
