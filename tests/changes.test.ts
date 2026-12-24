import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
	cacheClean,
	changedNames,
	changedPackages,
	commandOutput,
	exitCode,
	hasChanges,
	isWindowsLockFailure,
	selfUpdated,
	succeeded,
} from "../src/changes.ts";

// verbatim from a no-op run: pi prints "Updated packages" unconditionally, so only the
// diff of what it left on disk can tell this apart from a real update
const NOOP_OUTPUT = `Updating https://github.com/kevinnio/pi-lmstudio...
Updating https://github.com/kevinnio/pi-auto-update...
Updated packages
pi is already up to date (v0.87.0)

exit code: 0`;

// verbatim: an npm package that really did move
const NPM_UPDATED_OUTPUT = `Updating npm:pi-mcp-adapter...
Updating https://github.com/kevinnio/pi-lmstudio...
Updating https://github.com/kevinnio/pi-auto-update...

changed 1 package, and audited 232 packages in 3s

Updated packages
pi is already up to date (v0.84.4)

exit code: 0`;

const base = { git: { "/git/github.com/kevinnio/pi-lmstudio": "d0219ab" }, npm: { "node_modules/pi-loop-police": "1.14.1" } };

describe("changedNames", () => {
	it("is empty when nothing moved", () => {
		assert.deepEqual(changedNames(base, structuredClone(base)), []);
	});

	it("detects a moved git clone by its HEAD sha", () => {
		const after = structuredClone(base);
		after.git["/git/github.com/kevinnio/pi-lmstudio"] = "9f2c1de";
		assert.deepEqual(changedNames(base, after), ["pi-lmstudio"]);
	});

	it("detects an npm package by its resolved version", () => {
		const after = structuredClone(base);
		after.npm["node_modules/pi-loop-police"] = "1.15.0";
		assert.deepEqual(changedNames(base, after), ["pi-loop-police"]);
	});

	it("detects a package that was installed", () => {
		const after = structuredClone(base);
		after.git["/git/github.com/kevinnio/pi-new"] = "abc1234";
		assert.deepEqual(changedNames(base, after), ["pi-new"]);
	});

	it("detects a package that was removed", () => {
		const after = structuredClone(base);
		delete after.npm["node_modules/pi-loop-police"];
		assert.deepEqual(changedNames(base, after), ["pi-loop-police"]);
	});

	it("names nested npm packages by the package itself", () => {
		const after = structuredClone(base);
		after.npm["node_modules/pi-mcp-adapter/node_modules/undici"] = "6.29.0";
		assert.deepEqual(changedNames(base, after), ["undici"]);
	});

	it("ignores a clone whose rev-parse failed both times", () => {
		const before = { git: { "/git/github.com/kevinnio/pi-broken": "" }, npm: {} };
		assert.deepEqual(changedNames(before, structuredClone(before)), []);
	});

	it("detects a moved clone even when pi's output reports nothing at all", () => {
		// pi-lmstudio has no package.json: a code-only move prints no npm output, and
		// "Updating <url>..." is printed for every git source regardless
		const after = structuredClone(base);
		after.git["/git/github.com/kevinnio/pi-lmstudio"] = "9f2c1de";
		assert.deepEqual(changedNames(base, after), ["pi-lmstudio"]);
	});
});

describe("selfUpdated", () => {
	it("detects pi itself moving", () => {
		assert.equal(selfUpdated("Updated pi from 0.85.1 to 0.87.0"), true);
	});

	it("is false when pi is current", () => {
		assert.equal(selfUpdated("pi is already up to date (v0.87.0)"), false);
	});
});

describe("hasChanges", () => {
	it("reports a no-op run as unchanged", () => {
		assert.equal(hasChanges(NOOP_OUTPUT), false);
	});

	it("reports an updated npm package", () => {
		assert.equal(hasChanges(NPM_UPDATED_OUTPUT), true);
	});

	it("reports a pi self-update", () => {
		assert.equal(hasChanges("Updated packages\nUpdated pi from 0.85.1 to 0.87.0\nexit code: 0"), true);
	});

	it("reports nothing for a failed run (the exit code drives that notification)", () => {
		assert.equal(hasChanges("npm error code EBUSY\nexit code: 1"), false);
	});
});

describe("changedPackages", () => {
	it("names the packages the snapshot saw move", () => {
		const after = structuredClone(base);
		after.npm["node_modules/pi-loop-police"] = "1.15.0";
		assert.deepEqual(changedPackages(base, after, NOOP_OUTPUT), ["pi-loop-police"]);
	});

	it("reports a no-op run as nothing at all", () => {
		assert.deepEqual(changedPackages(base, structuredClone(base), NOOP_OUTPUT), []);
	});

	it("falls back to pi when only its self-update line gives it away", () => {
		const output = "Updated packages\nUpdated pi from 0.85.1 to 0.87.0\nexit code: 0";
		assert.deepEqual(changedPackages(base, structuredClone(base), output), ["pi"]);
	});

	it("falls back to a generic label when only npm's output gives it away", () => {
		assert.deepEqual(changedPackages(base, structuredClone(base), NPM_UPDATED_OUTPUT), ["pi/packages"]);
	});

	it("prefers the names it can prove over the output fallback", () => {
		const after = structuredClone(base);
		after.git["/git/github.com/kevinnio/pi-lmstudio"] = "9f2c1de";
		assert.deepEqual(changedPackages(base, after, NPM_UPDATED_OUTPUT), ["pi-lmstudio"]);
	});
});

describe("cacheClean", () => {
	// verbatim from a real run: pnpm's cached metadata for the package predated the
	// version its dependency asked for, so resolution failed although npm had it
	const PNPM_STALE = `Updating pi with pnpm install -g --ignore-scripts --config.minimumReleaseAge=0 @earendil-works/pi-coding-agent@1.4.0...

[ERR_PNPM_NO_MATCHING_VERSION] No matching version found for @aws-sdk/token-providers@3.1155.0 while fetching it from https://registry.npmjs.org/

This error happened while installing the dependencies of @earendil-works/pi-coding-agent@1.4.0

The latest release of @aws-sdk/token-providers is "3.1152.0".

Error: pnpm install -g --ignore-scripts --config.minimumReleaseAge=0 @earendil-works/pi-coding-agent@1.4.0 exited with code 1

If pnpm reports missing package versions, its cached registry metadata may be stale.
Run \`pnpm store prune\` and retry \`pi update --self\`.

exit code: 1`;

	it("drops only the stale package's metadata, not the store or other packages", () => {
		assert.deepEqual(cacheClean(PNPM_STALE), {
			command: "pnpm",
			args: ["cache", "delete", "@aws-sdk/token-providers"],
		});
	});

	it("leaves other package managers' caches alone", () => {
		const npm = "Updating pi with npm install -g --ignore-scripts pi@1.4.0...\nnpm error code ETARGET\nnpm error notarget No matching version found for pi@1.4.0.\nexit code: 1";
		assert.equal(cacheClean(npm), null);

		const yarn = "Updating pi with yarn global add --ignore-scripts pi@1.4.0...\nerror Couldn't find any versions for \"pi\" that matches \"1.4.0\"\nexit code: 1";
		assert.equal(cacheClean(yarn), null);
	});

	it("needs the package name to clean anything", () => {
		assert.equal(cacheClean("Updating pi with pnpm install -g pi@1.4.0...\nERR_PNPM_NO_MATCHING_VERSION\nexit code: 1"), null);
	});

	it("leaves failures a cache clean cannot fix alone", () => {
		assert.equal(cacheClean("Updating pi with pnpm install -g pi@1.4.0...\npnpm ERR! code EBUSY\nexit code: 1"), null);
		assert.equal(cacheClean("npm error code EAI_AGAIN\nexit code: 1"), null);
		assert.equal(cacheClean("exit code: 0"), null);
	});
});

describe("isWindowsLockFailure", () => {
	it("recognises the Windows file-lock signatures", () => {
		assert.equal(isWindowsLockFailure("npm error code EBUSY", "win32"), true);
		assert.equal(isWindowsLockFailure("npm error errno -4082", "win32"), true);
		assert.equal(isWindowsLockFailure("npm error errno 4294963214", "win32"), true);
		assert.equal(isWindowsLockFailure("npm error errno 42949632145", "win32"), false);
	});

	it("does not treat those strings as a lock failure elsewhere", () => {
		assert.equal(isWindowsLockFailure("npm error code EBUSY", "linux"), false);
		assert.equal(isWindowsLockFailure("npm error code EBUSY", "darwin"), false);
	});

	it("leaves real failures to the failure notification", () => {
		assert.equal(isWindowsLockFailure("npm error 404 not found", "win32"), false);
		assert.equal(isWindowsLockFailure("exit code: 1", "win32"), false);
	});
});

describe("captured output", () => {
	it("reads the exit code capture appends", () => {
		assert.equal(exitCode("done\nexit code: 0"), 0);
		assert.equal(exitCode("fatal: diverged\nexit code: 1\n"), 1);
		assert.equal(exitCode("\nexit code: 1"), 1);
	});

	it("has no exit code when the command was killed or never spawned", () => {
		assert.equal(exitCode("building...\nexit code: killed"), null);
		assert.equal(exitCode("\nspawn error: ENOENT"), null);
		assert.equal(exitCode(""), null);
	});

	it("only counts a zero exit code as success", () => {
		assert.equal(succeeded("ok\nexit code: 0"), true);
		assert.equal(succeeded("bad\nexit code: 1"), false);
		assert.equal(succeeded("killed\nexit code: killed"), false);
	});

	it("strips the exit-code line from the command's own output", () => {
		assert.equal(commandOutput("aaaaaaa\nexit code: 0"), "aaaaaaa");
		assert.equal(commandOutput("\nexit code: 0"), "");
		assert.equal(commandOutput("line\nexit code: 1"), "line");
	});
});
