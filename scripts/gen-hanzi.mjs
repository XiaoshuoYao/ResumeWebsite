// Regenerates src/data/hanzi.json — stroke-order data for the Chinese characters
// that get "really written" on the home page.
//
//   node scripts/gen-hanzi.mjs 姚晓硕精选项目
//
// Data: hanzi-writer-data (Make Me a Hanzi, derived from Arphic PL KaitiM —
// Arphic Public License). Fetched from jsDelivr so the 9000-file package does
// not need to be installed.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const out = path.join(path.dirname(fileURLToPath(import.meta.url)), "../src/data/hanzi.json");
const existing = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, "utf8")) : {};
const chars = [...new Set([...Object.keys(existing), ...process.argv.slice(2).join("")])].filter(
  (c) => /\p{Script=Han}/u.test(c)
);

const result = {};
for (const ch of chars) {
  if (existing[ch]) {
    result[ch] = existing[ch];
    continue;
  }
  const res = await fetch(
    `https://cdn.jsdelivr.net/npm/hanzi-writer-data@2.0.1/${encodeURIComponent(ch)}.json`
  );
  if (!res.ok) {
    console.warn(`! no stroke data for ${ch} (${res.status}) — it will fall back to plain text`);
    continue;
  }
  const { strokes, medians } = await res.json();
  result[ch] = { strokes, medians };
  console.log(`+ ${ch} (${strokes.length} strokes)`);
}
fs.writeFileSync(out, JSON.stringify(result));
console.log(`wrote ${Object.keys(result).length} characters → src/data/hanzi.json`);
