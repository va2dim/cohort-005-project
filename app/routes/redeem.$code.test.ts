import { describe, it, expect, beforeEach, vi } from "vitest";
import { eq } from "drizzle-orm";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId } from "~/lib/session";
import { approveRefundRequest } from "~/lib/refund-resolutions.server";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { action, loader } from "./redeem.$code";

type ActionArgs = Parameters<typeof action>[0];
type LoaderArgs = Parameters<typeof loader>[0];

const CODE = "seat-one";

let base: ReturnType<typeof seedBaseData>;
let teammate: typeof schema.users.$inferSelect;
let purchase: typeof schema.purchases.$inferSelect;

async function cookieFor(userId: number) {
  const cookie = await setCurrentUserId(new Request("http://test"), userId);
  return cookie.split(";")[0];
}

async function redeem(userId: number) {
  const form = new FormData();
  form.set("intent", "confirm-redeem");
  try {
    return await action({
      request: new Request(`http://test/redeem/${CODE}`, {
        method: "POST",
        headers: { Cookie: await cookieFor(userId) },
        body: form,
      }),
      params: { code: CODE },
    } as unknown as ActionArgs);
  } catch (thrown) {
    return thrown;
  }
}

async function load(userId: number) {
  return loader({
    request: new Request(`http://test/redeem/${CODE}`, {
      headers: { Cookie: await cookieFor(userId) },
    }),
    params: { code: CODE },
  } as unknown as LoaderArgs);
}

function teammateEnrollments() {
  return testDb
    .select()
    .from(schema.enrollments)
    .where(eq(schema.enrollments.userId, teammate.id))
    .all();
}

function requestRefund() {
  return testDb
    .insert(schema.refundRequests)
    .values({ purchaseId: purchase.id, reason: "Bought too many seats." })
    .returning()
    .get();
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
  teammate = testDb
    .insert(schema.users)
    .values({
      name: "Teammate",
      email: "teammate@example.com",
      role: schema.UserRole.Student,
    })
    .returning()
    .get();
  const team = testDb.insert(schema.teams).values({}).returning().get();
  purchase = testDb
    .insert(schema.purchases)
    .values({
      userId: base.user.id,
      courseId: base.course.id,
      amountPaid: 9800,
    })
    .returning()
    .get();
  testDb
    .insert(schema.coupons)
    .values({
      teamId: team.id,
      courseId: base.course.id,
      code: CODE,
      purchaseId: purchase.id,
    })
    .run();
});

describe("redeeming a team seat", () => {
  it("enrolls the teammate", async () => {
    await redeem(teammate.id);

    expect(teammateEnrollments()).toHaveLength(1);
  });

  it("is refused while the team purchase has a pending Refund Request", async () => {
    requestRefund();

    const result = await redeem(teammate.id);

    expect(result).toMatchObject({ init: { status: 400 } });
    expect(teammateEnrollments()).toEqual([]);
    expect((await load(teammate.id)).seatUnavailable).toBe(true);
  });

  it("is refused once the team purchase has been refunded", async () => {
    const admin = testDb
      .insert(schema.users)
      .values({
        name: "Admin",
        email: "admin@example.com",
        role: schema.UserRole.Admin,
      })
      .returning()
      .get();
    approveRefundRequest(requestRefund().id, admin.id);

    const result = await redeem(teammate.id);

    expect(result).toMatchObject({ init: { status: 400 } });
    expect(teammateEnrollments()).toEqual([]);
    expect((await load(teammate.id)).seatUnavailable).toBe(true);
  });
});
