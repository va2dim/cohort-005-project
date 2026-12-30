import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId } from "~/lib/session";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { action, loader } from "./admin.refunds";

type LoaderArgs = Parameters<typeof loader>[0];
type ActionArgs = Parameters<typeof action>[0];

let base: ReturnType<typeof seedBaseData>;
let admin: typeof schema.users.$inferSelect;
let refundRequestId: number;

async function requestAs(userId: number | null, body?: FormData) {
  const headers = new Headers();
  if (userId !== null) {
    const cookie = await setCurrentUserId(new Request("http://test"), userId);
    headers.set("Cookie", cookie.split(";")[0]);
  }
  return new Request("http://test/admin/refunds", {
    method: body ? "POST" : "GET",
    headers,
    body,
  });
}

function approveForm(id: number) {
  const form = new FormData();
  form.set("intent", "approve");
  form.set("refundRequestId", String(id));
  return form;
}

function declineForm(id: number, note?: string) {
  const form = new FormData();
  form.set("intent", "decline");
  form.set("refundRequestId", String(id));
  if (note !== undefined) form.set("note", note);
  return form;
}

async function statusOf(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error && typeof error === "object" && "init" in error) {
      const init = error.init as { status?: number } | null;
      return init?.status;
    }
    throw error;
  }
  return 200;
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
  const purchase = testDb
    .insert(schema.purchases)
    .values({
      userId: base.user.id,
      courseId: base.course.id,
      amountPaid: 4900,
    })
    .returning()
    .get();
  testDb
    .insert(schema.enrollments)
    .values({ userId: base.user.id, courseId: base.course.id })
    .run();
  refundRequestId = testDb
    .insert(schema.refundRequests)
    .values({ purchaseId: purchase.id, reason: "Not for me after all." })
    .returning()
    .get().id;
});

describe("admin refunds screen", () => {
  it("is for Admins only", async () => {
    const load = async (userId: number | null) =>
      statusOf(loader({ request: await requestAs(userId) } as LoaderArgs));

    expect(await load(null)).toBe(401);
    expect(await load(base.user.id)).toBe(403);
    expect(await load(base.instructor.id)).toBe(403);
    expect(await load(admin.id)).toBe(200);
  });

  it("lets only Admins approve", async () => {
    const approve = async (userId: number | null) =>
      statusOf(
        action({
          request: await requestAs(userId, approveForm(refundRequestId)),
        } as ActionArgs)
      );

    expect(await approve(null)).toBe(401);
    expect(await approve(base.user.id)).toBe(403);
    expect(await approve(base.instructor.id)).toBe(403);
    expect(testDb.select().from(schema.refundRequests).get()?.status).toBe(
      schema.RefundRequestStatus.Pending
    );
  });

  it("approves and logs the confirmation email with the support contact", async () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await action({
      request: await requestAs(admin.id, approveForm(refundRequestId)),
    } as ActionArgs);

    expect(testDb.select().from(schema.refundRequests).get()).toMatchObject({
      status: schema.RefundRequestStatus.Approved,
      amountRefunded: 4900,
      resolvedByUserId: admin.id,
    });
    const logged = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("to=test@example.com");
    expect(logged).toContain("help@cadence.example");

    log.mockRestore();
    vi.unstubAllEnvs();
  });

  it("refuses to resolve a request twice", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const approve = async () =>
      statusOf(
        action({
          request: await requestAs(admin.id, approveForm(refundRequestId)),
        } as ActionArgs)
      );

    expect(await approve()).toBe(200);
    expect(await approve()).toBe(409);
    vi.restoreAllMocks();
  });

  it("lets only Admins decline", async () => {
    const decline = async (userId: number | null) =>
      statusOf(
        action({
          request: await requestAs(
            userId,
            declineForm(refundRequestId, "No refund.")
          ),
        } as ActionArgs)
      );

    expect(await decline(null)).toBe(401);
    expect(await decline(base.user.id)).toBe(403);
    expect(await decline(base.instructor.id)).toBe(403);
    expect(testDb.select().from(schema.refundRequests).get()?.status).toBe(
      schema.RefundRequestStatus.Pending
    );
  });

  it("requires a note to decline", async () => {
    for (const note of [undefined, "", "   "]) {
      const result = await action({
        request: await requestAs(admin.id, declineForm(refundRequestId, note)),
      } as ActionArgs);

      expect(result).toMatchObject({
        init: { status: 400 },
        data: { errors: { note: expect.any(String) } },
      });
    }
    expect(testDb.select().from(schema.refundRequests).get()?.status).toBe(
      schema.RefundRequestStatus.Pending
    );
  });

  it("declines and logs the note with the support contact", async () => {
    vi.stubEnv("SUPPORT_EMAIL", "help@cadence.example");
    const log = vi.spyOn(console, "log").mockImplementation(() => {});

    await action({
      request: await requestAs(
        admin.id,
        declineForm(refundRequestId, "Withdrawn at your request.")
      ),
    } as ActionArgs);

    expect(testDb.select().from(schema.refundRequests).get()).toMatchObject({
      status: schema.RefundRequestStatus.Declined,
      amountRefunded: null,
      resolvedByUserId: admin.id,
    });
    const logged = log.mock.calls.map((call) => String(call[0])).join("\n");
    expect(logged).toContain("to=test@example.com");
    expect(logged).toContain("Withdrawn at your request.");
    expect(logged).toContain("help@cadence.example");

    log.mockRestore();
    vi.unstubAllEnvs();
  });

  it("refuses to decline a request that is already resolved", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    await action({
      request: await requestAs(admin.id, approveForm(refundRequestId)),
    } as ActionArgs);

    expect(
      await statusOf(
        action({
          request: await requestAs(
            admin.id,
            declineForm(refundRequestId, "Too late.")
          ),
        } as ActionArgs)
      )
    ).toBe(409);
    vi.restoreAllMocks();
  });
});
