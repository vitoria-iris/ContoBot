import { expect, test } from "bun:test";
import { pathOf } from "../src/http/path-ids";

test("an id in the address counts as the same id in capitals, and percent-encoded", () => {
  const id = "0f8a3c1e-9b2d-4e7a-8c5f-1a2b3c4d5e6f";
  const at = (written: string) => pathOf(new Request(`http://x/api/app/organizations/${written}/accent`));
  expect(at(id.toUpperCase())).toBe(`/api/app/organizations/${id}/accent`);
  expect(at(id.replaceAll("a", "%41"))).toBe(`/api/app/organizations/${id}/accent`);
  expect(pathOf(new Request("http://x/invite/AbC"))).toBe("/invite/AbC");
});
