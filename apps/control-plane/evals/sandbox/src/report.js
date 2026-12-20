/** Totals per category: [{ category, amount }] -> { [category]: total }. */
export function totals(entries) {
  const result = {};
  for (const { category, amount } of entries) result[category] = (result[category] ?? 0) + amount;
  return result;
}
