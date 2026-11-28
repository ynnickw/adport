#!/usr/bin/env node
import { assembleRuntime, parseStdioCatalogOptions, runStdioServer } from './index.js';

const includeRawTools = process.argv.includes('--raw-api-tools');
const { catalog, dynamicToolsets } = parseStdioCatalogOptions(process.argv.slice(2), process.env);
const runtime = await assembleRuntime({
  includeMock: process.argv.includes('--demo') ? true : undefined,
  includeRawTools,
  catalog,
});
await runStdioServer(runtime, { includeRawTools, catalog, dynamicToolsets, compactOutputSchemas: true });
