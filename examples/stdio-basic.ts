import { z } from "zod";

import { buildServer, defineTool, ok, runStdio } from "../src/index.js";

const echo = defineTool<{ message: string }>({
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

runStdio(() => buildServer({ name: "stdio-basic", version: "0.1.0", tools: [echo] }), {
  name: "stdio-basic",
});
