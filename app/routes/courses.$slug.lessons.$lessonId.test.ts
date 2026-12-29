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

import { action, loader } from "./courses.$slug.lessons.$lessonId";
import { action as videoTrackingAction } from "./api.video-tracking";

type LoaderArgs = Parameters<typeof loader>[0];
type ActionArgs = Parameters<typeof action>[0];
type VideoTrackingArgs = Parameters<typeof videoTrackingAction>[0];

let base: ReturnType<typeof seedBaseData>;
let lessonId: number;
let refundRequestId: number;

async function cookieFor(userId: number) {
  const cookie = await setCurrentUserId(new Request("http://test"), userId);
  return cookie.split(";")[0];
}

async function lessonRequest(userId: number, body?: FormData) {
  return new Request(`http://test/courses/test-course/lessons/${lessonId}`, {
    method: body ? "POST" : "GET",
    headers: { Cookie: await cookieFor(userId) },
    body,
  });
}

function params() {
  return { slug: base.course.slug, lessonId: String(lessonId) };
}

async function load(userId: number) {
  return loader({
    request: await lessonRequest(userId),
    params: params(),
  } as unknown as LoaderArgs);
}

async function act(userId: number, intent: string) {
  const form = new FormData();
  form.set("intent", intent);
  return action({
    request: await lessonRequest(userId, form),
    params: params(),
  } as unknown as ActionArgs);
}

async function trackVideo(userId: number) {
  return videoTrackingAction({
    request: new Request("http://test/api/video-tracking", {
      method: "POST",
      headers: {
        Cookie: await cookieFor(userId),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ lessonId, eventType: "play", positionSeconds: 5 }),
    }),
    params: {},
  } as unknown as VideoTrackingArgs);
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    if (error && typeof error === "object" && "init" in error) {
      const { data, init } = error as {
        data: unknown;
        init: { status?: number } | null;
      };
      return { status: init?.status, message: String(data) };
    }
    throw error;
  }
  return null;
}

function progressRows() {
  return testDb.select().from(schema.lessonProgress).all();
}

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
  const mod = testDb
    .insert(schema.modules)
    .values({ courseId: base.course.id, title: "Module 1", position: 1 })
    .returning()
    .get();
  lessonId = testDb
    .insert(schema.lessons)
    .values({
      moduleId: mod.id,
      title: "Lesson 1",
      content: "Secret lesson body",
      position: 1,
    })
    .returning()
    .get().id;
  testDb
    .insert(schema.enrollments)
    .values({ userId: base.user.id, courseId: base.course.id })
    .run();
  testDb
    .insert(schema.lessonProgress)
    .values({
      userId: base.user.id,
      lessonId,
      status: schema.LessonProgressStatus.InProgress,
    })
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
  refundRequestId = testDb
    .insert(schema.refundRequests)
    .values({ purchaseId: purchase.id, reason: "Not what I expected." })
    .returning()
    .get().id;
});

describe("lesson page while a Refund Request is pending", () => {
  it("shows the paused message with the support contact instead of the lesson", async () => {
    const page = await load(base.user.id);

    expect(page.contentHtml).toBeNull();
    expect(page.refundRequestPendingMessage).toContain("access is paused");
    expect(page.refundRequestPendingMessage).toContain(getSupportEmail());
  });

  it("refuses marking the lesson complete, with the paused message", async () => {
    const refused = await refusal(act(base.user.id, "mark-complete"));

    expect(refused?.status).toBe(403);
    expect(refused?.message).toContain(getSupportEmail());
    expect(progressRows()).toMatchObject([
      { status: schema.LessonProgressStatus.InProgress },
    ]);
  });

  it("refuses quiz submissions", async () => {
    const refused = await refusal(act(base.user.id, "submit-quiz"));

    expect(refused?.status).toBe(403);
  });

  it("refuses video tracking", async () => {
    const refused = await refusal(trackVideo(base.user.id));

    expect(refused?.status).toBe(403);
    expect(testDb.select().from(schema.videoWatchEvents).all()).toEqual([]);
  });

  it("still lets the owning instructor use the lesson", async () => {
    const page = await load(base.instructor.id);

    expect(page.contentHtml).toContain("Secret lesson body");
    expect(page.refundRequestPendingMessage).toBeNull();
  });
});

describe("lesson page once the Refund Request is declined", () => {
  beforeEach(() => {
    testDb
      .update(schema.refundRequests)
      .set({ status: schema.RefundRequestStatus.Declined })
      .run();
  });

  it("shows the lesson again with progress intact", async () => {
    const page = await load(base.user.id);

    expect(page.refundRequestPendingMessage).toBeNull();
    expect(page.contentHtml).toContain("Secret lesson body");
    expect(page.lessonProgressMap).toEqual({
      [lessonId]: schema.LessonProgressStatus.InProgress,
    });
  });

  it("accepts lesson actions again", async () => {
    await act(base.user.id, "mark-complete");

    expect(progressRows()).toMatchObject([
      { status: schema.LessonProgressStatus.Completed },
    ]);
  });
});

describe("lesson page once the Refund Request is approved", () => {
  beforeEach(() => {
    testDb
      .update(schema.refundRequests)
      .set({ status: schema.RefundRequestStatus.Approved })
      .run();
    testDb.delete(schema.enrollments).run();
  });

  it("refuses lesson actions", async () => {
    const refused = await refusal(act(base.user.id, "mark-complete"));

    expect(refused?.status).toBe(403);
  });

  it("refuses video tracking", async () => {
    const refused = await refusal(trackVideo(base.user.id));

    expect(refused?.status).toBe(403);
  });
});
