// The support contact: the one platform address learners are told to write
// to — in the frozen-access message and in every refund email. Configure it
// with SUPPORT_EMAIL. Outside production it defaults to the seeded Admin
// (scripts/seed.ts); in production a missing address is a configuration error.

const DEV_SUPPORT_EMAIL = "alex.rivera@ralph.dev";

export function getSupportEmail(): string {
  const configured = process.env.SUPPORT_EMAIL;
  if (configured) return configured;

  if (process.env.NODE_ENV === "production") {
    throw new Error("SUPPORT_EMAIL must be set in production.");
  }

  return DEV_SUPPORT_EMAIL;
}
