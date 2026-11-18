import "server-only";
// Bounds how long a request waits for one email (MAIL_SEND_BUDGET_MS).

/** Runs send, rejecting when it has not finished within ms. */
export async function withinBudget(ms: number, send: () => Promise<void>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("mail_timeout")), ms);
  });
  try {
    await Promise.race([send(), timeout]);
  } finally {
    clearTimeout(timer);
  }
}
