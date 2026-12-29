import { beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { getCourseRatingSummaries } from "./course-ratings.server";

let base: ReturnType<typeof seedBaseData>;

function addLearner(email: string) {
  return testDb
    .insert(schema.users)
    .values({ name: email, email, role: schema.UserRole.Student })
    .returning()
    .get();
}

function enroll(userId: number, courseId: number) {
  testDb.insert(schema.enrollments).values({ userId, courseId }).run();
}

function unenroll(userId: number, courseId: number) {
  testDb
    .delete(schema.enrollments)
    .where(
      and(
        eq(schema.enrollments.userId, userId),
        eq(schema.enrollments.courseId, courseId)
      )
    )
    .run();
}

function rate(userId: number, courseId: number, rating: number) {
  testDb.insert(schema.courseRatings).values({ userId, courseId, rating }).run();
}

function summaryOf(courseId: number) {
  return getCourseRatingSummaries([courseId]).get(courseId);
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
});

describe("getCourseRatingSummaries", () => {
  it("averages the ratings of enrolled learners", () => {
    const other = addLearner("other@example.com");
    enroll(base.user.id, base.course.id);
    enroll(other.id, base.course.id);
    rate(base.user.id, base.course.id, 5);
    rate(other.id, base.course.id, 2);

    expect(summaryOf(base.course.id)).toEqual({ average: 3.5, count: 2 });
  });

  it("leaves out a refunded learner's rating without deleting it", () => {
    const refunded = addLearner("refunded@example.com");
    enroll(base.user.id, base.course.id);
    enroll(refunded.id, base.course.id);
    rate(base.user.id, base.course.id, 4);
    rate(refunded.id, base.course.id, 1);

    unenroll(refunded.id, base.course.id);

    expect(summaryOf(base.course.id)).toEqual({ average: 4, count: 1 });
    expect(testDb.select().from(schema.courseRatings).all()).toHaveLength(2);
  });

  it("counts a refunded learner's rating again once they re-enroll", () => {
    enroll(base.user.id, base.course.id);
    rate(base.user.id, base.course.id, 3);
    unenroll(base.user.id, base.course.id);

    expect(summaryOf(base.course.id)).toEqual({ average: null, count: 0 });

    enroll(base.user.id, base.course.id);

    expect(summaryOf(base.course.id)).toEqual({ average: 3, count: 1 });
  });
});
