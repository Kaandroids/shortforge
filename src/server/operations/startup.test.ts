import { describe, expect, it, vi } from 'vitest';
import { runStartup, startupOrder, StartupAborted, type StartupSteps } from './startup.js';

function fakeSteps(calls: string[], onStep?: (name: string) => void): StartupSteps {
  return Object.fromEntries(
    startupOrder.map((name) => [
      name,
      (): Promise<void> => {
        calls.push(name);
        onStep?.(name);
        return Promise.resolve();
      },
    ]),
  ) as unknown as StartupSteps;
}

describe('startup order', () => {
  it('is config, database, settings, setup token, listener, scheduler', () => {
    expect(startupOrder).toEqual([
      'config',
      'database',
      'settings',
      'setupToken',
      'listen',
      'scheduler',
    ]);
  });
});

describe('runStartup', () => {
  it('runs every step once, in the fixed order', async () => {
    const calls: string[] = [];
    await runStartup(fakeSteps(calls), new AbortController().signal);
    expect(calls).toEqual([...startupOrder]);
  });

  it('waits for a step to finish before the next one starts', async () => {
    const calls: string[] = [];
    const steps = fakeSteps(calls);
    steps.database = async () => {
      calls.push('database:start');
      await new Promise((resolve) => setTimeout(resolve, 10));
      calls.push('database:end');
    };
    await runStartup(steps, new AbortController().signal);
    expect(calls.slice(0, 4)).toEqual(['config', 'database:start', 'database:end', 'settings']);
  });

  it('stops before the next step once the signal is aborted', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    const steps = fakeSteps(calls, (name) => {
      if (name === 'database') controller.abort();
    });
    await expect(runStartup(steps, controller.signal)).rejects.toBeInstanceOf(StartupAborted);
    expect(calls).toEqual(['config', 'database']);
  });

  it('runs no step when the signal is aborted already', async () => {
    const calls: string[] = [];
    const controller = new AbortController();
    controller.abort();
    await expect(runStartup(fakeSteps(calls), controller.signal)).rejects.toBeInstanceOf(
      StartupAborted,
    );
    expect(calls).toEqual([]);
  });

  it('gives each step the signal', async () => {
    const controller = new AbortController();
    const received = vi.fn();
    const steps = fakeSteps([]);
    steps.config = (signal) => {
      received(signal);
      return Promise.resolve();
    };
    await runStartup(steps, controller.signal);
    expect(received).toHaveBeenCalledWith(controller.signal);
  });

  it('does not run the later steps when one fails', async () => {
    const calls: string[] = [];
    const steps = fakeSteps(calls);
    steps.settings = () => Promise.reject(new Error('boom'));
    await expect(runStartup(steps, new AbortController().signal)).rejects.toThrow('boom');
    expect(calls).toEqual(['config', 'database']);
  });
});
