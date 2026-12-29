// The support contact: the one platform address learners are told to write
// to — in the paused-access message and in every refund email. Configure it
// with SUPPORT_EMAIL. In dev it points at the seeded Admin (scripts/seed.ts).

const DEV_SUPPORT_EMAIL = "alex.rivera@ralph.dev";

export function getSupportEmail(): string {
  return process.env.SUPPORT_EMAIL || DEV_SUPPORT_EMAIL;
}
