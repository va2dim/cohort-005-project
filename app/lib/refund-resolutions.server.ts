import { and, asc, desc, eq, lte, ne } from "drizzle-orm";
import { data } from "react-router";
import { db } from "~/db";
import {
  courses,
  enrollments,
  purchases,
  refundRequests,
  RefundRequestStatus,
  users,
} from "~/db/schema";
import { getCourseProgressFigures } from "~/lib/refunds.server";

// See GLOSSARY.md for Refund Request, Resolution and Refund, and ADR 0001 for
// why a Resolution never touches Course Progress. Every Resolution goes
// through resolvePendingRefundRequest, so a request is resolved at most once.

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A Refund Request with its purchase, learner and course: the shape the Admin
 * screen lists and the refund emails are addressed from.
 */
function selectRefundRequests(from: Transaction | typeof db = db) {
  return from
    .select({
      id: refundRequests.id,
      status: refundRequests.status,
      reason: refundRequests.reason,
      requestedAt: refundRequests.requestedAt,
      purchasedAt: purchases.createdAt,
      amountPaid: purchases.amountPaid,
      learnerId: users.id,
      learnerName: users.name,
      learnerEmail: users.email,
      courseId: courses.id,
      courseTitle: courses.title,
    })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .innerJoin(users, eq(purchases.userId, users.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id));
}

type RefundRequestRow = ReturnType<
  ReturnType<typeof selectRefundRequests>["all"]
>[number];

function toRefundRequest(row: RefundRequestRow) {
  return {
    id: row.id,
    learner: {
      id: row.learnerId,
      name: row.learnerName,
      email: row.learnerEmail,
    },
    course: { id: row.courseId, title: row.courseTitle },
    purchasedAt: row.purchasedAt,
    amountPaid: row.amountPaid,
    reason: row.reason,
    requestedAt: row.requestedAt,
  };
}

type PendingRefundRequest = ReturnType<typeof toRefundRequest>;

/**
 * Runs `resolve` in one transaction with the request, but only while it is
 * still pending. Throws 404 for an unknown request and 409 for one that already
 * has a Resolution.
 */
function resolvePendingRefundRequest<T>(
  requestId: number,
  resolve: (tx: Transaction, request: PendingRefundRequest) => T
): T {
  return db.transaction((tx) => {
    const row = selectRefundRequests(tx)
      .where(eq(refundRequests.id, requestId))
      .get();

    if (!row) {
      throw data("Refund request not found.", { status: 404 });
    }

    if (row.status !== RefundRequestStatus.Pending) {
      throw data("This refund request has already been resolved.", {
        status: 409,
      });
    }

    return resolve(tx, toRefundRequest(row));
  });
}

/** Records the Resolution: its status, who resolved it and when. */
function recordResolution(
  tx: Transaction,
  requestId: number,
  resolution: {
    status: RefundRequestStatus.Approved | RefundRequestStatus.Declined;
    adminUserId: number;
    now: Date;
    amountRefunded?: number;
    declineNote?: string;
  }
) {
  tx.update(refundRequests)
    .set({
      status: resolution.status,
      amountRefunded: resolution.amountRefunded,
      declineNote: resolution.declineNote,
      resolvedByUserId: resolution.adminUserId,
      resolvedAt: resolution.now.toISOString(),
    })
    .where(eq(refundRequests.id, requestId))
    .run();
}

function getEarlierRefundRequests(
  learnerId: number,
  pending: { id: number; requestedAt: string }
) {
  return db
    .select({
      id: refundRequests.id,
      courseTitle: courses.title,
      requestedAt: refundRequests.requestedAt,
      status: refundRequests.status,
      amountRefunded: refundRequests.amountRefunded,
      declineNote: refundRequests.declineNote,
      resolvedAt: refundRequests.resolvedAt,
    })
    .from(refundRequests)
    .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(
      and(
        eq(purchases.userId, learnerId),
        ne(refundRequests.id, pending.id),
        lte(refundRequests.requestedAt, pending.requestedAt)
      )
    )
    .orderBy(desc(refundRequests.requestedAt), desc(refundRequests.id))
    .all();
}

/**
 * Pending Refund Requests, oldest first, each with what an Admin needs to
 * decide it: the purchase, the Refundable Amount, the learner's current watch
 * and completion figures, and their earlier Refund Requests on any course.
 */
export function listPendingRefundRequests() {
  const pending = selectRefundRequests()
    .where(eq(refundRequests.status, RefundRequestStatus.Pending))
    .orderBy(asc(refundRequests.requestedAt), asc(refundRequests.id))
    .all();

  return pending.map((row) => ({
    ...toRefundRequest(row),
    // Refunds are never partial: the Refundable Amount is what was paid.
    refundableAmount: row.amountPaid,
    ...getCourseProgressFigures(row.learnerId, row.courseId),
    earlierRequests: getEarlierRefundRequests(row.learnerId, row),
  }));
}

export type PendingRefundRequestSummary = ReturnType<
  typeof listPendingRefundRequests
>[number];

/**
 * Approving is the Refund itself: there is no payment provider. It records the
 * Refundable Amount (always the full amount paid), the resolving Admin and the
 * time, and removes the enrollment so access ends. Course Progress is kept.
 *
 * Eligible is not checked here — it applies only when the learner asks, so an
 * Admin can approve after the Refund Window has closed.
 */
export function approveRefundRequest(
  requestId: number,
  adminUserId: number,
  now: Date = new Date()
) {
  return resolvePendingRefundRequest(requestId, (tx, request) => {
    recordResolution(tx, request.id, {
      status: RefundRequestStatus.Approved,
      adminUserId,
      now,
      amountRefunded: request.amountPaid,
    });

    tx.delete(enrollments)
      .where(
        and(
          eq(enrollments.userId, request.learner.id),
          eq(enrollments.courseId, request.course.id)
        )
      )
      .run();

    return { ...request, amountRefunded: request.amountPaid };
  });
}

/**
 * Declining refunds nothing and leaves the enrollment and Course Progress as
 * they are, so access comes back once the request is no longer pending. The
 * learner may ask again while the purchase is still Eligible. This is also how
 * an Admin withdraws a request the learner made by mistake.
 */
export function declineRefundRequest(
  requestId: number,
  adminUserId: number,
  note: string,
  now: Date = new Date()
) {
  return resolvePendingRefundRequest(requestId, (tx, request) => {
    recordResolution(tx, request.id, {
      status: RefundRequestStatus.Declined,
      adminUserId,
      now,
      declineNote: note,
    });

    return request;
  });
}
