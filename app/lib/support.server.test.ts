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

  it("fails loudly in production when no address is configured", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUPPORT_EMAIL", "");
    expect(() => getSupportEmail()).toThrow(/SUPPORT_EMAIL/);
  });

  it("uses the configured address in production", () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");
    expect(getSupportEmail()).toBe("help@cadence.example");
  });
});
