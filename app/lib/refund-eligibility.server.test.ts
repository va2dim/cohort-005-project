import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { getRefundEligibility } from "./refunds.server";

let base: ReturnType<typeof seedBaseData>;

function buy(daysAgo: number) {
  const createdAt = new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000);
  return testDb
    .insert(schema.purchases)
    .values({
      userId: base.user.id,
      courseId: base.course.id,
      amountPaid: 4900,
      createdAt: createdAt.toISOString(),
    })
    .returning()
    .get();
}

function resolveRequest(
  purchaseId: number,
  status: schema.RefundRequestStatus
) {
  testDb
    .insert(schema.refundRequests)
    .values({
      purchaseId,
      status,
      reason: "Not what I expected from the course.",
      amountRefunded:
        status === schema.RefundRequestStatus.Approved ? 4900 : null,
      resolvedAt: new Date().toISOString(),
    })
    .run();
}

describe("getRefundEligibility", () => {
  beforeEach(() => {
    testDb = createTestDb();
    base = seedBaseData(testDb);
  });

  it("refuses a purchase made after a Refund for the same course", () => {
    const first = buy(5);
    resolveRequest(first.id, schema.RefundRequestStatus.Approved);
    buy(1);

    expect(getRefundEligibility(base.user.id, base.course.id)).toMatchObject({
      eligible: false,
      status: 403,
    });
  });

  it("allows asking again after an earlier request was declined", () => {
    const purchase = buy(1);
    resolveRequest(purchase.id, schema.RefundRequestStatus.Declined);

    expect(getRefundEligibility(base.user.id, base.course.id)).toMatchObject({
      eligible: true,
      purchaseId: purchase.id,
    });
  });
});
