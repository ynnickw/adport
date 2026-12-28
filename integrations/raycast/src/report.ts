type Report = {
  summary: {
    complete: boolean;
    groups: {
      currency: string | null;
      metrics: { spend: number | null; roas: number | null };
    }[];
  };
  warnings: unknown[];
  errors: { provider: string }[];
  resolved_date_range: { start: string; end: string };
};

// The user's own date. The API's "today" is the UTC date.
function today() {
  const now = new Date();
  return [now.getFullYear(), now.getMonth() + 1, now.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

async function failure(response: Response) {
  if (response.status === 401 || response.status === 403)
    return "Check the project key and its read access.";
  const { error } =
    response.status < 500 ? await response.json().catch(() => ({})) : {};
  return (
    error ?? "Adport or a connected platform is unavailable. Try again later."
  );
}

/** Today's spend as Markdown. */
export async function spendToday(apiKey: string, signal?: AbortSignal) {
  const date = today();
  const response = await fetch("https://app.adport.dev/api/v1/tools/report", {
    method: "POST",
    redirect: "error",
    signal,
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      date_range: { start: date, end: date },
      level: "account",
      limit: 1000,
      metrics: ["spend", "conversion_value", "roas"],
      continue_on_error: true,
    }),
  }).catch((error) => {
    if (signal?.aborted) throw error;
    throw new Error(
      "Adport is not reachable. Check your internet connection and try again.",
    );
  });
  if (!response.ok) throw new Error(await failure(response));
  const { summary, warnings, errors, resolved_date_range } =
    (await response.json()) as Report;
  const failed = [...new Set(errors.map(({ provider }) => provider))].join(
    ", ",
  );
  if (failed && !summary.groups.length)
    throw new Error(
      `No spend data. Adport could not read ${failed}. Check the connections in Adport.`,
    );
  return [
    "# Today · " + resolved_date_range.start,
    ...(failed
      ? [`Partial report. Adport could not read ${failed}.`]
      : !summary.complete || warnings.length
        ? ["Check Adport for incomplete data or warnings."]
        : []),
    ...summary.groups.map(
      ({ currency, metrics }) =>
        "## " +
        (currency ?? "Unknown currency") +
        "  ·  " +
        (metrics.spend?.toFixed(2) ?? "N/A") +
        " spent  ·  ROAS " +
        (metrics.roas?.toFixed(2) ?? "N/A"),
    ),
    ...(summary.groups.length ? [] : ["No data."]),
  ].join("\n\n");
}
