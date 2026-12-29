import { describe, it, expect, afterEach, vi } from "vitest";
import { getSupportEmail } from "./support.server";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("getSupportEmail", () => {
  it("defaults to the seeded Admin's address in dev", () => {
    vi.stubEnv("SUPPORT_EMAIL", "");
    expect(getSupportEmail()).toBe("alex.rivera@ralph.dev");
  });

  it("uses the configured address when one is set", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");
    expect(getSupportEmail()).toBe("help@cadence.example");
  });
});
