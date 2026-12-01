#!/usr/bin/env node
import { assembleRuntime, parseStdioCatalogOptions, runStdioServer } from './index.js';

const includeRawTools = process.argv.includes('--raw-api-tools');
const { catalog, dynamicToolsets } = parseStdioCatalogOptions(process.argv.slice(2), process.env);
const runtime = await assembleRuntime({
  includeRawTools,
  catalog,
});
await runStdioServer(runtime, { includeRawTools, catalog, dynamicToolsets, compactOutputSchemas: true });
