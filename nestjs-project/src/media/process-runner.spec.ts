import { EventEmitter } from 'node:events';
import { spawn } from 'node:child_process';
import { Test } from '@nestjs/testing';
import { ProcessFailedError, ProcessRunner } from './process-runner';

jest.mock('node:child_process', () => ({ spawn: jest.fn() }));

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  kill = jest.fn();
}

describe('ProcessRunner', () => {
  const spawnMock = spawn as unknown as jest.Mock;
  let child: FakeChild;
  let runner: ProcessRunner;

  beforeEach(async () => {
    child = new FakeChild();
    spawnMock.mockReset().mockReturnValue(child);
    const moduleRef = await Test.createTestingModule({
      providers: [ProcessRunner],
    }).compile();
    runner = moduleRef.get(ProcessRunner);
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('resolves with the collected stdout on exit code 0', async () => {
    const result = runner.run('ffprobe', ['-v', 'error'], { timeoutMs: 1000 });

    child.stdout.emit('data', Buffer.from('{"a":'));
    child.stdout.emit('data', Buffer.from('1}'));
    child.emit('close', 0, null);

    await expect(result).resolves.toEqual({ stdout: '{"a":1}', stderr: '' });
    expect(spawnMock).toHaveBeenCalledWith('ffprobe', ['-v', 'error'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  });

  it('rejects with the exit code and last stderr line on a non-zero exit', async () => {
    const result = runner.run('ffmpeg', [], { timeoutMs: 1000 });

    child.stderr.emit('data', Buffer.from('warning\nInvalid data found\n'));
    child.emit('close', 1, null);

    const error = (await result.catch((e: unknown) => e)) as ProcessFailedError;
    expect(error).toBeInstanceOf(ProcessFailedError);
    expect(error.exitCode).toBe(1);
    expect(error.timedOut).toBe(false);
    expect(error.message).toBe('ffmpeg exited with code 1: Invalid data found');
  });

  it('kills the process and rejects as timed out after the timeout', async () => {
    jest.useFakeTimers();
    const result = runner.run('ffmpeg', [], { timeoutMs: 1000 });

    jest.advanceTimersByTime(1000);
    expect(child.kill).toHaveBeenCalledWith('SIGKILL');
    child.emit('close', null, 'SIGKILL');

    const error = (await result.catch((e: unknown) => e)) as ProcessFailedError;
    expect(error.timedOut).toBe(true);
    expect(error.message).toBe('ffmpeg timed out');
  });

  it('rejects with the spawn error when the binary cannot start', async () => {
    const result = runner.run('ffmpeg', [], { timeoutMs: 1000 });
    const enoent = Object.assign(new Error('spawn ffmpeg ENOENT'), {
      code: 'ENOENT',
    });

    child.emit('error', enoent);

    await expect(result).rejects.toBe(enoent);
  });
});
