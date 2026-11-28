import { z } from "zod";

import { buildServer, defineTool, ok, runStdio } from "../src/index.js";

const echo = defineTool({
  name: "echo",
  description: "Echo a message back",
  inputSchema: z.object({ message: z.string().describe("Text to echo") }),
  annotations: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  handler: async ({ message }) => ok({ message }),
});

runStdio(() => buildServer({ name: "stdio-basic", version: "0.2.0", tools: [echo] }), {
  name: "stdio-basic",
});
