import { describe, it, expect, beforeEach, vi } from "vitest";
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

import { action as purchaseAction } from "./courses.$slug.purchase";
import { loader as coursePageLoader } from "./courses.$slug";
import { action as refundAction } from "./courses.$slug.refund";

type PurchaseArgs = Parameters<typeof purchaseAction>[0];
type CoursePageArgs = Parameters<typeof coursePageLoader>[0];
type RefundArgs = Parameters<typeof refundAction>[0];

let base: ReturnType<typeof seedBaseData>;
let lesson: typeof schema.lessons.$inferSelect;

async function cookieFor(userId: number) {
  const cookie = await setCurrentUserId(new Request("http://test"), userId);
  return cookie.split(";")[0];
}

async function settle(promise: Promise<unknown>) {
  try {
    return await promise;
  } catch (thrown) {
    return thrown;
  }
}

async function buy() {
  const form = new FormData();
  form.set("intent", "confirm-purchase");
  return settle(
    purchaseAction({
      request: new Request("http://test/courses/test-course/purchase", {
        method: "POST",
        headers: { Cookie: await cookieFor(base.user.id) },
        body: form,
      }),
      params: { slug: base.course.slug },
    } as unknown as PurchaseArgs)
  );
}

async function loadCoursePage() {
  return coursePageLoader({
    request: new Request("http://test/courses/test-course", {
      headers: { Cookie: await cookieFor(base.user.id) },
    }),
    params: { slug: base.course.slug },
  } as unknown as CoursePageArgs);
}

async function askForRefund() {
  const form = new FormData();
  form.set("reason", "It was not what I expected at all.");
  return settle(
    refundAction({
      request: new Request("http://test/courses/test-course/refund", {
        method: "POST",
        headers: { Cookie: await cookieFor(base.user.id) },
        body: form,
      }),
      params: { slug: base.course.slug },
    } as unknown as RefundArgs)
  );
}

beforeEach(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  testDb = createTestDb();
  base = seedBaseData(testDb);
  const courseModule = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module", position: 1 })
    .returning()
    .get();
  lesson = testDb
    .insert(schema.lessons)
    .values({ moduleId: courseModule.id, title: "Lesson 1", position: 1 })
    .returning()
    .get();
  testDb
    .insert(schema.lessons)
    .values([
      { moduleId: courseModule.id, title: "Lesson 2", position: 2 },
      { moduleId: courseModule.id, title: "Lesson 3", position: 3 },
      { moduleId: courseModule.id, title: "Lesson 4", position: 4 },
    ])
    .run();
  const admin = testDb
    .insert(schema.users)
    .values({
      name: "Admin",
      email: "admin@example.com",
      role: schema.UserRole.Admin,
    })
    .returning()
    .get();

  // Bought, finished one lesson, asked for a refund, and got it.
  await buy();
  testDb
    .insert(schema.lessonProgress)
    .values({
      userId: base.user.id,
      lessonId: lesson.id,
      status: schema.LessonProgressStatus.Completed,
    })
    .run();
  await askForRefund();
  const request = testDb.select().from(schema.refundRequests).get();
  if (!request) throw new Error("expected a Refund Request");
  approveRefundRequest(request.id, admin.id);
});

describe("buying a course again after a Refund", () => {
  it("brings back the learner's Course Progress", async () => {
    expect((await loadCoursePage()).enrolled).toBe(false);

    await buy();

    const page = await loadCoursePage();
    expect(page.enrolled).toBe(true);
    expect(page.lessonProgressMap).toEqual({
      [lesson.id]: schema.LessonProgressStatus.Completed,
    });
    expect(page.progress).toBe(25);
  });

  it("hides the refund option on the course page", async () => {
    await buy();

    expect((await loadCoursePage()).refundEligibility).toBeNull();
  });

  it("refuses a Refund Request for the new purchase with 403", async () => {
    await buy();

    const refusal = await askForRefund();

    expect(refusal).toMatchObject({ init: { status: 403 } });
    expect(testDb.select().from(schema.refundRequests).all()).toHaveLength(1);
  });
});
