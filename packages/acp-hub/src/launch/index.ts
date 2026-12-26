/**
 * Cross-platform launch & environment helpers for spawning ACP agent processes.
 *
 * Keeps host apps from repeating pnpm-shim `npx` workarounds, package-runner
 * `cwd` guards, and environment sanitization.
 */
import { existsSync, statSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import type { AgentLaunchSpec } from '../adapter.js';

const PACKAGE_RUNNERS = new Set(['npx', 'npm', 'pnpm', 'yarn', 'bunx']);

/** True when `command` invokes a JS package runner rather than a native agent binary. */
export function isPackageRunner(command: string): boolean {
  const leaf = basename(command).split(/[\\/]/).pop() ?? command;
  const base = leaf.toLowerCase().replace(/\.(cmd|exe|bat|ps1)$/, '');
  return PACKAGE_RUNNERS.has(base);
}

/** True when a PATH entry points to a pnpm shim or `node_modules/.bin` directory. */
export function isPnpmShimDir(dir: string): boolean {
  const low = dir.toLowerCase();
  return (
    low.includes('pnpm') &&
    (low.includes('shim') ||
      low.includes('node_modules/.bin') ||
      low.includes('node_modules\\.bin'))
  );
}

function findPathKey(env: Record<string, string | undefined>): string {
  return (
    Object.keys(env).find((key) => key.toLowerCase() === 'path') ??
    Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ??
    'PATH'
  );
}

function isExistingDir(dir: string | undefined): dir is string {
  if (!dir) return false;
  try {
    return statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

export interface ResolveNpxOptions {
  platform?: NodeJS.Platform;
  execPath?: string;
  pathDelimiter?: string;
  /** Override file-existence probe (primarily for tests). */
  exists?: (path: string) => boolean;
  /** Base environment used to read PATH when not set in `launch.env`. */
  baseEnv?: Record<string, string | undefined>;
}

/**
 * When a host is started via `pnpm dev`, pnpm injects a shim `npx` on PATH
 * that fails with `ERR_PNPM_SHIM_NO_TARGET` inside projects pinned to pnpm.
 * Resolve the real `npx` beside `process.execPath` (or non-shim PATH) instead,
 * falling back to `pnpm dlx` if no standalone `npx` exists.
 */
export function resolveNpxLaunch(
  launch: AgentLaunchSpec,
  options: ResolveNpxOptions = {}
): AgentLaunchSpec {
  const args = [...(launch.args ?? [])];
  if (launch.command !== 'npx') {
    return {
      ...launch,
      args,
      ...(launch.env !== undefined ? { env: { ...launch.env } } : {}),
    };
  }

  const platform = options.platform ?? process.platform;
  const execPath = options.execPath ?? process.execPath;
  const sep = options.pathDelimiter ?? delimiter;
  const checkExists = options.exists ?? existsSync;
  const baseEnv = options.baseEnv ?? process.env;
  const env: Record<string, string | undefined> = { ...(launch.env ?? {}) };

  const npxName = platform === 'win32' ? 'npx.cmd' : 'npx';
  const nodeBinDir = dirname(execPath);
  const pathKey = findPathKey(env);
  const rawPath = env[pathKey] ?? baseEnv[pathKey] ?? '';
  const pathDirs = rawPath.split(sep).filter(Boolean);
  const cleanPathDirs = pathDirs.filter((dir) => !isPnpmShimDir(dir));
  const candidateDirs = [nodeBinDir, ...cleanPathDirs];

  for (const dir of candidateDirs) {
    if (isPnpmShimDir(dir)) continue;
    const candidate = join(dir, npxName);
    if (checkExists(candidate)) {
      const nextDirs = [dir, ...cleanPathDirs.filter((item) => item !== dir)];
      env[pathKey] = nextDirs.join(sep);
      return {
        ...launch,
        command: candidate,
        args,
        env,
      };
    }
  }

  // Last resort: `pnpm dlx` without `-y` / `--yes`.
  return {
    ...launch,
    command: 'pnpm',
    args: ['dlx', ...args.filter((arg) => arg !== '-y' && arg !== '--yes')],
    env,
  };
}

export interface PrepareLaunchOptions {
  /**
   * Project working directory. Assigned as subprocess `cwd` (and POSIX `PWD`)
   * only for native CLI binaries — never for package runners like `npx`, which
   * could otherwise fail on a project's `devEngines` field.
   */
  cwd?: string;
  /** Strip pnpm/npm `INIT_CWD` so host launch dirs do not leak into child agents. Default true. */
  stripInitCwd?: boolean;
  /** Clear `CLAUDECODE` env var to prevent nested Claude Code rejection. Default true. */
  stripNestedClaudeCode?: boolean;
  /** Rewrite bare `npx` through `resolveNpxLaunch`. Default true. */
  resolveNpx?: boolean;
  npxOptions?: ResolveNpxOptions;
}

/**
 * Prepare a launch spec for production spawning:
 * - resolves pnpm-shimmed `npx`
 * - strips `INIT_CWD` / `CLAUDECODE` launcher pollution
 * - binds `cwd` & POSIX `PWD` only for native agent binaries
 */
export function prepareLaunchSpec(
  launch: AgentLaunchSpec,
  options: PrepareLaunchOptions = {}
): AgentLaunchSpec {
  const shouldResolveNpx = options.resolveNpx ?? true;
  const resolved = shouldResolveNpx ? resolveNpxLaunch(launch, options.npxOptions) : {
    ...launch,
    args: [...(launch.args ?? [])],
    ...(launch.env !== undefined ? { env: { ...launch.env } } : {}),
  };

  const env: Record<string, string | undefined> = { ...(resolved.env ?? {}) };
  if (options.stripInitCwd ?? true) {
    env.INIT_CWD = undefined;
  }
  if (options.stripNestedClaudeCode ?? true) {
    env.CLAUDECODE = undefined;
  }

  const targetCwd = options.cwd ?? resolved.cwd;
  const spawnCwd =
    !isPackageRunner(resolved.command) && isExistingDir(targetCwd) ? targetCwd : undefined;
  if (spawnCwd && process.platform !== 'win32') {
    env.PWD = spawnCwd;
  }

  return {
    command: resolved.command,
    args: resolved.args ?? [],
    env,
    ...(spawnCwd !== undefined ? { cwd: spawnCwd } : {}),
  };
}
