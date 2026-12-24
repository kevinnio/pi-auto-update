import { basename } from "node:path";
import type { FsState } from "./snapshot.ts";

// Whether a run changed anything, and what changed. Pure logic only — all I/O lives in
// snapshot.ts. Why diffing beats parsing pi's output: see AGENTS.md, "How updates work".

// what changed between two snapshots, by package name
export function changedNames(before: FsState, after: FsState): string[] {
	const names = new Set<string>();
	const diff = (a: Record<string, string>, b: Record<string, string>, name: (key: string) => string) => {
		for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
			if (a[key] !== b[key]) names.add(name(key));
		}
	};
	diff(before.git, after.git, (key) => basename(key));
	diff(before.npm, after.npm, (key) => key.replace(/^.*node_modules\//, ""));

	return [...names];
}

// capture appends the exit code as its own last line; null when the command never
// reported one (killed on timeout, spawn error)
export function exitCode(output: string): number | null {
	const match = /\nexit code: (\d+)\s*$/.exec(output);

	return match ? Number(match[1]) : null;
}

export function succeeded(output: string): boolean {
	return exitCode(output) === 0;
}

// the command's own output, without the exit-code line capture appends
export function commandOutput(output: string): string {
	return output.replace(/\nexit code: [^\n]*\s*$/, "").trim();
}

export function selfUpdated(output: string): boolean {
	return /updated pi from \d/i.test(output);
}

// for what a snapshot can miss (git not on PATH, lockfile writing disabled). npm prints
// its diff only on a real change; "Updated packages", which pi prints unconditionally,
// is deliberately not matched here
function npmChanged(output: string): boolean {
	return /(?:added|removed|changed) \d+ packages?/i.test(output);
}

export function hasChanges(output: string): boolean {
	return selfUpdated(output) || npmChanged(output);
}

// The names to report, combining the snapshot diff with the output fallbacks.
export function changedPackages(before: FsState, after: FsState, output: string): string[] {
	const names = changedNames(before, after);
	if (names.length === 0 && selfUpdated(output)) names.push("pi");
	// only fires when a package moved that the snapshots could not see
	if (names.length === 0 && hasChanges(output)) names.push("pi/packages");

	return names;
}

export type CacheClean = { command: string; args: string[] };

// A stale pnpm metadata cache fails resolution while the registry has the version, and
// only pnpm can be cleaned surgically: `pnpm cache delete <pkg>` drops one package's
// listing (a few KB) and leaves the store alone. `pnpm store prune`, which pi's own
// hint suggests, does not touch metadata at all. Every other manager is left alone:
// their cleans are all-or-nothing (`npm cache clean --force` is the whole cacache,
// gigabytes on a normal machine) and their resolution failures usually mean the
// version really is missing, so the wipe would cost the user and still fail.
export function cacheClean(output: string): CacheClean | null {
	if (!/Updating pi with pnpm /i.test(output)) return null;

	const pkg = /No matching version found for (\S+?)@[^\s@]+/.exec(output)?.[1];

	return pkg ? { command: "pnpm", args: ["cache", "delete", pkg] } : null;
}

// npm cannot replace a package while another pi runtime (pi-intercom's broker, a second
// session) holds its files open. Windows reports that as one of these; on other
// platforms they mean nothing, so the check is platform-gated.
export function isWindowsLockFailure(output: string, platform: NodeJS.Platform = process.platform): boolean {
	if (platform !== "win32") return false;

	return /\bEBUSY\b/i.test(output) || /\b4294963214\b/.test(output) || /-4082\b/.test(output);
}
