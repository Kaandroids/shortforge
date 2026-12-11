/** Where the signed-in state of the first user is kept for the run; removed by the global teardown. */
export const adminStorageState = 'test-results/.auth/admin.json';

export const limitUsedUp =
  "the e2e admin's sign-in limit is used up; restart the stack or wait 15 minutes";

/** Throws a clear error when a sign-in as the e2e admin was refused by the limit. */
export function failOnLimit(status: number): void {
  if (status === 429) throw new Error(limitUsedUp);
}
