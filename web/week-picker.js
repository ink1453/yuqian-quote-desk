const dateKey = (date) => date.toISOString().slice(0, 10);

export function isQuoteDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + "T00:00:00Z");
  return date.getUTCDay() === 3 && dateKey(date) === value;
}

export function quoteDateOfWeek(week) {
  const date = new Date(week + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + 2);
  return dateKey(date);
}
