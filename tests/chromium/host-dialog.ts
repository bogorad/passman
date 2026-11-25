import { expect, type TestInfo } from '@playwright/test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const title = 'DANGER.*PASSWORD VAULT APPROVAL';

// These tests run only against a disposable X server. Input goes to the real
// host-owned Zenity window, never a browser field or a simulated dialog process.
async function xdotool(args: string[]): Promise<string> {
  const { stdout } = await execute('xdotool', args, { timeout: 3000 });
  return stdout.trim();
}

async function windows(): Promise<string[]> {
  try {
    const result = await xdotool(['search', '--onlyvisible', '--name', title]);
    return result ? result.split('\n') : [];
  } catch (error) {
    if ((error as { code?: unknown }).code === 1) return [];
    throw error;
  }
}

export class HostDialog {
  private constructor(readonly id: string) {}

  static async open(): Promise<HostDialog> {
    let visible: string[] = [];
    await expect.poll(async () => {
      visible = await windows();
      return visible.length;
    }, { timeout: 10_000, message: 'One real host approval dialog must be visible' }).toBe(1);
    return new HostDialog(visible[0]!);
  }

  static async absent(): Promise<void> {
    expect(await windows()).toEqual([]);
  }

  async screenshot(info: TestInfo, name: string): Promise<void> {
    const output = info.outputPath(`${name}.png`);
    await execute('maim', ['--window', this.id, output], { timeout: 5000 });
    await info.attach(name, { path: output, contentType: 'image/png' });
  }

  async pin(value: '123456' | '654321'): Promise<void> {
    await xdotool(['windowfocus', '--sync', this.id]);
    await xdotool(['key', '--clearmodifiers', 'ctrl+a']);
    await xdotool(['type', '--clearmodifiers', '--delay', '20', value]);
  }

  async firstAccount(): Promise<void> {
    await xdotool(['windowfocus', '--sync', this.id]);
    await xdotool(['key', '--clearmodifiers', 'Home']);
  }

  async decide(decision: 'allow' | 'deny' | 'escape'): Promise<void> {
    await xdotool(['windowfocus', '--sync', this.id]);
    await xdotool(['key', '--clearmodifiers', decision === 'allow' ? 'alt+a' : decision === 'deny' ? 'alt+d' : 'Escape']);
    await expect.poll(async () => (await windows()).includes(this.id), { timeout: 5000 }).toBe(false);
  }
}
