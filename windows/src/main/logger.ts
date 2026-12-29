import { LogEntry } from './types';

const MAX_LOGS = 400;

export class TeleflixLogger {
  private entries: LogEntry[] = [];

  log(tag: string, message: string): void {
    const entry: LogEntry = {
      timestamp: new Date().toISOString().slice(11, 19),
      tag,
      message
    };
    this.entries.push(entry);
    if (this.entries.length > MAX_LOGS) {
      this.entries.shift();
    }
    console.log(`[${entry.timestamp}] [${tag}] ${message}`);
  }

  getLogs(): LogEntry[] {
    return [...this.entries];
  }

  clear(): void {
    this.entries = [];
  }
}
