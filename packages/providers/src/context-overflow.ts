// Provider wording checked against CopilotKit/OpenBot #4666 (v1.4.6, shared/model-retry.json).
const unrelated =
  /rate[ _-]?limit|too many requests|throttl|please wait|request rate is too high|per[ _-]?(second|min|minute|hour|day)\b|\b[tr]pm\b|too many (tools|images)|(?:image|tool)(?:s| schema| description)? (?:size |input )?(?:exceeds?|too large|is too long)|max[ _](?:completion[ _]|output[ _]|new[ _])?tokens\W{0,3}(?:\([\d,]+\) )?(?:must be less than|must not exceed|cannot exceed|exceeds?|is too large)|too many output tokens/i;
const windowSize = /(?:available context size \(|maximum context length is )([\d,]+) tokens/i;
const ollama = /prompt is longer than the context length currently available/i;
const input = [
  windowSize,
  ollama,
  /context[_ ]length[_ ]exceeded|context[_ ]?window[_ ]?exceeded|context window|prompt_too_long|max(imum)? context (length|limit)|max_context_length|max_seq_len|model'?s? context (length|limit)/i,
  /exceeds? (the )?(available |configured )?context (length|limit|size)|(longer|greater) than the context length|configured context size|context length is only|上下文长度/i,
  /(prompt|input) (is )?too long|prompt 超长|prompt exceeds max(imum)? length|prompt token count of [\d,]+ exceeds|prompt tokens \([\d,]+\) exceed|maximum prompt length|maximum (allowed )?input length|range of input length should be|configured input limit/i,
  /too many (input )?tokens|exceeds the maximum number of (input )?tokens|input token count.*exceeds|number of input tokens (has )?exceed|input tokens exceed the configured limit|more than max tokens allowed|exceeded model token limit|reduce the length of the (messages|prompt|input)/i,
  /\b(messages|prompt|input|conversation)\b[a-z ,]{0,60} exceeds? the [\d,]+[ -]character limit|'(messages\[\d+\]\.content|input)': string too long/i,
];
const payload =
  /request too large|request_too_large|payload too large|request entity too large|request body (is )?too large|maximum allowed number of bytes|decoded body exceeds \d+ bytes|request bodies must be at most|request payload size exceeds|request size exceeds the limit of|request exceeds the maximum (allowed )?(size|number of bytes)|exceeds the body size limit|message size \(\d+ bytes\) exceeds/i;

export function contextOverflow(message: string) {
  const words = message.slice(0, 4000);
  if (unrelated.test(words)) return null;
  const bytes = payload.test(words);
  if (bytes && /\b(images?|tools?|files?)\b/i.test(words)) return null;
  if (!bytes && !input.some((pattern) => pattern.test(words))) return null;
  const over = /exceeded max(?:imum)? context length by ([\d,]+) tokens/i.exec(words)?.[1];
  const limit = windowSize.exec(words)?.[1];
  return {
    bytes,
    overTokens: over ? Number(over.replaceAll(",", "")) : undefined,
    small: limit ? Number(limit.replaceAll(",", "")) < 32_000 : ollama.test(words),
  };
}
