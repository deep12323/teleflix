import { LogEntry } from './types';

const MAX_LOGS = 800;
const TOKEN_REDACT_REGEX = /(token=)[^&\s]+/gi;

export class TeleflixLogger {
  private entries: LogEntry[] = [];

  log(tag: string, message: string, isError = false): void {
    const safeMessage = message.replace(TOKEN_REDACT_REGEX, '$1***');
    const entryError = isError || tag.includes(':ERR');
    const entry: LogEntry = {
      timestamp: new Date().toISOString().slice(11, 23),
      tag,
      message: safeMessage,
      ...(entryError ? { isError: true } : {})
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_LOGS) {
      this.entries.shift();
    }
    const line = `[${entry.timestamp}] [${tag}] ${safeMessage}`;
    if (entryError) {
      console.error(line);
    } else {
      console.log(line);
    }
  }

  getLogs(): LogEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries = [];
    this.log('TeleflixLogger', 'Logs cleared by user');
  }
}
