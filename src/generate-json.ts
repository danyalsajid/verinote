// Ask the model for JSON, check its shape, and retry if it's broken.
// Small local models sometimes loop and never close the JSON, or return the wrong shape.

import { config } from "./config.js";
import { generate, type Message } from "./llm.js";

export interface JsonResult<T> {
  value: T;
  attempts: number;
  provider: string;
  model: string;
}

/**
 * @param validate  returns a list of problems (empty = valid). Must not include transcript text.
 */
export async function generateJson<T>(
  messages: Message[],
  schema: object,
  validate: (value: unknown) => string[],
  maxTokens: number = config.generation.maxOutputTokens,
): Promise<JsonResult<T>> {
  const { maxRetries, temperature, retryTemperatureStep } = config.generation;
  let lastProblem = "";

  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    // Slightly higher temperature on retries, to shake the model out of a loop.
    const result = await generate(messages, {
      json: schema,
      maxTokens,
      temperature: temperature + (attempt - 1) * retryTemperatureStep,
      stream: true,
    });
    if (result.truncated) {
      lastProblem = `output hit the ${maxTokens}-token cap`;
      continue;
    }
    let value: unknown;
    try {
      value = JSON.parse(stripCodeFence(result.text));
    } catch {
      lastProblem = "output was not valid JSON";
      continue;
    }
    const problems = validate(value);
    if (problems.length === 0) {
      return { value: value as T, attempts: attempt, provider: result.provider, model: result.model };
    }
    lastProblem = problems.slice(0, 3).join("; ");
  }
  throw new Error(`No valid JSON after ${maxRetries} attempts (last problem: ${lastProblem})`);
}

/** Some models wrap JSON in ```json ... ``` even when asked not to. */
export function stripCodeFence(text: string): string {
  const match = /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(text);
  return match ? match[1] : text.trim();
}
