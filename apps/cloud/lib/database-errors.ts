const transient = new Set([
  'QUEUE_TIMEOUT', 'QUERY_TIMEOUT', 'CONNECT_TIMEOUT', 'CANCEL_UNANSWERED',
  'CONNECTION_CLOSED', 'CONNECTION_DESTROYED', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT',
  '53300', '57P01', '57P03', '57014',
]);

export function transientDatabaseCode(error: unknown): string | undefined {
  if (error instanceof Error && 'code' in error && typeof error.code === 'string' && transient.has(error.code)) {
    return error.code;
  }
}
