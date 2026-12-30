import { describe, it, expect, vi, beforeEach } from "vitest";
import { createTestDb, seedBaseData } from "~/test/setup";
import * as schema from "~/db/schema";
import { setCurrentUserId, setDevCountry } from "~/lib/session";

let testDb: ReturnType<typeof createTestDb>;

vi.mock("~/db", () => ({
  get db() {
    return testDb;
  },
}));

import { getAccess, requireContentAccess } from "./access.server";
import { approveRefundRequest } from "./refund-resolutions.server";
import { getSupportEmail } from "./support.server";

function cookieFrom(setCookie: string) {
  return setCookie.split(";")[0] ?? "";
}

async function requestAs(userId: number, country: string | null = null) {
  const signedIn = new Request("http://test/", {
    headers: {
      Cookie: cookieFrom(
        await setCurrentUserId(new Request("http://test/"), userId)
      ),
    },
  });
  if (!country) return signedIn;
  return new Request("http://test/", {
    headers: { Cookie: cookieFrom(await setDevCountry(signedIn, country)) },
  });
}

let base: ReturnType<typeof seedBaseData>;

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
});

function enroll(userId: number, courseId: number) {
  testDb.insert(schema.enrollments).values({ userId, courseId }).run();
}

describe("getAccess", () => {
  it("gives an enrolled student the course content", async () => {
    enroll(base.user.id, base.course.id);

    const access = await getAccess(
      await requestAs(base.user.id),
      base.course.id
    );

    expect(access).toMatchObject({
      enrolled: true,
      isStaff: false,
      pppBlocked: false,
      canViewContent: true,
    });
  });

  it("denies a student who is not enrolled", async () => {
    const access = await getAccess(
      await requestAs(base.user.id),
      base.course.id
    );

    expect(access).toMatchObject({ enrolled: false, canViewContent: false });
  });

  it("denies a signed-out visitor", async () => {
    const access = await getAccess(new Request("http://test/"), base.course.id);

    expect(access).toMatchObject({ userId: null, canViewContent: false });
  });

  it("lets the owning instructor in without an enrollment", async () => {
    const access = await getAccess(
      await requestAs(base.instructor.id),
      base.course.id
    );

    expect(access).toMatchObject({
      isOwningInstructor: true,
      isStaff: true,
      enrolled: false,
      canViewContent: true,
    });
  });

  it("lets an admin in without an enrollment", async () => {
    const admin = testDb
      .insert(schema.users)
      .values({
        name: "Admin",
        email: "admin@example.com",
        role: schema.UserRole.Admin,
      })
      .returning()
      .get();

    const access = await getAccess(await requestAs(admin.id), base.course.id);

    expect(access).toMatchObject({
      isAdmin: true,
      isStaff: true,
      canViewContent: true,
    });
  });

  describe("with a discounted (PPP) purchase", () => {
    beforeEach(() => {
      testDb
        .update(schema.courses)
        .set({ price: 10000, pppEnabled: true })
        .run();
      enroll(base.user.id, base.course.id);
      testDb
        .insert(schema.purchases)
        .values({
          userId: base.user.id,
          courseId: base.course.id,
          amountPaid: 5000,
          country: "IN",
        })
        .run();
    });

    it("blocks the student from another country", async () => {
      const access = await getAccess(
        await requestAs(base.user.id, "US"),
        base.course.id
      );

      expect(access).toMatchObject({
        enrolled: true,
        pppBlocked: true,
        pppBlockedCountry: "US",
        pppPurchaseCountry: "IN",
        canViewContent: false,
      });
    });

    it("lets the student in from the purchase country", async () => {
      const access = await getAccess(
        await requestAs(base.user.id, "IN"),
        base.course.id
      );

      expect(access).toMatchObject({ pppBlocked: false, canViewContent: true });
    });
  });

  describe("with a pending Refund Request", () => {
    let refundRequestId: number;

    beforeEach(() => {
      enroll(base.user.id, base.course.id);
      const purchase = testDb
        .insert(schema.purchases)
        .values({
          userId: base.user.id,
          courseId: base.course.id,
          amountPaid: 4900,
        })
        .returning()
        .get();
      refundRequestId = testDb
        .insert(schema.refundRequests)
        .values({ purchaseId: purchase.id, reason: "Not what I expected." })
        .returning()
        .get().id;
    });

    it("pauses the learner's access to the content", async () => {
      const access = await getAccess(
        await requestAs(base.user.id),
        base.course.id
      );

      expect(access).toMatchObject({
        enrolled: true,
        refundRequestPending: true,
        canViewContent: false,
      });
    });

    it("refuses content actions with the paused message and support contact", async () => {
      const error = await requireContentAccess(
        await requestAs(base.user.id),
        base.course.id
      ).catch((e) => e);

      expect(error.init.status).toBe(403);
      expect(error.data).toContain("access is paused");
      expect(error.data).toContain(getSupportEmail());
    });

    it("gives access back once the request is declined", async () => {
      testDb
        .update(schema.refundRequests)
        .set({ status: schema.RefundRequestStatus.Declined })
        .run();

      const access = await getAccess(
        await requestAs(base.user.id),
        base.course.id
      );

      expect(access).toMatchObject({
        enrolled: true,
        refundRequestPending: false,
        canViewContent: true,
      });
    });

    it("leaves no access once the request is approved", async () => {
      approveRefundRequest(refundRequestId, base.instructor.id);

      const access = await getAccess(
        await requestAs(base.user.id),
        base.course.id
      );

      expect(access).toMatchObject({
        enrolled: false,
        refundRequestPending: false,
        canViewContent: false,
      });
    });

    it("does not affect the owning instructor", async () => {
      const access = await getAccess(
        await requestAs(base.instructor.id),
        base.course.id
      );

      expect(access).toMatchObject({
        refundRequestPending: false,
        canViewContent: true,
      });
    });
  });
});
