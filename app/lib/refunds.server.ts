import { and, eq, inArray, isNotNull, notExists, sql } from "drizzle-orm";
import { db } from "~/db";
import {
  coupons,
  lessonProgress,
  lessons,
  modules,
  purchases,
  refundRequests,
  videoWatchEvents,
  LessonProgressStatus,
  RefundRequestStatus,
} from "~/db/schema";

// See GLOSSARY.md for Refund Request, Refund Window, Refundable Amount and
// Eligible. The course page and the refund action both decide eligibility
// here, so the button and the server can never disagree.

export const REFUND_WINDOW_DAYS = 14;
export const REFUND_WATCH_LIMIT_SECONDS = 2 * 60 * 60;
export const REFUND_COMPLETION_LIMIT = 0.5;

export type RefundEligibilityFacts = {
  purchasedAt: string;
  amountPaid: number;
  hasPendingRefundRequest: boolean;
  // An approved Refund Request on any purchase of this course, earlier ones
  // included. Declined requests do not count.
  hasBeenRefundedForCourse: boolean;
  hasClaimedTeamSeat: boolean;
  watchedSeconds: number;
  completedLessonCount: number;
  lessonCount: number;
};

export type RefundEligibility =
  | {
      eligible: true;
      refundableAmount: number;
      lastDayOfRefundWindow: string;
    }
  | { eligible: false; reason: string; status: 403 | 409 };

export type PurchaseRefundEligibility =
  | (Extract<RefundEligibility, { eligible: true }> & { purchaseId: number })
  | Extract<RefundEligibility, { eligible: false }>;

// The Refund Window is counted in whole calendar days, not hours — someone
// who buys at 23:00 should still get the whole of their fourteenth day.
function calendarDay(when: Date): string {
  const month = String(when.getMonth() + 1).padStart(2, "0");
  const day = String(when.getDate()).padStart(2, "0");
  return `${when.getFullYear()}-${month}-${day}`;
}

export function assessRefundEligibility(
  facts: RefundEligibilityFacts,
  now: Date = new Date()
): RefundEligibility {
  if (facts.hasPendingRefundRequest) {
    return {
      eligible: false,
      reason: "You already have a refund request pending on this purchase.",
      status: 409,
    };
  }

  // One Refund per learner per course. Buying again is allowed; refunding
  // again is not.
  if (facts.hasBeenRefundedForCourse) {
    return {
      eligible: false,
      reason:
        "You have already had a refund for this course, so this purchase cannot be refunded.",
      status: 403,
    };
  }

  // A team purchase belongs to the team once any seat is claimed. It is
  // refunded whole or not at all.
  if (facts.hasClaimedTeamSeat) {
    return {
      eligible: false,
      reason: "A team purchase with a claimed seat cannot be refunded.",
      status: 403,
    };
  }

  const purchasedDay = calendarDay(new Date(facts.purchasedAt));
  const windowEnd = new Date(facts.purchasedAt);
  windowEnd.setDate(windowEnd.getDate() + REFUND_WINDOW_DAYS);
  const lastDayOfRefundWindow = calendarDay(windowEnd);
  const today = calendarDay(now);

  if (today < purchasedDay || today > lastDayOfRefundWindow) {
    return {
      eligible: false,
      reason: `The ${REFUND_WINDOW_DAYS}-day refund window has closed.`,
      status: 403,
    };
  }

  if (
    facts.lessonCount > 0 &&
    facts.completedLessonCount / facts.lessonCount >= REFUND_COMPLETION_LIMIT
  ) {
    return {
      eligible: false,
      reason: "You have completed too much of this course to get a refund.",
      status: 403,
    };
  }

  if (facts.watchedSeconds >= REFUND_WATCH_LIMIT_SECONDS) {
    return {
      eligible: false,
      reason: "You have watched too much of this course to get a refund.",
      status: 403,
    };
  }

  // The Refundable Amount is always what was paid, never a partial amount.
  return {
    eligible: true,
    refundableAmount: facts.amountPaid,
    lastDayOfRefundWindow,
  };
}

function getLatestPurchase(userId: number, courseId: number) {
  return db
    .select()
    .from(purchases)
    .where(and(eq(purchases.userId, userId), eq(purchases.courseId, courseId)))
    .orderBy(sql`${purchases.createdAt} desc`)
    .get();
}

// ─── Refund status ───
// The one place that says whether a learner's purchase of a course has a
// pending Refund Request or has been refunded. Access, eligibility and
// instructor revenue all ask here.

function refundRequestForCourse(
  userId: number,
  courseId: number,
  status: RefundRequestStatus
) {
  return db
    .select({ id: refundRequests.id })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .where(
      and(
        eq(purchases.userId, userId),
        eq(purchases.courseId, courseId),
        eq(refundRequests.status, status)
      )
    )
    .get();
}

/**
 * A Refund Request on the learner's purchase of this course is waiting for an
 * Admin. Access is frozen until it is resolved (ADR 0001).
 */
export function hasPendingRefundRequest(userId: number, courseId: number) {
  return (
    refundRequestForCourse(userId, courseId, RefundRequestStatus.Pending) !==
    undefined
  );
}

/**
 * An approved Refund on any purchase of this course, earlier ones included.
 * Declined requests do not count.
 */
export function hasBeenRefundedForCourse(userId: number, courseId: number) {
  return (
    refundRequestForCourse(userId, courseId, RefundRequestStatus.Approved) !==
    undefined
  );
}

/**
 * SQL condition: the `purchases` row in the outer query has not been
 * refunded. A pending or declined Refund Request does not count.
 */
export function purchaseNotRefunded() {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(refundRequests)
      .where(
        and(
          eq(refundRequests.purchaseId, purchases.id),
          eq(refundRequests.status, RefundRequestStatus.Approved)
        )
      )
  );
}

function getLessonIdsForCourse(courseId: number): number[] {
  return db
    .select({ id: lessons.id })
    .from(lessons)
    .innerJoin(modules, eq(lessons.moduleId, modules.id))
    .where(eq(modules.courseId, courseId))
    .all()
    .map((row) => row.id);
}

function getCompletedLessonCount(userId: number, lessonIds: number[]) {
  if (lessonIds.length === 0) return 0;

  const result = db
    .select({ count: sql<number>`count(*)` })
    .from(lessonProgress)
    .where(
      and(
        eq(lessonProgress.userId, userId),
        eq(lessonProgress.status, LessonProgressStatus.Completed),
        inArray(lessonProgress.lessonId, lessonIds)
      )
    )
    .get();

  return result?.count ?? 0;
}

function getWatchedSeconds(userId: number, lessonIds: number[]) {
  if (lessonIds.length === 0) return 0;

  const furthestPerLesson = db
    .select({
      furthest: sql<number>`max(${videoWatchEvents.positionSeconds})`,
    })
    .from(videoWatchEvents)
    .where(
      and(
        eq(videoWatchEvents.userId, userId),
        inArray(videoWatchEvents.lessonId, lessonIds)
      )
    )
    .groupBy(videoWatchEvents.lessonId)
    .all();

  return furthestPerLesson.reduce((total, row) => total + row.furthest, 0);
}

function hasClaimedTeamSeat(purchaseId: number) {
  const claimedSeat = db
    .select({ id: coupons.id })
    .from(coupons)
    .where(
      and(eq(coupons.purchaseId, purchaseId), isNotNull(coupons.redeemedAt))
    )
    .get();

  return claimedSeat !== undefined;
}

/**
 * Whether a team purchase's unclaimed seats can still be claimed. Not while a
 * Refund Request on it is pending, and never once it has been refunded: the
 * Refund voids its unclaimed seats.
 */
export function canClaimTeamSeat(purchaseId: number) {
  const openOrApproved = db
    .select({ id: refundRequests.id })
    .from(refundRequests)
    .where(
      and(
        eq(refundRequests.purchaseId, purchaseId),
        inArray(refundRequests.status, [
          RefundRequestStatus.Pending,
          RefundRequestStatus.Approved,
        ])
      )
    )
    .get();

  return openOrApproved === undefined;
}

/**
 * The learner's watch and completion figures for a course: what the refund
 * limits are measured against, and what an Admin sees when resolving.
 */
export function getCourseProgressFigures(userId: number, courseId: number) {
  const lessonIds = getLessonIdsForCourse(courseId);
  return {
    watchedSeconds: getWatchedSeconds(userId, lessonIds),
    completedLessonCount: getCompletedLessonCount(userId, lessonIds),
    lessonCount: lessonIds.length,
  };
}

/**
 * Whether the learner's latest purchase of a course is Eligible for a Refund
 * Request, and if so its Refundable Amount.
 */
export function getRefundEligibility(
  userId: number,
  courseId: number
): PurchaseRefundEligibility {
  const purchase = getLatestPurchase(userId, courseId);

  if (!purchase) {
    return {
      eligible: false,
      reason: "You have not bought this course.",
      status: 403,
    };
  }

  const eligibility = assessRefundEligibility({
    purchasedAt: purchase.createdAt,
    amountPaid: purchase.amountPaid,
    hasPendingRefundRequest: hasPendingRefundRequest(userId, courseId),
    hasBeenRefundedForCourse: hasBeenRefundedForCourse(userId, courseId),
    hasClaimedTeamSeat: hasClaimedTeamSeat(purchase.id),
    ...getCourseProgressFigures(userId, courseId),
  });

  if (!eligibility.eligible) return eligibility;

  return { ...eligibility, purchaseId: purchase.id };
}
