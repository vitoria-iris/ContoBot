import { afterEach, describe, expect, test } from "bun:test";
import { createHttpApi } from "../src/api/http-client";
import { driveExportFileName, exportFileName } from "../src/lib/export-name";

const zone = process.env.TZ;
afterEach(() => {
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
});

describe("the export's file names", () => {
  test("at 22:17 in Brazil the day is still today, though UTC is already on tomorrow", () => {
    process.env.TZ = "America/Sao_Paulo";
    const night = new Date("2026-12-31T01:17:00.000Z");
    expect(night.getHours()).toBe(22);
    expect(exportFileName(night)).toBe("contobot-2026-12-30.json");
    expect(driveExportFileName(night)).toBe("contobot-drive-2026-12-30.zip");
  });

  test("ahead of UTC the day is already tomorrow's there", () => {
    process.env.TZ = "Asia/Tokyo";
    const morning = new Date("2026-12-30T22:00:00.000Z");
    expect(morning.getHours()).toBe(7);
    expect(exportFileName(morning)).toBe("contobot-2026-12-31.json");
    expect(driveExportFileName(morning)).toBe("contobot-drive-2026-12-31.zip");
  });

  test("an address whose file the server names carries this device's zone", () => {
    process.env.TZ = "America/Sao_Paulo";
    const api = createHttpApi();
    const tz = "tz=America%2FSao_Paulo";
    expect(api.imports.exportUrl("o1")).toBe(`/api/app/organizations/o1/export?${tz}`);
    expect(api.imports.driveExportUrl("o1")).toBe(`/api/app/organizations/o1/export/drive?${tz}`);
    expect(api.orgs.peopleUsageCsvUrl("o1")).toBe(`/api/app/organizations/o1/usage/people.csv?${tz}`);
    const since = "2026-12-01T03:00:00.000Z";
    const query = new URL(api.orgs.peopleUsageCsvUrl("o1", { since }), "https://contobot.example.com").searchParams;
    expect([query.get("tz"), query.get("since")]).toEqual(["America/Sao_Paulo", since]);
  });
});
