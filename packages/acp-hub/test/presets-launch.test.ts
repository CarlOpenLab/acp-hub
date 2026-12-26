import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AGENT_PRESETS,
  createPresetAdapter,
  getAgentPreset,
} from '../src/presets/index.js';
import {
  isPackageRunner,
  isPnpmShimDir,
  prepareLaunchSpec,
  resolveNpxLaunch,
} from '../src/launch/index.js';

describe('presets', () => {
  it('resolves built-in presets and short aliases', () => {
    assert.ok(AGENT_PRESETS.length >= 10);
    assert.equal(getAgentPreset('claude')?.id, 'claude-code');
    assert.equal(getAgentPreset('claude-code')?.command, 'npx');
    assert.equal(getAgentPreset('deepseek')?.id, 'dsh');
    assert.equal(getAgentPreset('dsh')?.command, 'dsh');
    assert.equal(getAgentPreset('opencode')?.command, 'opencode');
    assert.equal(getAgentPreset('antigravity')?.command, 'agy');
    assert.equal(getAgentPreset('unknown-agent'), undefined);

    const adapter = createPresetAdapter('codex');
    assert.equal(adapter.agentId, 'codex');
    assert.throws(() => createPresetAdapter('nope'), /Unknown agent preset/);
  });
});

describe('launch helpers', () => {
  it('detects package runners and pnpm shim directories', () => {
    assert.equal(isPackageRunner('npx'), true);
    assert.equal(isPackageRunner('/usr/local/bin/npx'), true);
    assert.equal(isPackageRunner('C:\\node\\pnpm.cmd'), true);
    assert.equal(isPackageRunner('opencode'), false);

    assert.equal(isPnpmShimDir('/Users/me/.local/share/pnpm/shims'), true);
    assert.equal(isPnpmShimDir('/repo/node_modules/.pnpm/node_modules/.bin'), true);
    assert.equal(isPnpmShimDir('/usr/local/bin'), false);
  });

  it('bypasses pnpm shim npx and falls back to pnpm dlx when unavailable', () => {
    const resolved = resolveNpxLaunch(
      { command: 'npx', args: ['-y', '@agentclientprotocol/codex-acp'] },
      {
        platform: 'darwin',
        execPath: '/opt/node/bin/node',
        pathDelimiter: ':',
        baseEnv: { PATH: '/tmp/pnpm/shims:/usr/bin' },
        exists: (p) => p === '/opt/node/bin/npx',
      }
    );
    assert.equal(resolved.command, '/opt/node/bin/npx');
    assert.deepEqual(resolved.args, ['-y', '@agentclientprotocol/codex-acp']);
    assert.equal(resolved.env?.PATH, '/opt/node/bin:/usr/bin');

    const fallback = resolveNpxLaunch(
      { command: 'npx', args: ['-y', '@agentclientprotocol/codex-acp', '--stdio'] },
      {
        platform: 'darwin',
        execPath: '/opt/node/bin/node',
        pathDelimiter: ':',
        baseEnv: { PATH: '/tmp/pnpm/shims' },
        exists: () => false,
      }
    );
    assert.equal(fallback.command, 'pnpm');
    assert.deepEqual(fallback.args, ['dlx', '@agentclientprotocol/codex-acp', '--stdio']);
  });

  it('sets cwd only for native binaries and strips INIT_CWD / CLAUDECODE', () => {
    const nativeSpec = prepareLaunchSpec(
      { command: 'opencode', args: ['acp'] },
      { cwd: process.cwd(), resolveNpx: false }
    );
    assert.equal(nativeSpec.cwd, process.cwd());
    assert.equal('INIT_CWD' in (nativeSpec.env ?? {}), true);
    assert.equal(nativeSpec.env?.INIT_CWD, undefined);
    assert.equal(nativeSpec.env?.CLAUDECODE, undefined);

    const runnerSpec = prepareLaunchSpec(
      { command: 'npx', args: ['-y', 'pi-acp'] },
      { cwd: process.cwd(), resolveNpx: false }
    );
    assert.equal(runnerSpec.cwd, undefined);
  });
});
