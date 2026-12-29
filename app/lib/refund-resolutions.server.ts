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
import { getSupportEmail } from "~/lib/support.server";
import { formatPrice } from "~/lib/utils";

// See GLOSSARY.md for Refund Request, Resolution and Refund, and ADR 0001 for
// why a Resolution never touches Course Progress. Every Resolution goes
// through resolvePendingRefundRequest, so a request is resolved at most once.

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

type PendingRefundRequest = {
  id: number;
  purchaseId: number;
  userId: number;
  courseId: number;
  amountPaid: number;
  learnerName: string;
  learnerEmail: string;
  courseTitle: string;
};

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
    const request = tx
      .select({
        id: refundRequests.id,
        status: refundRequests.status,
        purchaseId: refundRequests.purchaseId,
        userId: purchases.userId,
        courseId: purchases.courseId,
        amountPaid: purchases.amountPaid,
        learnerName: users.name,
        learnerEmail: users.email,
        courseTitle: courses.title,
      })
      .from(refundRequests)
      .innerJoin(purchases, eq(refundRequests.purchaseId, purchases.id))
      .innerJoin(users, eq(purchases.userId, users.id))
      .innerJoin(courses, eq(purchases.courseId, courses.id))
      .where(eq(refundRequests.id, requestId))
      .get();

    if (!request) {
      throw data("Refund request not found.", { status: 404 });
    }

    const { status, ...pending } = request;

    if (status !== RefundRequestStatus.Pending) {
      throw data("This refund request has already been resolved.", {
        status: 409,
      });
    }

    return resolve(tx, pending);
  });
}

// Excludes the pending request by id, not by time: two requests can share a
// requestedAt.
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
  const pending = db
    .select({
      id: refundRequests.id,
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
    .innerJoin(courses, eq(purchases.courseId, courses.id))
    .where(eq(refundRequests.status, RefundRequestStatus.Pending))
    .orderBy(asc(refundRequests.requestedAt), asc(refundRequests.id))
    .all();

  return pending.map((row) => ({
    id: row.id,
    learner: {
      id: row.learnerId,
      name: row.learnerName,
      email: row.learnerEmail,
    },
    course: { id: row.courseId, title: row.courseTitle },
    purchasedAt: row.purchasedAt,
    amountPaid: row.amountPaid,
    // Refunds are never partial: the Refundable Amount is what was paid.
    refundableAmount: row.amountPaid,
    reason: row.reason,
    requestedAt: row.requestedAt,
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
    tx.update(refundRequests)
      .set({
        status: RefundRequestStatus.Approved,
        amountRefunded: request.amountPaid,
        resolvedByUserId: adminUserId,
        resolvedAt: now.toISOString(),
      })
      .where(eq(refundRequests.id, request.id))
      .run();

    tx.delete(enrollments)
      .where(
        and(
          eq(enrollments.userId, request.userId),
          eq(enrollments.courseId, request.courseId)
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
    tx.update(refundRequests)
      .set({
        status: RefundRequestStatus.Declined,
        declineNote: note,
        resolvedByUserId: adminUserId,
        resolvedAt: now.toISOString(),
      })
      .where(eq(refundRequests.id, request.id))
      .run();

    return request;
  });
}

/**
 * There is no mail transport yet, so refund emails go to the server log.
 */
export function logEmail(email: { to: string; subject: string; body: string }) {
  console.log(`[email] to=${email.to} subject=${email.subject}\n${email.body}`);
}

/**
 * The confirmation a learner gets when their Refund Request is approved.
 */
export function buildRefundApprovedEmail(input: {
  learnerName: string;
  learnerEmail: string;
  courseTitle: string;
  amountRefunded: number;
}) {
  return {
    to: input.learnerEmail,
    subject: `Refund approved — ${input.courseTitle}`,
    body: [
      `Hi ${input.learnerName},`,
      "",
      `Your refund request for "${input.courseTitle}" has been approved. We have refunded ${formatPrice(input.amountRefunded)}, the amount you paid.`,
      "",
      "Your access to the course has ended. Your progress is kept, so if you buy the course again you can pick up where you left off.",
      "",
      `Questions? Write to us at ${getSupportEmail()}.`,
      "",
      "— The Cadence team",
    ].join("\n"),
  };
}

/**
 * What a learner gets when their Refund Request is declined: the Admin's note.
 */
export function buildRefundDeclinedEmail(input: {
  learnerName: string;
  learnerEmail: string;
  courseTitle: string;
  note: string;
}) {
  return {
    to: input.learnerEmail,
    subject: `Refund request declined — ${input.courseTitle}`,
    body: [
      `Hi ${input.learnerName},`,
      "",
      `Your refund request for "${input.courseTitle}" has been declined. Nothing has been refunded, and your access to the course is back.`,
      "",
      "A note from our team:",
      input.note,
      "",
      `Questions? Write to us at ${getSupportEmail()}.`,
      "",
      "— The Cadence team",
    ].join("\n"),
  };
}
