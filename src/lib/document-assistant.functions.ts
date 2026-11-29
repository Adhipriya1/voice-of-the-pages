import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";

import { getDocumentOnlyInstruction } from "./assistant-prompts";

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

      return { answer };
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