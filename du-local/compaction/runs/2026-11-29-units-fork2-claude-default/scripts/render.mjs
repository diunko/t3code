import { getSessionMessages } from "./sdk.mjs";
import { writeFileSync } from "node:fs";
import { SESSION, DIR, CUT_INDEX } from "./config.mjs";
const msgs = await getSessionMessages(SESSION, { dir: DIR });
const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n…[${s.length - n} more chars]` : s);
const resultText = (c) => typeof c === "string" ? c : Array.isArray(c) ? c.map(b => b.type === "text" ? b.text : `[${b.type}]`).join("\n") : JSON.stringify(c);
let out = [`# Session ${SESSION}\n\nMessages are numbered [i]. The CUT is before [${CUT_INDEX}]: everything before it gets summarized; [${CUT_INDEX}] onward is kept verbatim.\n`];
msgs.forEach((m, i) => {
  if (i === CUT_INDEX) out.push(`\n\n======================== CUT: summary covers everything above; messages below are kept ========================\n`);
  const c = m.message?.content;
  const blocks = typeof c === "string" ? [{ type: "text", text: c }] : c ?? [];
  for (const b of blocks) {
    if (b.type === "text") out.push(`\n[${i}] ${m.type.toUpperCase()}:\n${m.type === "user" ? b.text : clip(b.text, 6000)}`);
    else if (b.type === "tool_use") out.push(`\n[${i}] TOOL CALL ${b.name}: ${clip(JSON.stringify(b.input), 1500)}`);
    else if (b.type === "tool_result") out.push(`\n[${i}] TOOL RESULT${b.is_error ? " (error)" : ""}: ${clip(resultText(b.content), 2500)}`);
  }
});
writeFileSync("session-rendered.md", out.join("\n"));
const s = out.join("\n"); console.log("chars", s.length, "≈tokens", Math.round(s.length / 3.5));
