import { and, eq, exists, inArray, sql } from "drizzle-orm";
import { db } from "~/db";
import { courseRatings, enrollments } from "~/db/schema";

export type CourseRatingSummary = {
  average: number | null;
  count: number;
};

const EMPTY_SUMMARY: CourseRatingSummary = { average: null, count: 0 };

/**
 * Only ratings from learners currently enrolled in the course count. A Refund
 * removes the enrollment but keeps the rating row, so it stops counting and
 * counts again if the learner buys the course again.
 */
export function ratedByEnrolledLearner() {
  return exists(
    db
      .select({ one: sql`1` })
      .from(enrollments)
      .where(
        and(
          eq(enrollments.userId, courseRatings.userId),
          eq(enrollments.courseId, courseRatings.courseId)
        )
      )
  );
}

export function getCourseRatingSummaries(
  courseIds: number[]
): Map<number, CourseRatingSummary> {
  const summaries = new Map<number, CourseRatingSummary>();

  if (courseIds.length === 0) return summaries;

  const rows = db
    .select({
      courseId: courseRatings.courseId,
      average: sql<number | null>`avg(${courseRatings.rating})`,
      count: sql<number>`count(*)`,
    })
    .from(courseRatings)
    .where(
      and(inArray(courseRatings.courseId, courseIds), ratedByEnrolledLearner())
    )
    .groupBy(courseRatings.courseId)
    .all();

  for (const row of rows) {
    summaries.set(row.courseId, {
      average: row.average === null ? null : Math.round(row.average * 10) / 10,
      count: row.count,
    });
  }

  for (const courseId of courseIds) {
    if (!summaries.has(courseId)) summaries.set(courseId, EMPTY_SUMMARY);
  }

  return summaries;
}

export function getCourseRatingSummary(courseId: number): CourseRatingSummary {
  return getCourseRatingSummaries([courseId]).get(courseId) ?? EMPTY_SUMMARY;
}
