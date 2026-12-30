export type Email = { to: string; subject: string; body: string };

/**
 * There is no mail transport yet, so emails go to the server log.
 */
export function logEmail(email: Email) {
  console.log(`[email] to=${email.to} subject=${email.subject}\n${email.body}`);
}
