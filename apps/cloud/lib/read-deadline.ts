// This bounds the caller's wait, not a running operation. Only use for reads
// or setup that cannot dispatch a mutation after the caller has returned.
export class ReadTimeout extends Error {
  constructor() { super('Read timed out'); }
}

export async function withinReadDeadline<T>(read: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([read, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ReadTimeout()), milliseconds);
    })]);
  } finally {
    clearTimeout(timer);
  }
}
