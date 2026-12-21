/** A state category, as track0's workflow uses them. */
export type ImportedCategory =
  "backlog" | "unstarted" | "started" | "completed" | "canceled";

export interface ImportedComment {
  authorEmail: string | null;
  authorName: string | null;
  /** Markdown. */
  body: string;
  createdAt: Date;
}

/** One issue from any source, in track0's terms. */
export interface ImportedIssue {
  assigneeEmail: string | null;
  canceledAt: Date | null;
  comments: ImportedComment[];
  completedAt: Date | null;
  createdAt: Date;
  /** Markdown. */
  description: string | null;
  /** YYYY-MM-DD */
  dueDate: string | null;
  estimate: number | null;
  /** The source's own id, used to skip it on a rerun. */
  externalId: string;
  /** Such as ENG-12 or PROJ-7. */
  identifier: string;
  labels: string[];
  parentExternalId: string | null;
  /** 0 none, 1 urgent, 2 high, 3 medium, 4 low. */
  priority: number;
  startedAt: Date | null;
  stateCategory: ImportedCategory;
  stateName: string;
  title: string;
  url: string | null;
}

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** A source hands over issues a page at a time. */
export type IssuePages = AsyncIterable<ImportedIssue[]>;

/** Thrown for problems the person can fix, like a wrong key or project. */
export class ImportProblem extends Error {
  override name = "ImportProblem";
}

export interface FetchedPage<Cursor> {
  items: ImportedIssue[];
  /** Where the next page starts, or null after the last one. */
  next: Cursor | null;
}

/**
 * Walks a source's pages one at a time. Each request needs the cursor
 * from the page before it, so the pages can't be fetched in parallel.
 */
export async function* pagesFrom<Cursor>(
  fetchPage: (cursor: Cursor | null) => Promise<FetchedPage<Cursor>>,
  cursor: Cursor | null
): IssuePages {
  const page = await fetchPage(cursor);
  yield page.items;
  if (page.next !== null) {
    yield* pagesFrom(fetchPage, page.next);
  }
}
