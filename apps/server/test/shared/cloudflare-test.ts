// Takes the place of `cloudflare:test` when the Worker's tests run on SQLite (vitest.shared.config.ts).

const missing = (): never => {
  throw new Error(
    "this test needs Cloudflare: add its file to the list in vitest.shared.config.ts",
  );
};
export const runInDurableObject = missing;

export const createScheduledController = <T>(options: T): T => options;

export function createExecutionContext() {
  const works: Promise<unknown>[] = [];
  return { works, waitUntil: (work: Promise<unknown>) => works.push(work) };
}
export async function waitOnExecutionContext({
  works,
}: ReturnType<typeof createExecutionContext>): Promise<void> {
  await Promise.allSettled(works);
}
