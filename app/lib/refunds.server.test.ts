import { describe, it, expect, vi } from "vitest";

vi.mock("~/db", () => ({ db: {} }));

import {
  REFUND_WATCH_LIMIT_SECONDS,
  assessRefundEligibility,
  type RefundEligibilityFacts,
} from "./refunds.server";

const purchasedAt = new Date(2026, 0, 1, 23, 0).toISOString();

const eligibleFacts: RefundEligibilityFacts = {
  purchasedAt,
  amountPaid: 4900,
  hasPendingRefundRequest: false,
  hasBeenRefundedForCourse: false,
  hasClaimedTeamSeat: false,
  watchedSeconds: 0,
  completedLessonCount: 0,
  lessonCount: 10,
};

function on(year: number, month: number, day: number) {
  return new Date(year, month - 1, day, 12, 0);
}

describe("assessRefundEligibility", () => {
  it("offers the full amount paid as the Refundable Amount", () => {
    expect(assessRefundEligibility(eligibleFacts, on(2026, 1, 2))).toEqual({
      eligible: true,
      refundableAmount: 4900,
      lastDayOfRefundWindow: "2026-01-15",
    });
  });

  it("counts the Refund Window in whole calendar days", () => {
    expect(
      assessRefundEligibility(eligibleFacts, new Date(2026, 0, 15, 23, 59))
        .eligible
    ).toBe(true);
    expect(
      assessRefundEligibility(eligibleFacts, on(2026, 1, 16)).eligible
    ).toBe(false);
  });

  it("refuses a second request while one is pending", () => {
    expect(
      assessRefundEligibility(
        { ...eligibleFacts, hasPendingRefundRequest: true },
        on(2026, 1, 2)
      )
    ).toMatchObject({ eligible: false, status: 409 });
  });

  it("refuses a purchase when the learner already had a Refund for this course", () => {
    expect(
      assessRefundEligibility(
        { ...eligibleFacts, hasBeenRefundedForCourse: true },
        on(2026, 1, 2)
      )
    ).toEqual({
      eligible: false,
      reason:
        "You have already had a refund for this course, so this purchase cannot be refunded.",
      status: 403,
    });
  });

  it("refuses a team purchase once any seat is claimed", () => {
    expect(
      assessRefundEligibility(
        { ...eligibleFacts, hasClaimedTeamSeat: true },
        on(2026, 1, 2)
      )
    ).toMatchObject({ eligible: false, status: 403 });
  });

  it("refuses once half of the lessons are completed", () => {
    expect(
      assessRefundEligibility(
        { ...eligibleFacts, completedLessonCount: 5 },
        on(2026, 1, 2)
      ).eligible
    ).toBe(false);
    expect(
      assessRefundEligibility(
        { ...eligibleFacts, completedLessonCount: 4 },
        on(2026, 1, 2)
      ).eligible
    ).toBe(true);
  });

  it("refuses once the watch limit is reached", () => {
    expect(
      assessRefundEligibility(
        { ...eligibleFacts, watchedSeconds: REFUND_WATCH_LIMIT_SECONDS },
        on(2026, 1, 2)
      ).eligible
    ).toBe(false);
  });
});
