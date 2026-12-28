import postgres from 'postgres';

const transient = new Set([
  'QUEUE_TIMEOUT', 'QUERY_TIMEOUT', 'CONNECT_TIMEOUT', 'CANCEL_UNANSWERED',
  'CONNECTION_CLOSED', 'CONNECTION_DESTROYED', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN',
  '53300', '57P01', '57P03', '57014',
]);

export function transientDatabaseCode(error: unknown): string | undefined {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' && transient.has(error.code)) {
    return error.code;
  }
}

/** A rule of the database refused the change. The text of its `raise` is written for users. */
export function brokenDatabaseRule(error: unknown): boolean {
  return error instanceof postgres.PostgresError && error.routine === 'exec_stmt_raise';
}
