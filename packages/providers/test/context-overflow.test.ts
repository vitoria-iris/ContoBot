import { expect, test } from "bun:test";
import { contextOverflow } from "../src/context-overflow";
import { toolCountRefusal } from "../src/tool-limits";

test("provider input limits, including counts in characters and bytes", () => {
  for (const words of [
    "the prompt is longer than the context length currently available to the model",
    "Prompt exceeds max length",
    "Input exceeds the context limit (1048568 tokens).",
    "Messages, tools and response format exceed the 100,000 character limit.",
    "Invalid 'messages[0].content': string too long",
    "context_length_exceeded",
    "prompt is too long: 215000 tokens > 200000 maximum",
    "request (9000 tokens) exceeds the available context size (4096 tokens)",
    "Input length (45453) exceeds model's maximum context length (32768)",
    "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
    "request payload size exceeds the limit",
  ]) {
    expect(contextOverflow(words), words).not.toBeNull();
    expect(toolCountRefusal({ message: words, status: 400 }, 150)).toBeNull();
  }
  expect(contextOverflow("prompt too long; exceeded max context length by 4,533 tokens")).toEqual({
    small: false,
    bytes: false,
    overTokens: 4533,
  });
});
test("other limits leave the conversation alone", () => {
  for (const words of [
    "Rate limit exceeded: too many tokens",
    "Request too large for tokens per minute",
    "Request too large (TPM)",
    "max_tokens must not exceed the maximum context length",
    "max_output_tokens exceeds context window",
    "Image exceeds the maximum number of tokens",
    "Too many tools",
    "Tool description is too long",
    "Invalid 'tools[0].description': string too long",
    "image too large",
    "Request too large for image input",
  ])
    expect(contextOverflow(words), words).toBeNull();
});
