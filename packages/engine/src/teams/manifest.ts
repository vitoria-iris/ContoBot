import { deflateSync } from "node:zlib";

export interface TeamsManifestInput {
  /** Stable GUID for the Teams app package (`manifest.json` `id`, matched as `externalId` in Graph). */
  externalId: string;
  /** Entra ID application (client) ID of this agent's bot. */
  botAppId: string;
  /** Agent display name from the platform. */
  agentName: string;
  /** Agent role / description from the platform. */
  agentRole?: string | null;
  /** Agent accent hex color (`#rrggbb`). */
  accentColor?: string | null;
  /** Semver version (`1.0.0`, incremented on name/photo sync). */
  version: string;
  /** ContoBot public URL (used for developer info and validDomains). */
  publicUrl: string;
  /** Optional raw PNG bytes of the agent's platform photo for `color.png`. */
  photoPngBytes?: Uint8Array | null;
}

/**
 * What a bot may read, and only in the teams and chats its app was added to: whoever adds it there consents to it, and
 * Microsoft refuses it anywhere else. With them Teams also sends the bot every message of those places: the ones not
 * for it are dropped unread (`isActivityAddressedToBot`).
 */
export const TEAMS_RSC_PERMISSIONS = [
  "ChannelSettings.Read.Group",
  "ChannelMessage.Read.Group",
  "ChatMessage.Read.Chat",
] as const;

/** Increments the patch component of a semver string (`1.0.0` -> `1.0.1`). */
export function bumpManifestVersion(version: string): string {
  const parts = version.split(".").map((n) => Number.parseInt(n, 10));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) return "1.0.1";
  return `${parts[0]}.${parts[1]}.${(parts[2] ?? 0) + 1}`;
}

/** Builds a Teams App Manifest v1.17 JSON object reflecting the agent's platform identity. */
export function buildTeamsManifest(input: TeamsManifestInput): Record<string, unknown> {
  const shortName = input.agentName.trim().slice(0, 30) || "ContoBot Agent";
  const fullName = input.agentName.trim().slice(0, 100) || shortName;
  const shortDesc = (input.agentRole?.trim() || `${shortName} on ContoBot`).slice(0, 80);
  const fullDesc = (
    input.agentRole?.trim()
      ? `${fullName} — ${input.agentRole.trim()}. Connected through ContoBot.`
      : `${fullName}, an AI teammate powered by ContoBot.`
  ).slice(0, 4000);
  const accent = /^#[0-9a-f]{6}$/i.test(input.accentColor ?? "") ? (input.accentColor as string) : "#4F6BED";
  let host = "localhost";
  let origin = "https://contobot.local";
  try {
    const parsed = new URL(input.publicUrl);
    host = parsed.hostname;
    origin = parsed.origin;
  } catch {
    // Keep safe defaults for tests/offline configs.
  }

  return {
    $schema: "https://developer.microsoft.com/en-us/json-schemas/teams/v1.17/MicrosoftTeams.schema.json",
    manifestVersion: "1.17",
    version: input.version,
    id: input.externalId,
    developer: {
      name: "ContoBot",
      websiteUrl: origin,
      privacyUrl: `${origin}/privacy`,
      termsOfUseUrl: `${origin}/terms`,
    },
    icons: {
      color: "color.png",
      outline: "outline.png",
    },
    name: {
      short: shortName,
      full: fullName,
    },
    description: {
      short: shortDesc,
      full: fullDesc,
    },
    accentColor: accent,
    bots: [
      {
        botId: input.botAppId,
        scopes: ["personal", "team", "groupChat"],
        supportsFiles: false,
        isNotificationOnly: false,
      },
    ],
    permissions: ["identity", "messageTeamMembers"],
    webApplicationInfo: { id: input.botAppId, resource: origin },
    authorization: {
      permissions: {
        resourceSpecific: TEAMS_RSC_PERMISSIONS.map((name) => ({ name, type: "Application" })),
      },
    },
    validDomains: [host],
  };
}

/** Checks PNG magic bytes (`89 50 4E 47 0D 0A 1A 0A`). */
function isPng(bytes: Uint8Array | null | undefined): bytes is Uint8Array {
  return (
    Boolean(bytes) &&
    (bytes?.length ?? 0) >= 8 &&
    bytes?.[0] === 0x89 &&
    bytes?.[1] === 0x50 &&
    bytes?.[2] === 0x4e &&
    bytes?.[3] === 0x47
  );
}

/** CRC32 table for PNG chunks and ZIP entries. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    c = (CRC_TABLE[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])), 0);
  return Buffer.concat([len, typeBytes, data, crcBuf]);
}

/** Generates a valid solid-color RGBA PNG of `width` x `height` pixels (zero external image dependencies). */
export function createSolidPng(width: number, height: number, hexColor: string, alpha = 255): Buffer {
  const clean = /^#?([0-9a-f]{6})$/i.exec(hexColor)?.[1] ?? "4F6BED";
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);

  const stride = 1 + width * 4;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < width; x++) {
      const px = rowStart + 1 + x * 4;
      raw[px] = r;
      raw[px + 1] = g;
      raw[px + 2] = b;
      raw[px + 3] = alpha;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/** Creates an uncompressed (STORE) PKZIP archive from `{ name, data }` entries. */
export function buildZipBuffer(entries: Array<{ name: string; data: Uint8Array }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = Buffer.from(entry.name, "utf8");
    const data = Buffer.from(entry.data);
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // local file header signature
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0, 6); // flags
    local.writeUInt16LE(0, 8); // compression method: store
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0, 12); // mod date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    local.writeUInt16LE(0, 28);

    localParts.push(local, nameBytes, data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // central dir signature
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0, 8); // flags
    central.writeUInt16LE(0, 10); // compression: store
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);

    centralParts.push(central, nameBytes);
    offset += local.length + nameBytes.length + data.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/** Builds the complete Teams app package ZIP (`manifest.json`, `color.png`, `outline.png`). */
export function buildTeamsAppPackageZip(input: TeamsManifestInput): Buffer {
  const manifest = buildTeamsManifest(input);
  const manifestBytes = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
  const accent = /^#[0-9a-f]{6}$/i.test(input.accentColor ?? "") ? (input.accentColor as string) : "#4F6BED";
  const colorPng = isPng(input.photoPngBytes)
    ? Buffer.from(input.photoPngBytes)
    : createSolidPng(192, 192, accent, 255);
  const outlinePng = createSolidPng(32, 32, "#FFFFFF", 255);
  return buildZipBuffer([
    { name: "manifest.json", data: manifestBytes },
    { name: "color.png", data: colorPng },
    { name: "outline.png", data: outlinePng },
  ]);
}
