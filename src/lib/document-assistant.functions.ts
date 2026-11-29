import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { getDocumentOnlyInstruction, getUnavailableAnswer } from "./assistant-prompts";

const historyMessageSchema = z.object({
  role: z.enum(["assistant", "user"]),
  text: z.string(),
});

const questionSchema = z.object({
  documentText: z.string().min(1),
  question: z.string().trim().min(1),
  language: z.enum(["en", "hi", "ta", "te", "ml"]),
  history: z.array(historyMessageSchema),
});

const generatedAnswerSchema = z
  .object({
    answer: z.string().trim(),
    supported: z.boolean(),
    evidence: z.array(z.string().trim().min(1)),
  })
  .strict();

export const askDocumentQuestion = createServerFn({ method: "POST" })
  .inputValidator((input) => questionSchema.parse(input))
  .handler(async ({ data }) => {
    const {
      AuthenticationError,
      ConfigurationError,
      generateResponse,
      PaymentRequiredError,
      RateLimitError,
    } = await import("@lovable.dev/ai-gateway");

    try {
      const response = await generateResponse({
        model: "openai/gpt-6.1-sol",
        instructions: getDocumentOnlyInstruction(data.language),
        input: JSON.stringify({
          documentText: data.documentText,
          conversationHistory: data.history,
          question: data.question,
        }),
        text: {
          format: {
            type: "json_schema",
            name: "document_answer",
            strict: true,
            schema: {
              type: "object",
              properties: {
                answer: { type: "string" },
                supported: { type: "boolean" },
                evidence: { type: "array", items: { type: "string" } },
              },
              required: ["answer", "supported", "evidence"],
              additionalProperties: false,
            },
          },
        },
      });

      const answerParts: string[] = [];
      for (const item of response.output) {
        if (item.type !== "message") continue;
        for (const part of item.content) {
          if (part.type === "output_text") answerParts.push(part.text);
        }
      }

      const answer = answerParts.join("\n").trim();
      if (!answer || response.status === "failed" || response.status === "incomplete") {
        return { error: "no_answer" as const };
      }

      let generated: unknown;
      try {
        generated = JSON.parse(answer);
      } catch {
        return { error: "no_answer" as const };
      }

      const parsed = generatedAnswerSchema.safeParse(generated);
      if (!parsed.success) return { error: "no_answer" as const };
      if (!parsed.data.supported) {
        return { answer: getUnavailableAnswer(data.language) };
      }

      const normalize = (value: string) =>
        value.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase();
      const documentText = normalize(data.documentText);
      const hasVerbatimEvidence =
        parsed.data.evidence.length > 0 &&
        parsed.data.evidence.every((quote) => documentText.includes(normalize(quote)));

      if (!hasVerbatimEvidence) {
        return { answer: getUnavailableAnswer(data.language) };
      }

      return { answer: parsed.data.answer };
    } catch (error) {
      if (error instanceof PaymentRequiredError) {
        return { error: "credits" as const };
      }
      if (error instanceof ConfigurationError || error instanceof AuthenticationError) {
        return { error: "configuration" as const };
      }
      if (error instanceof RateLimitError) {
        return { error: "rate_limit" as const };
      }

      return { error: "unavailable" as const };
    }
  });