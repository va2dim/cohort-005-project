import {
  data,
  Form,
  isRouteErrorResponse,
  Link,
  useActionData,
  useNavigation,
} from "react-router";
import { z } from "zod";
import { AlertTriangle, Receipt } from "lucide-react";
import type { Route } from "./+types/admin.refunds";
import { requireAdmin } from "~/lib/access.server";
import {
  approveRefundRequest,
  declineRefundRequest,
  listPendingRefundRequests,
  type PendingRefundRequestSummary,
} from "~/lib/refund-resolutions.server";
import {
  buildRefundApprovedEmail,
  buildRefundDeclinedEmail,
} from "~/lib/refund-messages.server";
import { logEmail } from "~/lib/email.server";
import { parseFormData } from "~/lib/validation";
import { formatDuration, formatPrice } from "~/lib/utils";
import { RefundRequestStatus } from "~/db/schema";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader } from "~/components/ui/card";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";

const NOTE_REQUIRED = "Write a note for the learner to decline.";

const RefundResolutionIntent = {
  Approve: "approve",
  Decline: "decline",
} as const;

// Which request and which button, without the note: enough to put a missing
// note's error next to the right form.
const refundResolutionTargetSchema = z.object({
  intent: z.enum([
    RefundResolutionIntent.Approve,
    RefundResolutionIntent.Decline,
  ]),
  refundRequestId: z.coerce.number().int(),
});

const refundResolutionSchema = z.discriminatedUnion("intent", [
  z.object({
    intent: z.literal(RefundResolutionIntent.Approve),
    refundRequestId: z.coerce.number().int(),
  }),
  z.object({
    intent: z.literal(RefundResolutionIntent.Decline),
    refundRequestId: z.coerce.number().int(),
    note: z
      .string({ required_error: NOTE_REQUIRED })
      .trim()
      .min(1, NOTE_REQUIRED),
  }),
]);

export function meta() {
  return [
    { title: "Refund Requests — Cadence" },
    { name: "description", content: "Resolve pending refund requests" },
  ];
}

export async function loader({ request }: Route.LoaderArgs) {
  await requireAdmin(request);
  return { refundRequests: listPendingRefundRequests() };
}

export async function action({ request }: Route.ActionArgs) {
  const { userId } = await requireAdmin(request);

  const formData = await request.formData();
  const parsed = parseFormData(formData, refundResolutionSchema);

  if (!parsed.success) {
    const target = parseFormData(formData, refundResolutionTargetSchema);
    if (
      parsed.errors.note &&
      target.success &&
      target.data.intent === RefundResolutionIntent.Decline
    ) {
      return data(
        {
          errors: { note: parsed.errors.note },
          refundRequestId: target.data.refundRequestId,
        },
        { status: 400 }
      );
    }
    throw data("Invalid refund resolution.", { status: 400 });
  }

  if (parsed.data.intent === RefundResolutionIntent.Decline) {
    const { note } = parsed.data;
    const declined = declineRefundRequest(
      parsed.data.refundRequestId,
      userId,
      note
    );
    logEmail(buildRefundDeclinedEmail({ ...declined, note }));
    return { declined: declined.id };
  }

  const approved = approveRefundRequest(parsed.data.refundRequestId, userId);
  logEmail(buildRefundApprovedEmail(approved));
  return { approved: approved.id };
}

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString();
}

function resolutionLabel(status: RefundRequestStatus) {
  switch (status) {
    case RefundRequestStatus.Approved:
      return "Approved";
    case RefundRequestStatus.Declined:
      return "Declined";
    case RefundRequestStatus.Pending:
      return "Pending";
  }
}

function Fact({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <dt className="text-xs uppercase text-muted-foreground">{label}</dt>
      <dd className="font-medium">{children}</dd>
    </div>
  );
}

function RefundRequestCard({
  request,
}: {
  request: PendingRefundRequestSummary;
}) {
  const navigation = useNavigation();
  const actionData = useActionData<typeof action>();
  const submittingIntent =
    navigation.state !== "idle" &&
    navigation.formData?.get("refundRequestId") === String(request.id)
      ? navigation.formData.get("intent")
      : null;
  const isResolving = submittingIntent !== null;
  const noteError =
    actionData &&
    "errors" in actionData &&
    actionData.refundRequestId === request.id
      ? actionData.errors.note
      : undefined;

  return (
    <Card>
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold">{request.course.title}</h2>
            <p className="text-sm text-muted-foreground">
              {request.learner.name} ({request.learner.email})
            </p>
          </div>
          <Form method="post">
            <input
              type="hidden"
              name="intent"
              value={RefundResolutionIntent.Approve}
            />
            <input type="hidden" name="refundRequestId" value={request.id} />
            <Button type="submit" disabled={isResolving}>
              {submittingIntent === RefundResolutionIntent.Approve
                ? "Approving…"
                : `Approve and refund ${formatPrice(request.refundableAmount)}`}
            </Button>
          </Form>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid grid-cols-2 gap-4 text-sm md:grid-cols-4">
          <Fact label="Purchased">{formatDate(request.purchasedAt)}</Fact>
          <Fact label="Amount paid">{formatPrice(request.amountPaid)}</Fact>
          <Fact label="Refundable amount">
            {formatPrice(request.refundableAmount)}
          </Fact>
          <Fact label="Requested">{formatDate(request.requestedAt)}</Fact>
          <Fact label="Watched">
            {formatDuration(
              Math.round(request.watchedSeconds / 60),
              true,
              false,
              false
            )}
          </Fact>
          <Fact label="Completed lessons">
            {request.completedLessonCount} of {request.lessonCount}
          </Fact>
        </dl>
        <div>
          <h3 className="text-xs uppercase text-muted-foreground">Reason</h3>
          <p className="whitespace-pre-wrap text-sm">{request.reason}</p>
        </div>
        <div>
          <h3 className="text-xs uppercase text-muted-foreground">
            Earlier refund requests
          </h3>
          {request.earlierRequests.length === 0 ? (
            <p className="text-sm text-muted-foreground">None</p>
          ) : (
            <ul className="text-sm">
              {request.earlierRequests.map((earlier) => (
                <li key={earlier.id}>
                  {earlier.courseTitle}: requested{" "}
                  {formatDate(earlier.requestedAt)}
                  {" — "}
                  {resolutionLabel(earlier.status)}
                  {earlier.amountRefunded !== null &&
                    ` (${formatPrice(earlier.amountRefunded)} refunded)`}
                  {earlier.declineNote && (
                    <p className="whitespace-pre-wrap text-muted-foreground">
                      Note: {earlier.declineNote}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
        <Form method="post" className="space-y-2 border-t pt-4">
          <input
            type="hidden"
            name="intent"
            value={RefundResolutionIntent.Decline}
          />
          <input type="hidden" name="refundRequestId" value={request.id} />
          <Label htmlFor={`decline-note-${request.id}`}>
            Decline with a note to the learner
          </Label>
          <Textarea
            id={`decline-note-${request.id}`}
            name="note"
            rows={3}
            placeholder="For example: withdrawn at your request."
            aria-invalid={noteError ? true : undefined}
          />
          {noteError && <p className="text-sm text-destructive">{noteError}</p>}
          <Button type="submit" variant="outline" disabled={isResolving}>
            {submittingIntent === RefundResolutionIntent.Decline
              ? "Declining…"
              : "Decline"}
          </Button>
        </Form>
      </CardContent>
    </Card>
  );
}

export default function AdminRefunds({ loaderData }: Route.ComponentProps) {
  const { refundRequests } = loaderData;

  return (
    <div className="mx-auto max-w-7xl p-6 lg:p-8">
      <nav className="mb-6 text-sm text-muted-foreground">
        <Link to="/" className="hover:text-foreground">
          Home
        </Link>
        <span className="mx-2">/</span>
        <span className="text-foreground">Refund Requests</span>
      </nav>

      <div className="mb-8">
        <h1 className="text-3xl font-bold">Refund Requests</h1>
        <p className="mt-1 text-muted-foreground">
          Pending requests, oldest first
        </p>
      </div>

      {refundRequests.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center">
            <Receipt className="mx-auto mb-3 size-10 text-muted-foreground" />
            <p className="text-muted-foreground">No pending refund requests.</p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-4">
          {refundRequests.map((request) => (
            <RefundRequestCard key={request.id} request={request} />
          ))}
        </div>
      )}
    </div>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let title = "Something went wrong";
  let message = "An unexpected error occurred while loading refund requests.";

  if (isRouteErrorResponse(error)) {
    if (error.status === 401) {
      title = "Sign in required";
      message =
        typeof error.data === "string"
          ? error.data
          : "Please select a user from the DevUI panel.";
    } else if (error.status === 403) {
      title = "Access denied";
      message =
        typeof error.data === "string"
          ? error.data
          : "Only admins can access this page.";
    } else {
      title = `Error ${error.status}`;
      message = typeof error.data === "string" ? error.data : error.statusText;
    }
  }

  return (
    <div className="flex min-h-[50vh] items-center justify-center p-6">
      <div className="text-center">
        <AlertTriangle className="mx-auto mb-4 size-12 text-muted-foreground" />
        <h1 className="mb-2 text-2xl font-bold">{title}</h1>
        <p className="mb-6 text-muted-foreground">{message}</p>
        <Link to="/admin/refunds">
          <Button>Back to refund requests</Button>
        </Link>
      </div>
    </div>
  );
}
