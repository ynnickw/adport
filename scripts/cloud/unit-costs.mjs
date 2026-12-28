// Allocate one period's verified spend. Do not infer invoices from request samples.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function unitCosts(input) {
  const ratio = (cost, count, factor = 1) => {
    if (cost == null || count == null || count === 0) return null;
    if (!Number.isFinite(cost) || cost < 0 || !Number.isFinite(count) || count < 0) throw new Error('Invalid spend or usage');
    return cost * factor / count;
  };
  return {
    perActiveOrganization: ratio(input.totalSpend, input.activeOrganizations),
    perEnabledAdAccount: ratio(input.totalSpend, input.enabledAdAccounts),
    perThousandMcpRequests: ratio(input.mcpSpend, input.mcpRequests, 1000),
    perScheduledReport: ratio(input.reportSpend, input.reports),
    perProviderRequest: ratio(input.providerSpend, input.providerRequests),
    perStoredGiBMonth: ratio(input.storageSpend, input.gibMonths),
    perProcessedAsset: ratio(input.processingSpend, input.processedAssets),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.table(unitCosts(JSON.parse(readFileSync(0, 'utf8'))));
  } catch {
    console.error('Expected nonnegative spend and usage in a single JSON object.');
    process.exitCode = 2;
  }
}
