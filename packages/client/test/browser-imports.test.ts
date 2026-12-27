import { expect, test } from "bun:test";
import { join } from "node:path";

/**
 * The providers' index holds server code (`node:async_hooks`): a value imported from it builds, then fails to load in the
 * browser and takes down every page that needs the file. The apps import its subpaths.
 */
test("no app code imports a value from the providers' index", async () => {
  const root = join(import.meta.dir, "../../..");
  const found: string[] = [];
  for (const folder of [
    "packages/client/src",
    "packages/ui/src",
    "apps/web/src",
    "apps/mobile/src",
    "apps/desktop/src",
  ]) {
    for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(join(root, folder))) {
      const source = await Bun.file(join(root, folder, file)).text();
      if (/^(?:import|export)(?!\s+type\b)[^;]*?from "@contobot\/providers";/m.test(source)) {
        found.push(`${folder}/${file}`);
      }
    }
  }
  expect(found).toEqual([]);
});
