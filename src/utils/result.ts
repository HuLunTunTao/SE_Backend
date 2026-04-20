export type Result<T, E> =
  | { ok: true; value: T; }
  | { ok: false; error: E; };

export function unimplemented(): never {
  throw new Error("unimplemented");
}