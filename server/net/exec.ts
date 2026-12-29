import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

// execFile, not exec: arguments are never parsed by a shell.
export const run = promisify(execFile);
