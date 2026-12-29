import { describe, it, expect, beforeEach, vi } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId } from "~/lib/session";
import { getSupportEmail } from "~/lib/support.server";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { loader } from "./courses.$slug";

type LoaderArgs = Parameters<typeof loader>[0];

let base: ReturnType<typeof seedBaseData>;

async function load(userId: number) {
  const cookie = await setCurrentUserId(new Request("http://test"), userId);
  return loader({
    request: new Request("http://test/courses/test-course", {
      headers: { Cookie: cookie.split(";")[0] },
    }),
    params: { slug: base.course.slug },
  } as unknown as LoaderArgs);
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
  testDb
    .insert(schema.enrollments)
    .values({ userId: base.user.id, courseId: base.course.id })
    .run();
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
    .insert(schema.refundRequests)
    .values({ purchaseId: purchase.id, reason: "Not what I expected." })
    .run();
});

describe("course page", () => {
  it("shows the paused message with the support contact while a Refund Request is pending", async () => {
    const page = await load(base.user.id);

    expect(page.refundRequestPendingMessage).toContain("access is paused");
    expect(page.refundRequestPendingMessage).toContain(getSupportEmail());
  });

  it("shows no paused message once the request is declined", async () => {
    testDb
      .update(schema.refundRequests)
      .set({ status: schema.RefundRequestStatus.Declined })
      .run();

    const page = await load(base.user.id);

    expect(page.refundRequestPendingMessage).toBeNull();
  });
});
