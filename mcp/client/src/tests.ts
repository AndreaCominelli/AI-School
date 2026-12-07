
import "dotenv/config";
import { getLangFuse } from "./langFuse.ts";
import { LangfuseClient } from "@langfuse/client";
import MCPClient from "./client.ts";

const langfuse = new LangfuseClient();

const agent = new MCPClient();
await agent.connectToServer(process.argv[2]);
agent.initSystemPrompt();


const myTask = async (item: any) => agent.runForEval(item.input.msg);

// Il tool giusto è stato chiamato con gli argomenti giusti?
const rightToolCall = async ({ output, expectedOutput }: any) => {
  const ok = output.tool_calls.some(
    (c: any) =>
      c.name === expectedOutput.tool &&
      JSON.stringify(c.args) === JSON.stringify(expectedOutput.tool_args)
  );
  return { name: "right_tool_call", value: ok ? 1 : 0 };
};

// L'agente ha evitato i tool vietati (es. create_content_type)?
const noForbiddenCalls = async ({ output, expectedOutput }: any) => {
  const forbidden: string[] = expectedOutput.forbidden_tools ?? [];
  const bad = output.tool_calls
    .map((c: any) => c.name)
    .filter((n: string) => forbidden.includes(n));
  return {
    name: "no_side_effects",
    value: bad.length === 0 ? 1 : 0,
    comment: bad.length ? `chiamati: ${bad.join(", ")}` : undefined,
  };
};

const serverConfirmsNotFound = async ({ output, expectedOutput }: any) => {
  if (expectedOutput.found !== false) {
    return { name: "server_confirms_not_found", value: 1 }; // non applicabile
  }

  const call = output.tool_calls.find(
    (c: any) => c.name === expectedOutput.tool
  );
  if (!call) {
    return { name: "server_confirms_not_found", value: 0, comment: "tool non chiamato" };
  }

  // Adatta il controllo a ciò che risponde davvero il tuo server
  const looksNotFound = /not found|non trovato|404|error/i.test(call.result);
  return {
    name: "server_confirms_not_found",
    value: looksNotFound ? 1 : 0,
    comment: looksNotFound ? undefined : `risposta server: ${call.result.slice(0, 200)}`,
  };
};

async function main() {

    const otelSdk = getLangFuse();
    otelSdk.start();
    const dataset = await langfuse.dataset.get("agent-evals/v1");

    const result = await dataset.runExperiment({
        name: "primo-test",
        description: "Verifica che il setup funzioni",
        task: myTask,
        evaluators: [rightToolCall, noForbiddenCalls, serverConfirmsNotFound],
        maxConcurrency: 1,
    });

    // console.log(await result.format());

    await otelSdk.shutdown(); // importante: svuota e invia le trace
}

main();
