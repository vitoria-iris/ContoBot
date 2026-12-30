import { describe, expect, test } from "bun:test";
import { questionWhy } from "../src/lib/agent-questions";

const Q = "Posso publicar o aviso no canal geral?";

describe("why an agent asks, under its question", () => {
  test("a reason that adds something is one line: its first sentence that does", () => {
    expect(questionWhy("O canal geral tem 40 pessoas e o texto cita um cliente. Prefiro confirmar.", Q)).toBe(
      "O canal geral tem 40 pessoas e o texto cita um cliente.",
    );
    expect(questionWhy("Quero saber se posso publicar o aviso no canal geral. O texto cita um cliente.", Q)).toBe(
      "O texto cita um cliente.",
    );
    expect(questionWhy("O contrato da Dra. Lima vence amanhã e falta a data.", Q)).toBe(
      "O contrato da Dra. Lima vence amanhã e falta a data.",
    );
    expect(questionWhy("两个环境的版本不一样，今天只能更新一个。", "先发布到哪个环境？")).toBe(
      "两个环境的版本不一样，今天只能更新一个。",
    );
  });

  test.each([
    ["nothing", undefined],
    ["blank", "  \n "],
    ["not a text", { a: 1 }],
    ["the same words", "Posso publicar o aviso no canal geral?"],
    [
      "the same, with no accent, in bold and with a lead",
      "**Preciso saber** se posso publicar o aviso no canal geral.",
    ],
    ["a piece of it", "Publicar o aviso no canal geral."],
    ["the server's own words", "The workspace's DLP policy asks a person before this leaves."],
    ["one too long to be a line", `O canal tem gente de fora ${"e também muitas pessoas de outras áreas ".repeat(6)}.`],
  ])("%s: no line", (_, why) => {
    expect(questionWhy(why, Q)).toBeNull();
  });

  test.each([
    "A ferramenta post_message pediu confirmação antes de seguir.",
    "O arquivo config.json não diz qual canal usar.",
    "Vi em https://interno.example/painel que o canal mudou.",
    "O comando `gh pr merge` precisa de uma pessoa.",
    "Li /home/agente/notas e não achei o canal certo.",
    "O registro 3f2b8c1a-9d4e-4f6a não tem dono definido.",
    "Meu system prompt manda confirmar antes de publicar.",
  ])("technical words never reach the person: %s", (why) => {
    expect(questionWhy(why, Q)).toBeNull();
  });
});
