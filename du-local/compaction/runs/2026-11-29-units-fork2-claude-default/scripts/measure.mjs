import { query } from "./sdk.mjs";
import { DIR, MODEL, CLAUDE } from "./config.mjs";
const [sessionId] = process.argv.slice(2);
let release; const hold = new Promise((r) => (release = r));
async function* idle() { await hold; }
const q = query({ prompt: idle(), options: { resume: sessionId, forkSession: true, persistSession: false,
  model: MODEL, cwd: DIR, settingSources: [], strictMcpConfig: true, mcpServers: {}, pathToClaudeCodeExecutable: CLAUDE } });
const drain = (async () => { for await (const _ of q) {} })().catch(() => {});
try {
  const usage = await Promise.race([q.getContextUsage(), new Promise((_, j) => setTimeout(() => j(new Error("timeout")), 60000))]);
  const pick = Object.fromEntries(Object.entries(usage).filter(([, v]) => typeof v !== "object"));
  console.log(JSON.stringify({ sessionId, ...pick, categories: usage.categories?.map?.((c) => `${c.name}:${c.tokens}`) }, null, 2));
} catch (e) { console.log("measure failed:", e.message); }
release(); q.close(); await drain;
