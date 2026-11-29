import { getSessionMessages } from "./sdk.mjs";
const [sid, dir] = process.argv.slice(2);
const msgs = await getSessionMessages(sid, { dir });
const text = (m) => { const c = m.message?.content; if (typeof c === "string") return c; if (!Array.isArray(c) || c.some(b => b.type === "tool_result")) return null; return c.filter(b => b.type === "text").map(b => b.text).join(" "); };
let ctx = 0;
console.log("chain length", msgs.length);
msgs.forEach((m, i) => {
  const u = m.message?.usage;
  if (m.type === "assistant" && u) ctx = (u.input_tokens||0)+(u.cache_read_input_tokens||0)+(u.cache_creation_input_tokens||0)+(u.output_tokens||0);
  const t = m.type === "user" ? text(m) : null;
  if (t && !t.startsWith("<")) console.log(String(i).padStart(4), m.uuid.slice(0,8), "ctx≈"+ctx, "|", t.slice(0,80).replace(/\n/g," "));
});
console.log("final ctx≈", ctx);
