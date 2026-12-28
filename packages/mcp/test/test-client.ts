import { Client } from '@modelcontextprotocol/client';
import { CfWorkerJsonSchemaValidator } from '@modelcontextprotocol/client/validators/cf-worker';

const validator = new CfWorkerJsonSchemaValidator();

/** An SDK client that checks every structured result against the tool's output schema by reading the schema.
 * The SDK default compiles it instead, which takes about half a second for each tool that a new client calls.
 * server, provider-surface and protocol-versions tests keep that default, because real hosts use it. */
export function testClient(name: string): Client {
  return new Client({ name, version: '1' }, { jsonSchemaValidator: { getValidator: <T>(schema: Parameters<typeof validator.getValidator>[0]) => {
    const check = validator.getValidator<T>(schema);
    // The in-memory transport keeps undefined fields. JSON drops them on a real connection.
    return input => check(JSON.parse(JSON.stringify(input)));
  } } });
}
