export interface Span {
  end: number;
  start: number;
}

/** A mistake in the query, with where it is so the UI can point at it. */
export class TqlError extends Error {
  readonly end: number;
  readonly start: number;

  constructor(message: string, span: Span) {
    super(message);
    this.name = "TqlError";
    this.start = span.start;
    this.end = span.end;
  }
}
