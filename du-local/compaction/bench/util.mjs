import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

/** An error whose message is safe to print: it never quotes a session, a question or an answer. */
export class BenchError extends Error {}
export const sha = (data) => createHash("sha256").update(data).digest("hex");

// JSON.parse quotes the text it fails on, so its own message must not reach the terminal.
export function parseJson(text, what) {
  try { return JSON.parse(text); } catch { throw new BenchError(`${what} is not valid JSON.`); }
}
export const readJson = (file) => parseJson(fs.readFileSync(file, "utf8"), path.basename(file));
export const readJsonl = (file) => fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => parseJson(line, path.basename(file)));

/** A message's text; with `tools`, what tool calls were given too. */
export function textOf(message, tools = false) {
  const content = message.message?.content;
  if (typeof content === "string") return content;
  return (content ?? []).map((b) => (b.type === "text" ? b.text : tools && b.type === "tool_use" ? JSON.stringify(b.input) : "")).join("\n");
}
/** A prompt sent to the agent, as opposed to a tool result. */
export const isPrompt = (m) => m.type === "user" && textOf(m).trim() !== "" &&
  !(Array.isArray(m.message.content) && m.message.content.some((b) => b.type === "tool_result"));
