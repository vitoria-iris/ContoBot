/** One section for API and computer sessions, including tools available on demand (ADR doug-0241). */
export function fileDeliveryRule(
  tools: readonly { name: string; connectionId?: string | null; scope?: string | null }[],
  computerBrain = false,
) {
  const builtins = tools.filter((t) => !t.connectionId || (t.name === "git_clone" && t.scope === "github:git.read"));
  const names = new Set(builtins.map((t) => t.name));
  const uploads = names.has("upload_file") || names.has("export_file");
  const computer = computerBrain || uploads || names.has("write_file") || names.has("run_code");
  const drive =
    uploads || builtins.some((t) => t.scope === "drive:write" && /^(create_|edit_|update_artifact)/.test(t.name));
  return [
    "# Delivering files",
    computer && "Your computer is temporary. Working files may stay local.",
    drive &&
      "Before finishing, verify each file for the user is saved in ContoBot Drive. Honor requested destinations. Never widen access yourself. Update in place. Save milestones on long jobs as “rascunho” in the title (no expiry). Remove the label when final. Attach final files and name their confirmed locations. Never upload passwords, keys, digital certificates or login files, even in folders.",
    "If blocked, name undelivered files and don't claim completion.",
    (names.has("git_clone") || computerBrain) && "Deliver repository code via Git.",
  ]
    .filter(Boolean)
    .join("\n");
}
