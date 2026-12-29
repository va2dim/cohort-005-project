import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import {
  approveRefundRequest,
  buildRefundApprovedEmail,
  buildRefundDeclinedEmail,
  declineRefundRequest,
  listPendingRefundRequests,
} from "./refund-resolutions.server";
import { getRefundEligibility } from "./refunds.server";

let base: ReturnType<typeof seedBaseData>;
let admin: typeof schema.users.$inferSelect;

function seedPurchase(userId: number, amountPaid = 4900) {
  return testDb
    .insert(schema.purchases)
    .values({
      userId,
      courseId: base.course.id,
      amountPaid,
      createdAt: new Date(2026, 0, 1).toISOString(),
    })
    .returning()
    .get();
}

function seedEnrollment(userId: number) {
  return testDb
    .insert(schema.enrollments)
    .values({ userId, courseId: base.course.id })
    .returning()
    .get();
}

function seedRefundRequest(
  purchaseId: number,
  overrides: Partial<typeof schema.refundRequests.$inferInsert> = {}
) {
  return testDb
    .insert(schema.refundRequests)
    .values({
      purchaseId,
      reason: "It was not what I expected.",
      ...overrides,
    })
    .returning()
    .get();
}

function seedLesson() {
  const courseModule = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  return testDb
    .insert(schema.lessons)
    .values({ moduleId: courseModule.id, title: "Lesson", position: 1 })
    .returning()
    .get();
}

function getRefundRequest(id: number) {
  return testDb
    .select()
    .from(schema.refundRequests)
    .where(eq(schema.refundRequests.id, id))
    .get();
}

function getEnrollments(userId: number) {
  return testDb
    .select()
    .from(schema.enrollments)
    .where(eq(schema.enrollments.userId, userId))
    .all();
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
  admin = testDb
    .insert(schema.users)
    .values({
      name: "Admin",
      email: "admin@example.com",
      role: schema.UserRole.Admin,
    })
    .returning()
    .get();
});

describe("approveRefundRequest", () => {
  it("records the Refund and ends the learner's access", () => {
    const purchase = seedPurchase(base.user.id, 4900);
    seedEnrollment(base.user.id);
    const request = seedRefundRequest(purchase.id);
    const now = new Date(2026, 2, 1, 10, 0);

    approveRefundRequest(request.id, admin.id, now);

    expect(getRefundRequest(request.id)).toMatchObject({
      status: schema.RefundRequestStatus.Approved,
      amountRefunded: 4900,
      resolvedByUserId: admin.id,
      resolvedAt: now.toISOString(),
    });
    expect(getEnrollments(base.user.id)).toEqual([]);
  });

  it("keeps the learner's Course Progress", () => {
    const purchase = seedPurchase(base.user.id);
    seedEnrollment(base.user.id);
    const request = seedRefundRequest(purchase.id);
    const lesson = seedLesson();
    const quiz = testDb
      .insert(schema.quizzes)
      .values({ lessonId: lesson.id, title: "Quiz", passingScore: 0.5 })
      .returning()
      .get();
    testDb
      .insert(schema.lessonProgress)
      .values({
        userId: base.user.id,
        lessonId: lesson.id,
        status: schema.LessonProgressStatus.Completed,
      })
      .run();
    testDb
      .insert(schema.videoWatchEvents)
      .values({
        userId: base.user.id,
        lessonId: lesson.id,
        eventType: "pause",
        positionSeconds: 120,
      })
      .run();
    testDb
      .insert(schema.quizAttempts)
      .values({ userId: base.user.id, quizId: quiz.id, score: 1, passed: true })
      .run();

    approveRefundRequest(request.id, admin.id);

    expect(testDb.select().from(schema.lessonProgress).all()).toHaveLength(1);
    expect(testDb.select().from(schema.videoWatchEvents).all()).toHaveLength(1);
    expect(testDb.select().from(schema.quizAttempts).all()).toHaveLength(1);
  });

  it("approves after the Refund Window has closed", () => {
    const purchase = seedPurchase(base.user.id);
    const request = seedRefundRequest(purchase.id);

    approveRefundRequest(request.id, admin.id, new Date(2027, 0, 1));

    expect(getRefundRequest(request.id)?.status).toBe(
      schema.RefundRequestStatus.Approved
    );
  });

  it("refuses a request that already has a Resolution", () => {
    const purchase = seedPurchase(base.user.id);
    const request = seedRefundRequest(purchase.id, {
      status: schema.RefundRequestStatus.Declined,
    });

    expect(() => approveRefundRequest(request.id, admin.id)).toThrow(
      expect.objectContaining({
        init: expect.objectContaining({ status: 409 }),
      })
    );
    expect(getRefundRequest(request.id)).toMatchObject({
      status: schema.RefundRequestStatus.Declined,
      amountRefunded: null,
    });
  });
});

describe("declineRefundRequest", () => {
  it("records the decline without refunding or touching access", () => {
    const purchase = seedPurchase(base.user.id, 4900);
    seedEnrollment(base.user.id);
    const request = seedRefundRequest(purchase.id);
    const lesson = seedLesson();
    testDb
      .insert(schema.lessonProgress)
      .values({
        userId: base.user.id,
        lessonId: lesson.id,
        status: schema.LessonProgressStatus.Completed,
      })
      .run();
    const now = new Date(2026, 2, 1, 10, 0);

    declineRefundRequest(
      request.id,
      admin.id,
      "Withdrawn at your request.",
      now
    );

    expect(getRefundRequest(request.id)).toMatchObject({
      status: schema.RefundRequestStatus.Declined,
      amountRefunded: null,
      declineNote: "Withdrawn at your request.",
      resolvedByUserId: admin.id,
      resolvedAt: now.toISOString(),
    });
    expect(getEnrollments(base.user.id)).toHaveLength(1);
    expect(testDb.select().from(schema.lessonProgress).all()).toHaveLength(1);
  });

  it("refuses a request that already has a Resolution", () => {
    const purchase = seedPurchase(base.user.id);
    const request = seedRefundRequest(purchase.id, {
      status: schema.RefundRequestStatus.Approved,
      amountRefunded: 4900,
    });

    expect(() =>
      declineRefundRequest(request.id, admin.id, "Too late.")
    ).toThrow(
      expect.objectContaining({
        init: expect.objectContaining({ status: 409 }),
      })
    );
    expect(getRefundRequest(request.id)?.status).toBe(
      schema.RefundRequestStatus.Approved
    );
  });

  it("lets the learner ask again while still Eligible", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 0, 3));
    const purchase = seedPurchase(base.user.id);
    seedEnrollment(base.user.id);
    const request = seedRefundRequest(purchase.id);
    expect(getRefundEligibility(base.user.id, base.course.id).eligible).toBe(
      false
    );

    declineRefundRequest(request.id, admin.id, "Withdrawn at your request.");

    expect(getRefundEligibility(base.user.id, base.course.id)).toMatchObject({
      eligible: true,
      purchaseId: purchase.id,
    });
    vi.useRealTimers();
  });
});

describe("buildRefundDeclinedEmail", () => {
  it("gives the learner the Admin's note and the support contact", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");

    const email = buildRefundDeclinedEmail({
      learnerName: "Sam",
      learnerEmail: "sam@example.com",
      courseTitle: "Test Course",
      note: "Withdrawn at your request.",
    });

    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe("Refund request declined — Test Course");
    expect(email.body).toContain("Withdrawn at your request.");
    expect(email.body).toContain("help@cadence.example");

    vi.unstubAllEnvs();
  });
});

describe("buildRefundApprovedEmail", () => {
  it("confirms the Refund to the learner and gives the support contact", () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");

    const email = buildRefundApprovedEmail({
      learnerName: "Sam",
      learnerEmail: "sam@example.com",
      courseTitle: "Test Course",
      amountRefunded: 4900,
    });

    expect(email.to).toBe("sam@example.com");
    expect(email.subject).toBe("Refund approved — Test Course");
    expect(email.body).toContain("$49.00");
    expect(email.body).toContain("help@cadence.example");

    vi.unstubAllEnvs();
  });
});

describe("listPendingRefundRequests", () => {
  it("lists pending requests oldest first, with what the Admin needs to decide", () => {
    const otherLearner = testDb
      .insert(schema.users)
      .values({
        name: "Other Learner",
        email: "other@example.com",
        role: schema.UserRole.Student,
      })
      .returning()
      .get();
    const lesson = seedLesson();
    testDb
      .insert(schema.lessonProgress)
      .values({
        userId: base.user.id,
        lessonId: lesson.id,
        status: schema.LessonProgressStatus.Completed,
      })
      .run();
    testDb
      .insert(schema.videoWatchEvents)
      .values([
        {
          userId: base.user.id,
          lessonId: lesson.id,
          eventType: "pause",
          positionSeconds: 60,
        },
        {
          userId: base.user.id,
          lessonId: lesson.id,
          eventType: "pause",
          positionSeconds: 300,
        },
      ])
      .run();

    const earlierPurchase = seedPurchase(base.user.id, 2900);
    seedRefundRequest(earlierPurchase.id, {
      status: schema.RefundRequestStatus.Approved,
      amountRefunded: 2900,
      requestedAt: "2025-06-01T10:00:00.000Z",
      resolvedAt: "2025-06-02T10:00:00.000Z",
      resolvedByUserId: admin.id,
    });
    const newer = seedRefundRequest(seedPurchase(otherLearner.id).id, {
      requestedAt: "2026-01-05T10:00:00.000Z",
    });
    const purchase = seedPurchase(base.user.id, 4900);
    const older = seedRefundRequest(purchase.id, {
      reason: "Too advanced for me.",
      requestedAt: "2026-01-03T10:00:00.000Z",
    });

    const pending = listPendingRefundRequests();

    expect(pending.map((request) => request.id)).toEqual([older.id, newer.id]);
    expect(pending[0]).toEqual({
      id: older.id,
      learner: {
        id: base.user.id,
        name: "Test User",
        email: "test@example.com",
      },
      course: { id: base.course.id, title: "Test Course" },
      purchasedAt: purchase.createdAt,
      amountPaid: 4900,
      refundableAmount: 4900,
      reason: "Too advanced for me.",
      requestedAt: "2026-01-03T10:00:00.000Z",
      watchedSeconds: 300,
      completedLessonCount: 1,
      lessonCount: 1,
      earlierRequests: [
        {
          id: expect.any(Number),
          courseTitle: "Test Course",
          requestedAt: "2025-06-01T10:00:00.000Z",
          status: schema.RefundRequestStatus.Approved,
          amountRefunded: 2900,
          declineNote: null,
          resolvedAt: "2025-06-02T10:00:00.000Z",
        },
      ],
    });
    expect(pending[1].earlierRequests).toEqual([]);
  });

  it("keeps an earlier request made at the same moment as the pending one", () => {
    const sameMoment = "2026-01-03T10:00:00.000Z";
    const earlier = seedRefundRequest(seedPurchase(base.user.id).id, {
      status: schema.RefundRequestStatus.Declined,
      requestedAt: sameMoment,
    });
    const pending = seedRefundRequest(seedPurchase(base.user.id).id, {
      requestedAt: sameMoment,
    });

    const [listed] = listPendingRefundRequests();

    expect(listed.id).toBe(pending.id);
    expect(listed.earlierRequests.map((request) => request.id)).toEqual([
      earlier.id,
    ]);
  });

  it("shows the Admin's note on an earlier declined request", () => {
    const declined = seedRefundRequest(seedPurchase(base.user.id).id, {
      requestedAt: "2026-01-01T10:00:00.000Z",
    });
    declineRefundRequest(declined.id, admin.id, "Outside the limits.");
    seedRefundRequest(seedPurchase(base.user.id).id, {
      requestedAt: "2026-01-03T10:00:00.000Z",
    });

    const [listed] = listPendingRefundRequests();

    expect(listed.earlierRequests).toEqual([
      expect.objectContaining({
        id: declined.id,
        status: schema.RefundRequestStatus.Declined,
        declineNote: "Outside the limits.",
      }),
    ]);
  });
});
