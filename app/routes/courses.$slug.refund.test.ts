import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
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

import { action } from "./courses.$slug.refund";

type ActionArgs = Parameters<typeof action>[0];

let base: ReturnType<typeof seedBaseData>;

beforeEach(() => {
  testDb = createTestDb();
  base = seedBaseData(testDb);
  testDb
    .insert(schema.enrollments)
    .values({ userId: base.user.id, courseId: base.course.id })
    .run();
  testDb
    .insert(schema.purchases)
    .values({
      userId: base.user.id,
      courseId: base.course.id,
      amountPaid: 4900,
    })
    .run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("requesting a refund", () => {
  it("emails the learner the support contact", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const cookie = await setCurrentUserId(
      new Request("http://test"),
      base.user.id
    );
    const form = new FormData();
    form.set("reason", "It was not what I expected at all.");

    await action({
      request: new Request("http://test/courses/test-course/refund", {
        method: "POST",
        headers: { Cookie: cookie.split(";")[0] },
        body: form,
      }),
      params: { slug: base.course.slug },
    } as unknown as ActionArgs);

    const email = log.mock.calls.map((c) => String(c[0])).join("\n");
    expect(email).toContain(`to=${base.user.email}`);
    expect(email).toContain(getSupportEmail());
  });
});
