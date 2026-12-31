import { localDay } from "./team-agenda";

/*
 * The names a workspace's own export is saved under, one rule for every app (docs/adr/0055-imports-and-export.md):
 * the product's name and the day it is where the person is, never UTC's. The server says the same names, from the
 * zone the address carries (`apps/server/src/http/download-day.ts`).
 */

/** The workspace's file: `contobot-2026-10-28.json`. */
export const exportFileName = (now = new Date()) => `contobot-${localDay(now)}.json`;

/** The Drive's files: `contobot-drive-2026-10-28.zip`. */
export const driveExportFileName = (now = new Date()) => `contobot-drive-${localDay(now)}.zip`;
