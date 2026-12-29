export function digest({
  summary,
  warnings,
  errors,
  resolved_date_range: range,
}) {
  const number = (x) => (Number.isFinite(x) ? x.toFixed(2) : "N/A");
  const failed = [...new Set(errors.map(({ provider }) => provider))].join(", ");
  if (failed && !summary.groups.length)
    throw Error(
      "No spend data. Could not read " +
        failed +
        ". Check the connections in Adport.",
    );
  return [
    range.start + " – " + range.end,
    ...(failed
      ? ["Partial report. Could not read " + failed + ". Check Adport."]
      : !summary.complete || warnings.length
        ? ["Partial report or provider warning. Check Adport before acting."]
        : []),
    ...summary.groups.map(
      ({ currency, metrics: m }, i) =>
        (currency || "Unknown currency · group " + (i + 1)) +
        " " +
        number(m.spend) +
        " spent   ·   ROAS " +
        number(m.roas),
    ),
    ...(!summary.groups.length ? ["No reported spend data."] : []),
  ].join("\n");
}
