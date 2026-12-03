// Writes docs/verification-policy.md from the POLICY text in lib/policy-text.ts.
// Run: node scripts/write-policy-doc.mjs
import { readFileSync, writeFileSync } from "node:fs";

const src = readFileSync(new URL("../lib/policy-text.ts", import.meta.url), "utf8");
const match = src.match(/export const POLICY = `([\s\S]*)`;/);
if (!match) throw new Error("POLICY not found in lib/policy-text.ts");
writeFileSync(new URL("../docs/verification-policy.md", import.meta.url), match[1]);
console.log("wrote docs/verification-policy.md");
