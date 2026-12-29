import { describe, it, expect, afterEach, vi } from "vitest";
import {
  buildRefundApprovedEmail,
  buildRefundDeclinedEmail,
  buildRefundRequestEmail,
  refundRequestPendingMessage,
} from "./refund-messages.server";

const addressee = {
  learner: { name: "Sam", email: "sam@example.com" },
  course: { title: "Test Course" },
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("refundRequestPendingMessage", () => {
  it("tells the learner access is paused and gives the support contact", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");

    const message = refundRequestPendingMessage();

    expect(message).toContain("access is paused");
    expect(message).toContain("help@cadence.example");
  });
});

describe("buildRefundRequestEmail", () => {
  it("confirms the request with the Refundable Amount and the support contact", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");

    const email = buildRefundRequestEmail({
      ...addressee,
      refundableAmount: 4900,
    });

    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe("Refund requested — Test Course");
    expect(email.body).toContain("Hi Sam,");
    expect(email.body).toContain("$49.00");
    expect(email.body).toContain("help@cadence.example");
  });
});

describe("buildRefundDeclinedEmail", () => {
  it("gives the learner the Admin's note and the support contact", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");

    const email = buildRefundDeclinedEmail({
      ...addressee,
      note: "Withdrawn at your request.",
    });

    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe("Refund request declined — Test Course");
    expect(email.body).toContain("Withdrawn at your request.");
    expect(email.body).toContain("help@cadence.example");
  });
});

describe("buildRefundApprovedEmail", () => {
  it("confirms the Refund to the learner and gives the support contact", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");

    const email = buildRefundApprovedEmail({
      ...addressee,
      amountRefunded: 4900,
    });

    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe("Refund approved — Test Course");
    expect(email.body).toContain("$49.00");
    expect(email.body).toContain("help@cadence.example");
  });
});
