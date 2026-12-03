"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculate } = require("../calc.js");

const fees = {
  warehouse: 1,
  business: 1,
  headquarters: 1,
  logistics: 1,
  contract: 4,
  tax: 1,
  promotion: 1,
  penalty: 1
};

function close(actual, expected, tolerance = 1e-10) {
  assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} != ${expected}`);
}

function baseInput(overrides = {}) {
  return {
    boxPrice: 100,
    boxWeightKg: 1,
    finishedWeightKg: 0.5,
    weeklyQuote: 80,
    clientPrice: 90,
    overRate: 10,
    lossRate: 10,
    materials: 0.50,
    processing: 0.20,
    fees: { ...fees },
    ...overrides
  };
}

test("uses the Excel cost chain with separate loss bases", () => {
  const result = calculate(baseInput());
  const naked = 100 / 1 * 0.5;
  const over = naked / (1 - 0.10) - naked;
  const loss = naked / (1 - 0.10) - naked;
  const direct = naked + over + loss + 0.50 + 0.20;
  const full = direct / (1 - 0.11);

  close(result.values.nakedCost, naked);
  close(result.values.overCost, over);
  close(result.values.lossCost, loss);
  close(result.values.directCost, direct);
  close(result.values.feeRate, 0.11);
  close(result.values.fullCost, full);
  close(result.values.margin, 1 - full / 80);
});

test("uses decimal kilogram inputs directly", () => {
  const result = calculate(baseInput({ boxWeightKg: 2.5, finishedWeightKg: 0.25 }));
  const naked = 100 / 2.5 * 0.25;
  const expectedFull = (naked + (naked / 0.90 - naked) * 2 + 0.70) / 0.89;
  close(result.values.nakedCost, 10);
  close(result.values.fullCost, expectedFull);
});

test("keeps zero values distinct from empty values", () => {
  const zero = calculate(baseInput({ boxPrice: 0, overRate: 0, lossRate: 0, materials: 0, processing: 0 }));
  assert.equal(zero.values.nakedCost, 0);
  assert.equal(zero.values.directCost, 0);
  assert.equal(zero.values.fullCost, 0);

  const empty = calculate(baseInput({ boxPrice: "" }));
  assert.equal(empty.values.nakedCost, null);
  assert.equal(empty.values.fullCost, null);
  assert.ok(empty.errors.boxPrice);
});

test("accepts a zero finished specification as Excel does", () => {
  const result = calculate(baseInput({ finishedWeightKg: 0 }));
  assert.equal(result.values.nakedCost, 0);
  assert.equal(result.values.overCost, 0);
  assert.equal(result.values.lossCost, 0);
  close(result.values.directCost, 0.70);
});

test("rejects zero box weight instead of returning infinity", () => {
  const result = calculate(baseInput({ boxWeightKg: 0 }));
  assert.equal(result.values.fullCost, null);
  assert.ok(result.errors.boxWeightKg);
});

test("handles fee totals at and above 100 percent", () => {
  const atLimit = calculate(baseInput({ fees: { ...fees, contract: 93 } }));
  assert.equal(atLimit.values.fullCost, null);
  assert.ok(atLimit.errors.feeRate);

  const aboveLimit = calculate(baseInput({ fees: { ...fees, contract: 94 } }));
  assert.equal(aboveLimit.values.fullCost, null);
  assert.ok(aboveLimit.errors.feeRate);
});

test("keeps a near-100-percent fee total finite", () => {
  const result = calculate(baseInput({ fees: { ...fees, contract: 92.9 } }));
  assert.ok(Number.isFinite(result.values.fullCost));
  close(result.values.feeRate, 0.999);
});

test("leaves margin blank when the weekly quote is missing or zero", () => {
  const missing = calculate(baseInput({ weeklyQuote: "" }));
  assert.ok(Number.isFinite(missing.values.fullCost));
  assert.equal(missing.values.margin, null);
  assert.equal(missing.errors.weeklyQuote, undefined);

  const zero = calculate(baseInput({ weeklyQuote: 0 }));
  assert.equal(zero.values.margin, null);
  assert.ok(zero.errors.weeklyQuote);
});

test("flags an unparseable weekly quote without treating blank as invalid", () => {
  const invalid = calculate(baseInput({ weeklyQuote: "abc" }));
  assert.equal(invalid.values.margin, null);
  assert.ok(invalid.errors.weeklyQuote);

  const hexadecimal = calculate(baseInput({ weeklyQuote: "0x10" }));
  assert.equal(hexadecimal.values.margin, null);
  assert.ok(hexadecimal.errors.weeklyQuote);

  const blank = calculate(baseInput({ weeklyQuote: "" }));
  assert.equal(blank.errors.weeklyQuote, undefined);
});

test("calculates pricing margin from client price", () => {
  const priced = calculate(baseInput({ clientPrice: 90 }));
  close(priced.values.pricingMargin, 1 - priced.values.fullCost / 90);

  const missing = calculate(baseInput({ clientPrice: "" }));
  assert.equal(missing.values.pricingMargin, null);
  assert.equal(missing.errors.clientPrice, undefined);

  const zero = calculate(baseInput({ clientPrice: 0 }));
  assert.equal(zero.values.pricingMargin, null);
  assert.ok(zero.errors.clientPrice);

  const invalid = calculate(baseInput({ clientPrice: "abc" }));
  assert.equal(invalid.values.pricingMargin, null);
  assert.ok(invalid.errors.clientPrice);
});

test("does not silently replace missing channel rates", () => {
  const result = calculate(baseInput({ fees: { ...fees, logistics: "" } }));
  assert.equal(result.values.feeRate, null);
  assert.equal(result.values.fullCost, null);
  assert.ok(result.errors.logistics);
});
