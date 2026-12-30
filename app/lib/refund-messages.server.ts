import type { Email } from "~/lib/email.server";
import { getSupportEmail } from "~/lib/support.server";
import { formatPrice } from "~/lib/utils";

// Everything a learner is told about their Refund Request: the frozen-access
// message and the three refund emails. Each one gives the support contact.

type Addressee = {
  learner: { name: string; email: string };
  course: { title: string };
};

function supportLine() {
  return `Questions? Write to us at ${getSupportEmail()}.`;
}

function refundEmail(
  { learner }: Addressee,
  subject: string,
  paragraphs: string[]
): Email {
  return {
    to: learner.email,
    subject,
    body: [
      `Hi ${learner.name},`,
      ...paragraphs,
      supportLine(),
      "— The Cadence team",
    ].join("\n\n"),
  };
}

/**
 * What a learner sees while their Refund Request is pending: access is frozen
 * (ADR 0001), which learners are told as "paused".
 */
export function refundRequestPendingMessage() {
  return `Your refund request is being reviewed — access is paused until it's resolved. ${supportLine()}`;
}

/**
 * The confirmation a learner gets when they make a Refund Request.
 */
export function buildRefundRequestEmail(
  input: Addressee & { refundableAmount: number }
) {
  return refundEmail(input, `Refund requested — ${input.course.title}`, [
    `We have your refund request for "${input.course.title}". If it is approved, we will refund ${formatPrice(input.refundableAmount)}, the amount you paid.`,
    "Our team reviews every refund request by hand. You do not need to do anything else — we will email you again when it is done. Your access to the course is paused until then.",
  ]);
}

/**
 * The confirmation a learner gets when their Refund Request is approved.
 */
export function buildRefundApprovedEmail(
  input: Addressee & { amountRefunded: number }
) {
  return refundEmail(input, `Refund approved — ${input.course.title}`, [
    `Your refund request for "${input.course.title}" has been approved. We have refunded ${formatPrice(input.amountRefunded)}, the amount you paid.`,
    "Your access to the course has ended. Your progress is kept, so if you buy the course again you can pick up where you left off.",
  ]);
}

/**
 * What a learner gets when their Refund Request is declined: the Admin's note.
 */
export function buildRefundDeclinedEmail(input: Addressee & { note: string }) {
  return refundEmail(input, `Refund request declined — ${input.course.title}`, [
    `Your refund request for "${input.course.title}" has been declined. Nothing has been refunded, and your access to the course is back.`,
    `A note from our team:\n${input.note}`,
  ]);
}
