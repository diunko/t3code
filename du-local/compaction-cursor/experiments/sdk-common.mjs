// Shared setup for Cursor SDK probes: loads @cursor/sdk from the repo and makes isolated stores.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { mkdirSync, writeFileSync } from "node:fs";
const repo = "/Users/dimaunk/dvl/pingdotgg/t3code/packages/provider-cursor/";
const require = createRequire(repo);
const cjsEntry = require.resolve("@cursor/sdk");
export const sdk = await import(pathToFileURL(cjsEntry.replace(/dist\/cjs\/index\.js$/, "dist/esm/index.js")).href);
export const MODEL = { id: process.env.PROBE_MODEL ?? "composer-2.5" };
export function workspace(dir) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/notes.txt`, "The secret word is PELICAN.\nLine two of the notes.\n");
  return dir;
}
export async function send(agent, text, mode = "ask") {
  const run = await agent.send(text, { mode });
  const result = await run.wait();
  return { status: result.status, text: (result.result ?? "").slice(0, 240), usage: result.usage };
}
