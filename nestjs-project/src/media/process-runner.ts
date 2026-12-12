import { spawn } from 'node:child_process';
import { Injectable } from '@nestjs/common';

// Only the tail of stderr is kept: a long transcode can log for hours, and the
// last lines are the ones that explain a failure.
const STDERR_TAIL_BYTES = 16 * 1024;

export interface ProcessOutput {
  stdout: string;
  stderr: string;
}

export interface RunOptions {
  timeoutMs: number;
}

export class ProcessFailedError extends Error {
  constructor(
    readonly command: string,
    readonly exitCode: number | null,
    readonly signal: NodeJS.Signals | null,
    readonly timedOut: boolean,
    readonly stderr: string,
  ) {
    super(
      ProcessFailedError.describe(command, exitCode, signal, timedOut, stderr),
    );
    this.name = 'ProcessFailedError';
  }

  private static describe(
    command: string,
    exitCode: number | null,
    signal: NodeJS.Signals | null,
    timedOut: boolean,
    stderr: string,
  ): string {
    const reason = timedOut
      ? 'timed out'
      : exitCode !== null
        ? `exited with code ${exitCode}`
        : `was killed by ${signal}`;
    const lastLine = stderr.trim().split('\n').pop();
    return lastLine
      ? `${command} ${reason}: ${lastLine}`
      : `${command} ${reason}`;
  }
}

@Injectable()
export class ProcessRunner {
  run(
    command: string,
    args: readonly string[],
    { timeoutMs }: RunOptions,
  ): Promise<ProcessOutput> {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
      const stdout: Buffer[] = [];
      let stderr = '';
      let timedOut = false;

      const timer = setTimeout(() => {
        timedOut = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString()).slice(-STDERR_TAIL_BYTES);
      });

      child.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });

      child.on('close', (exitCode, signal) => {
        clearTimeout(timer);
        if (exitCode === 0 && !timedOut) {
          resolve({ stdout: Buffer.concat(stdout).toString(), stderr });
          return;
        }
        reject(
          new ProcessFailedError(command, exitCode, signal, timedOut, stderr),
        );
      });
    });
  }
}
