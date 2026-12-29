import { handleSync } from "./handler.mjs";

Deno.serve((request: Request) => handleSync(request, Deno.env));
