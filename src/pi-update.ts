import { spawn } from "node:child_process";
import { cacheClean, changedPackages, commandOutput, exitCode, isWindowsLockFailure, succeeded } from "./changes.ts";
import { UPDATE_TIMEOUT_MS } from "./config.ts";
import { appendLog } from "./log.ts";
import { snapshot } from "./snapshot.ts";
import type { SourceCheckout } from "./source.ts";
import { findSourceCheckout } from "./source.ts";

// Running the update with its output captured and logged: `pi update --all`, or for a
// source checkout `pi update --extensions` plus a git pull and rebuild. Output is
// never inherited: npm noise would wreck the TUI.

export type Result = { status: "ok" | "failed" | "deferred"; names: string[]; tail: string };
type Runner = (command: string, args: string[], cwd?: string) => Promise<string>;
export type Step = { command: string; args: string[]; output: string };
export type SourceRun = { steps: Step[]; piUpdated: boolean };

function stepper(run: Runner) {
	const steps: Step[] = [];
	const take = async (command: string, args: string[], cwd?: string): Promise<string> => {
		const output = await run(command, args, cwd);
		steps.push({ command, args, output });

		return output;
	};

	return { steps, take };
}

// One `pi update --all`, plus the single stale-pnpm-metadata retry: stale metadata
// fails every run until the one package listing is dropped, and pi only prints a hint
// to do it by hand. Clear just that package and run once more, so a real failure still
// ends in the failure notification. The runner is a parameter so the sequencing is
// testable without spawning anything.
export async function updateSteps(run: Runner = capture): Promise<Step[]> {
	const { steps, take } = stepper(run);

	const first = await take("pi", ["update", "--all"]);
	const clean = succeeded(first) ? null : cacheClean(first);
	if (!clean) return steps;

	await take(clean.command, clean.args);
	await take("pi", ["update", "--all"]);

	return steps;
}

// A source checkout updates pi with git and a rebuild, since npm's latest release is
// not what runs here. Installed packages still come from `pi update --extensions`.
// Stops at the first failed step, so the last step's output is what failed.
export async function sourceUpdateSteps(checkout: SourceCheckout, run: Runner = capture): Promise<SourceRun> {
	const { steps, take } = stepper(run);
	const { root } = checkout;
	const done = (piUpdated: boolean): SourceRun => ({ steps, piUpdated });

	if (!succeeded(await take("pi", ["update", "--extensions"]))) return done(false);

	const before = await take("git", ["rev-parse", "HEAD"], root);
	if (!succeeded(before)) return done(false);
	if (!succeeded(await take("git", ["pull", "--ff-only"], root))) return done(false);
	const after = await take("git", ["rev-parse", "HEAD"], root);
	if (!succeeded(after) || commandOutput(before) === commandOutput(after)) return done(false);

	// --quiet exits 1 when the lockfile moved, 0 when it did not
	const lock = await take(
		"git",
		["diff", "--quiet", commandOutput(before), commandOutput(after), "--", "package-lock.json"],
		root,
	);
	const lockCode = exitCode(lock);
	if (lockCode !== 0 && lockCode !== 1) return done(false);
	if (lockCode === 1 && !succeeded(await take("npm", ["ci", "--ignore-scripts"], root))) return done(false);
	if (checkout.hydrate && !succeeded(await take("npm", ["run", "hydrate:model-data"], root))) return done(false);
	if (!succeeded(await take("npm", ["run", "build"], root))) return done(false);

	return done(true);
}

export async function runUpdate(cwd: string): Promise<Result> {
	const source = await findSourceCheckout();
	await appendLog(
		`\n===== ${new Date().toISOString()} ${source ? `source update (${source.root})` : "pi update --all"} =====\n`,
	);

	const before = await snapshot(cwd);
	let steps: Step[];
	let piUpdated = false;
	if (source) {
		const run = await sourceUpdateSteps(source);
		steps = run.steps;
		piUpdated = run.piUpdated;
	} else {
		steps = await updateSteps();
	}
	await appendLog(steps[0].output);
	for (const step of steps.slice(1)) {
		await appendLog(`\n===== ${step.command} ${step.args.join(" ")} =====\n${step.output}`);
	}

	const output = steps[steps.length - 1].output;
	const lines = output.split("\n").map((l) => l.trim()).filter(Boolean);
	const names = changedPackages(before, await snapshot(cwd), output);
	if (piUpdated && !names.includes("pi")) names.unshift("pi");
	// A lock failure that replaced nothing was never attempted. One that did replace
	// something is a failure: npm installs sequentially, so the user still needs to hear
	// that the run stopped partway.
	let status: Result["status"] = "ok";
	if (!succeeded(output)) status = names.length === 0 && isWindowsLockFailure(output) ? "deferred" : "failed";

	return { status, names, tail: lines.slice(-3).join(" | ") };
}

// Runs a command with its output captured; output is never inherited (npm noise would
// wreck the TUI).
function capture(command: string, args: string[], cwd?: string): Promise<string> {
	return new Promise<string>((resolve) => {
		let out = "";
		const child = spawn(command, args, {
			cwd,
			shell: true,
			windowsHide: true,
			// own process group on POSIX so the timeout can kill shell + npm together
			detached: process.platform !== "win32",
		});
		// kill the whole tree on timeout: shell:true means child.kill() only kills
		// the shell and leaves npm running. That matters when pi runs for weeks.
		const timer = setTimeout(() => {
			if (process.platform === "win32") {
				spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true });
			} else {
				try {
					process.kill(-child.pid!, "SIGTERM"); // negative pid = process group
				} catch {
					child.kill("SIGTERM");
				}
			}
		}, UPDATE_TIMEOUT_MS);
		child.stdout.on("data", (d: Buffer) => (out += d));
		child.stderr.on("data", (d: Buffer) => (out += d));
		child.on("error", (err) => {
			clearTimeout(timer);
			out += `\nspawn error: ${err.message}`;
			resolve(out);
		});
		child.on("close", (code) => {
			clearTimeout(timer);
			out += `\nexit code: ${code ?? "killed"}`;
			resolve(out);
		});
	});
}
