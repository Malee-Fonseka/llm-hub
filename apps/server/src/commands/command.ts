/** Ends a command with a message for the person who gave it. */
export class CommandError extends Error {}

export interface CommandContext {
  readonly databaseFile: string;
  readonly backupFolder: string;
  readonly totpKey: string;
  /** The folder with the `.sql` files. */
  readonly migrations: string;
  /** Writes a line to the terminal. */
  readonly say: (text: string) => void;
}
