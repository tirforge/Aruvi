// Same generationHelpers patch as pageton/telegram-tools' vite config:
// accept Uint8Array where GramJS checks `instanceof Buffer`, which is not
// always true for bytes produced by browser-side polyfills.
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (name === "generationHelpers.js") {
      let code = readFileSync(p, "utf8");
      if (code.includes("Bytes or str expected") && code.includes("if (!(data instanceof Buffer)) {")) {
        code = code.replace(
          "if (!(data instanceof Buffer)) {",
          "if (!(data instanceof Buffer) && !(data instanceof Uint8Array)) {"
        );
        writeFileSync(p, code);
        console.log("patched", p);
      }
    }
  }
}
walk("node_modules/telegram");
