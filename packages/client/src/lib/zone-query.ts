/** `?tz=<this device's zone>`, for an address whose file the server names with a day; nothing when it isn't known. */
export function zoneQuery(): string {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tz ? `?${new URLSearchParams({ tz })}` : "";
}
