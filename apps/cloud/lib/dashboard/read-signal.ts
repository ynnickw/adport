// Keep lifecycle cancellation separate so timeout errors reach the existing
// retry UI while navigation and superseded requests stay silent.
export function dashboardReadSignal(lifecycle?: AbortSignal, timeout = 10_000) {
  const deadline = AbortSignal.timeout(timeout);
  return lifecycle ? AbortSignal.any([lifecycle, deadline]) : deadline;
}
