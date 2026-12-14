/** A row as the database returns it. */
export type Row = Record<string, unknown>

export interface SqlExecutor {
  /** Run a statement and return its rows. Placeholders are `?`. */
  all(text: string, params: readonly unknown[]): Promise<Row[]>
  /** Run a statement and return how many rows it changed. */
  run(text: string, params: readonly unknown[]): Promise<number>
}

/**
 * What the shared store needs from a database: statements, and a transaction
 * that only one writer is inside at a time as far as this database is
 * concerned. Writing a driver for another client is implementing this.
 */
export interface SqlDriver extends SqlExecutor {
  readonly dialect: 'sqlite' | 'postgres'
  /**
   * Run `fn` in a write transaction: committed when it returns, rolled back
   * when it throws, and the error is thrown on.
   */
  transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T>
  close(): Promise<void>
}
