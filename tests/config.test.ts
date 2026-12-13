import { describe, it, expect } from "vitest";
import { config } from "../src/config.js";

describe("config defaults", () => {
  it("uses safe local defaults", () => {
    expect(config.host).toBe("127.0.0.1");
    expect(config.port).toBe(3000);
    expect(config.aiProvider).toBe("ollama");
    expect(config.embeddingDimensions).toBe(384);
  });
});
