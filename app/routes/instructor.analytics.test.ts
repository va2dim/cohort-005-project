import { describe, it, expect, vi, beforeEach } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import { and, eq } from "drizzle-orm";
import * as schema from "~/db/schema";

// The loader reads `db` and the signed-in user. Both are swapped for a fresh
// in-memory database and a fixed instructor per test.
const state = vi.hoisted(() => ({
  db: null as unknown,
  userId: null as number | null,
}));

vi.mock("~/db", () => ({
  get db() {
    return state.db;
  },
}));

vi.mock("~/lib/session", () => ({
  getCurrentUserId: vi.fn(async () => state.userId),
}));

import { loader } from "./instructor.analytics";

type TestDb = ReturnType<typeof createTestDb>;

let testDb: TestDb;
let base: ReturnType<typeof seedBaseData>;

function addLearner(name: string) {
  return testDb
    .insert(schema.users)
    .values({
      name,
      email: `${name.toLowerCase()}@example.com`,
      role: schema.UserRole.Student,
    })
    .returning()
    .get();
}

/** A learner who bought the course and is enrolled in it. */
function buy(userId: number, amountPaid: number, country: string | null) {
  const purchase = testDb
    .insert(schema.purchases)
    .values({ userId, courseId: base.course.id, amountPaid, country })
    .returning()
    .get();
  testDb
    .insert(schema.enrollments)
    .values({ userId, courseId: base.course.id })
    .run();
  return purchase;
}

function requestRefund(
  purchaseId: number,
  status: schema.RefundRequestStatus,
  amountRefunded: number | null = null
) {
  testDb
    .insert(schema.refundRequests)
    .values({ purchaseId, status, reason: "Not for me", amountRefunded })
    .run();
}

/**
 * Approval as the PRD defines it: the Refund is recorded and the learner's
 * enrollment for the course is removed.
 */
function approveRefund(purchase: typeof schema.purchases.$inferSelect) {
  requestRefund(
    purchase.id,
    schema.RefundRequestStatus.Approved,
    purchase.amountPaid
  );
  testDb
    .delete(schema.enrollments)
    .where(
      and(
        eq(schema.enrollments.userId, purchase.userId),
        eq(schema.enrollments.courseId, purchase.courseId)
      )
    )
    .run();
}

async function loadAnalytics(query = "range=all") {
  const url = new URL(`http://localhost/instructor/analytics?${query}`);
  return loader({
    request: new Request(url),
    url,
    params: {},
    context: {},
  } as unknown as Parameters<typeof loader>[0]);
}

beforeEach(() => {
  testDb = createTestDb();
  state.db = testDb;
  base = seedBaseData(testDb);
  state.userId = base.instructor.id;
});

describe("instructor revenue and Refunds", () => {
  it("leaves a purchase with an approved Refund out of the revenue totals", async () => {
    const kept = addLearner("Kept");
    const refunded = addLearner("Refunded");
    buy(kept.id, 4900, "US");
    approveRefund(buy(refunded.id, 3000, "US"));

    const data = await loadAnalytics();

    expect(data.summary).toEqual({
      grossCents: 4900,
      feeCents: 980,
      netCents: 3920,
      purchaseCount: 1,
    });
  });

  it("still counts purchases whose Refund Request is pending or declined", async () => {
    const pending = addLearner("Pending");
    const declined = addLearner("Declined");
    requestRefund(
      buy(pending.id, 4900, "US").id,
      schema.RefundRequestStatus.Pending
    );
    requestRefund(
      buy(declined.id, 3000, "US").id,
      schema.RefundRequestStatus.Declined
    );

    const data = await loadAnalytics();

    expect(data.summary.grossCents).toBe(7900);
    expect(data.summary.purchaseCount).toBe(2);
  });

  it("leaves refunded money out of the revenue time series", async () => {
    const kept = addLearner("Kept");
    const refunded = addLearner("Refunded");
    buy(kept.id, 4900, "US");
    approveRefund(buy(refunded.id, 3000, "US"));

    const data = await loadAnalytics();

    const seriesGross = data.series.points.reduce(
      (total, point) => total + point.grossCents,
      0
    );
    expect(seriesGross).toBe(4900);
  });

  it("does not credit a refunded purchase to a student still enrolled", async () => {
    // Bought twice, refunded once: still a student, but only the kept
    // purchase is revenue from them.
    const learner = addLearner("Twice");
    approveRefund(buy(learner.id, 3000, "US"));
    buy(learner.id, 4900, "US");

    const data = await loadAnalytics();

    expect(data.audience).toEqual({
      buyerCount: 1,
      studentCount: 1,
      revenuePerStudentCents: 4900,
    });
  });

  it("drops a refunded learner from the student count", async () => {
    const kept = addLearner("Kept");
    const refunded = addLearner("Refunded");
    buy(kept.id, 4900, "US");
    approveRefund(buy(refunded.id, 3000, "US"));

    const data = await loadAnalytics();

    expect(data.audience).toEqual({
      buyerCount: 1,
      studentCount: 1,
      revenuePerStudentCents: 4900,
    });
  });

  it("leaves refunded purchases out of the per-country breakdown", async () => {
    const kept = addLearner("Kept");
    const refunded = addLearner("Refunded");
    const refundedHere = addLearner("RefundedHere");
    buy(kept.id, 4900, "US");
    approveRefund(buy(refunded.id, 3000, "US"));
    approveRefund(buy(refundedHere.id, 2000, "IN"));

    const data = await loadAnalytics(
      `range=all&tab=course&course=${base.course.id}`
    );

    expect(data.countries).toMatchObject({
      grossCents: 4900,
      purchaseCount: 1,
      rows: [{ country: "US", grossCents: 4900, purchaseCount: 1 }],
    });
  });
});
