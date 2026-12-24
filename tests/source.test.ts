import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { piPackageDir, sourceCheckoutAt } from "../src/source.ts";

const roots: string[] = [];

async function temp(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "pi-auto-update-"));
	roots.push(dir);

	return dir;
}

async function writeJson(path: string, value: unknown): Promise<void> {
	await mkdir(dirname(path), { recursive: true });
	await writeFile(path, JSON.stringify(value), "utf8");
}

after(async () => {
	for (const dir of roots) await rm(dir, { recursive: true, force: true });
});

const PI_PACKAGE = "@earendil-works/pi-coding-agent";

describe("sourceCheckoutAt", () => {
	it("finds the repository root above a nested pi package", async () => {
		const repo = await temp();
		await mkdir(join(repo, ".git"));
		await writeJson(join(repo, "package.json"), { scripts: { "hydrate:model-data": "node hydrate.mjs" } });
		const packageDir = join(repo, "packages", "coding-agent");
		await writeJson(join(packageDir, "package.json"), { name: PI_PACKAGE });

		assert.deepEqual(await sourceCheckoutAt(packageDir), { root: repo, hydrate: true });
	});

	it("recognises a worktree, where .git is a file", async () => {
		const repo = await temp();
		await writeFile(join(repo, ".git"), "gitdir: somewhere\n", "utf8");
		const packageDir = join(repo, "packages", "coding-agent");
		await writeJson(join(packageDir, "package.json"), { name: PI_PACKAGE });

		assert.deepEqual(await sourceCheckoutAt(packageDir), { root: repo, hydrate: false });
	});

	it("is not a source checkout when no .git sits above the package", async () => {
		const loose = await temp();
		const packageDir = join(loose, "node_modules", "@earendil-works", "pi-coding-agent");
		await writeJson(join(packageDir, "package.json"), { name: PI_PACKAGE });

		assert.equal(await sourceCheckoutAt(packageDir), null);
	});
});

describe("piPackageDir", () => {
	it("finds pi through node_modules when a host imports it", async () => {
		const repo = await temp();
		const installed = join(repo, "node_modules", "@earendil-works", "pi-coding-agent");
		await writeJson(join(installed, "package.json"), { name: PI_PACKAGE });
		const entry = join(repo, "apps", "roam", "src", "worker.ts");
		await mkdir(dirname(entry), { recursive: true });
		await writeFile(entry, "", "utf8");

		const saved = process.env.PI_PACKAGE_DIR;
		delete process.env.PI_PACKAGE_DIR;
		try {
			assert.equal(await piPackageDir(entry), installed);
		} finally {
			if (saved !== undefined) process.env.PI_PACKAGE_DIR = saved;
		}
	});

	it("finds pi from an entry script inside the package", async () => {
		const repo = await temp();
		const packageDir = join(repo, "packages", "coding-agent");
		await writeJson(join(packageDir, "package.json"), { name: PI_PACKAGE });
		const entry = join(packageDir, "dist", "bundle", "cli.js");
		await mkdir(dirname(entry), { recursive: true });
		await writeFile(entry, "", "utf8");

		const saved = process.env.PI_PACKAGE_DIR;
		delete process.env.PI_PACKAGE_DIR;
		try {
			assert.equal(await piPackageDir(entry), packageDir);
		} finally {
			if (saved !== undefined) process.env.PI_PACKAGE_DIR = saved;
		}
	});
});
