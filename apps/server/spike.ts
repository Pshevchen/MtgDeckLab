import { query, tool, createSdkMcpServer } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
const hand = tool("get_hand", "Cards in the player's hand", { n: z.number().optional() }, async () => ({ content: [{ type: "text", text: "Sol Ring, Island, Counterspell" }] }), { annotations: { readOnlyHint: true }, alwaysLoad: true } as any);
const env: any = { ...process.env }; delete env.ANTHROPIC_API_KEY;
for await (const m of query({ prompt: "What is in my hand? One short line.", options: { model: "claude-opus-5-5", effort: "low", tools: [], settingSources: [], strictMcpConfig: true, systemPrompt: "You are an MTG assistant.", mcpServers: { mtg: createSdkMcpServer({ name: "mtg", version: "1.0.0", tools: [hand] }) }, allowedTools: ["mcp__mtg__*"], permissionMode: "dontAsk", maxTurns: 4, env } })) {
  const x: any = m;
  if (x.type === "system" && x.subtype === "init") console.log("init tools", x.tools, "key", x.apiKeySource, "model", x.model, "mcp", JSON.stringify(x.mcp_servers));
  else if (x.type === "assistant") console.log("assistant", JSON.stringify(x.message.content.map((b: any) => b.type === "thinking" ? "thinking" : b)));
  else if (x.type === "result") console.log("result", x.subtype, x.result, x.duration_ms);
  else console.log(x.type, x.subtype ?? "");
}
