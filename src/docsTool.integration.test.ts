import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { STATE_DIR } from "@intentic/sandbox-contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// Runs `intentic-docs` against a real git repository: README parsing (one-liner, anchors) and staleness (a git commit
// range) can't be proven against a mock.

const BIN = join(import.meta.dirname, `..`, `bin`, `intentic-docs`);

let root: string;
const git = (...args: string[]): void => void execFileSync(`git`, args, { cwd: root, stdio: `ignore` });
// Where the tool runs and which conversation it believes it is in; the defaults read both, so every run names them.
interface Place {
    readonly cwd?: string;
    readonly owner?: string;
}
const envOf = (place: Place): NodeJS.ProcessEnv => ({ ...process.env, INTENTIC_TURN_OWNER: place.owner ?? `` });
interface Index {
    repo: string;
    entries: {
        dir: string;
        oneLiner: string;
        anchors: { path: string; what: string; line?: number }[];
        behind: number;
        stale: boolean;
        reason?: string;
    }[];
    undocumented: string[];
}
const indexOf = (place: Place, ...args: string[]): Index =>
    JSON.parse(execFileSync(`node`, [BIN, `check`, `--root`, root, ...args], { encoding: `utf8`, cwd: place.cwd, env: envOf(place) }));
const check = (): Index => indexOf({}, `--from`, `published`);
// Returns the exit code and output stream; a refusal is asserted on, not thrown, since several tests expect one.
const runAt = (place: Place, ...args: string[]): { status: number; output: string } => {
    try {
        return { status: 0, output: execFileSync(`node`, [BIN, ...args], { encoding: `utf8`, cwd: place.cwd, env: envOf(place) }) };
    } catch (error) {
        const failure = error as { status: number; stderr: string };
        return { status: failure.status, output: failure.stderr };
    }
};
const run = (...args: string[]): { status: number; output: string } => runAt({}, ...args);
const validate = (): { status: number; output: string } => run(`validate`, `--root`, root, `--from`, `published`);

const write = (path: string, content: string): void => {
    mkdirSync(join(root, path, `..`), { recursive: true });
    writeFileSync(join(root, path), content);
};

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), `intentic-docs-`));
    git(`init`, `-q`);
    git(`config`, `user.email`, `t@t.t`);
    git(`config`, `user.name`, `t`);

    mkdirSync(join(root, `_deploy/graph/src`), { recursive: true });
    write(`package.json`, `{ "name": "root" }\n`);
    write(`docs/architecture/repo.json`, `{ "repo": "", "provenance": { "sourceRev": "x", "generatedAt": 1 } }\n`);
    write(`docs/architecture/repo.md`, `# root\n`);
    write(`_deploy/graph/package.json`, `{ "name": "@t/graph" }\n`);
    write(`_deploy/graph/src/compile.ts`, `export const compile = () => 1;\n`);
    write(`_deploy/graph/src/types.ts`, `export type G = 1;\n`);
    write(
        `_deploy/graph/README.md`,
        [
            `# @t/graph`,
            ``,
            `The shape of "what should exist" — the engine's core data structure. A second sentence that must not`,
            `end up in the one-liner.`,
            ``,
            `## Key files`,
            ``,
            `- [src/compile.ts](src/compile.ts#L42) — RawNode map → validated graph.`,
            `- [src/types.ts](src/types.ts) — the IR types.`,
            `- [the repo](https://example.com) — an external link, which is not an anchor.`,
            ``,
            `## Conventions`,
            ``,
            `- [not-a-key-file.ts](not-a-key-file.ts) — past the section, so not an anchor.`,
            ``,
        ].join(`\n`),
    );
    git(`add`, `-A`);
    git(`commit`, `-qm`, `initial`);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe(`intentic-docs against a real repository`, () => {
    it(`takes the one-liner from the lead sentence, not the lead paragraph`, () => {
        const entry = check().entries.find((candidate) => candidate.dir === `_deploy/graph`);
        expect(entry?.oneLiner).toBe(`The shape of "what should exist" — the engine's core data structure.`);
    });

    it(`reads anchors from the key-files section only, resolving them against the repository root`, () => {
        const entry = check().entries.find((candidate) => candidate.dir === `_deploy/graph`);
        expect(entry?.anchors).toEqual([
            { path: `_deploy/graph/src/compile.ts`, what: `RawNode map → validated graph.`, line: 42 },
            { path: `_deploy/graph/src/types.ts`, what: `the IR types.` },
        ]);
    });

    it(`starts a freshly written page at zero commits behind`, () => {
        const entry = check().entries.find((candidate) => candidate.dir === `_deploy/graph`);
        expect(entry).toMatchObject({ behind: 0, stale: false });
    });

    it(`counts a commit that changes the package without its README`, () => {
        write(`_deploy/graph/src/compile.ts`, `export const compile = () => 2;\n`);
        git(`add`, `-A`);
        git(`commit`, `-qm`, `change the code only`);
        const entry = check().entries.find((candidate) => candidate.dir === `_deploy/graph`);
        expect(entry).toMatchObject({ behind: 1, stale: true });
        expect(entry?.reason).toContain(String(entry?.behind));
        expect(entry?.reason).toContain(`README`);
    });

    it(`returns to zero when the README moves in the same commit as the code`, () => {
        write(`_deploy/graph/src/compile.ts`, `export const compile = () => 3;\n`);
        write(
            `_deploy/graph/README.md`,
            `# @t/graph\n\nStill the core data structure.\n\n## Key files\n\n- [src/types.ts](src/types.ts) — the IR types.\n`,
        );
        git(`add`, `-A`);
        git(`commit`, `-qm`, `change the code and its page together`);
        expect(check().entries.find((candidate) => candidate.dir === `_deploy/graph`)).toMatchObject({ behind: 0, stale: false });
    });

    it(`fails validation on an anchor that does not resolve, and names it`, () => {
        write(`_deploy/graph/README.md`, `# @t/graph\n\nOne sentence.\n\n## Key files\n\n- [src/gone.ts](src/gone.ts) — deleted.\n`);
        const result = validate();
        expect(result.status).toBe(1);
        expect(result.output).toContain(`_deploy/graph/src/gone.ts`);
    });

    it(`fails validation on a package with no README, and on a page that never describes itself`, () => {
        mkdirSync(join(root, `_libs/quiet`), { recursive: true });
        write(`_libs/quiet/package.json`, `{ "name": "@t/quiet" }\n`);
        expect(validate().output).toContain(`_libs/quiet`);
        expect(validate().output).toContain(`README`);

        write(`_deploy/graph/README.md`, `# @t/graph\n\n## Key files\n\n- [src/types.ts](src/types.ts) — the IR types.\n`);
        expect(validate().output).toContain(`_deploy/graph`);
    });

    it(`reports a package with no page as undocumented rather than dropping it`, () => {
        expect(check().undocumented).toContain(`_libs/quiet`);
    });

    // A lone index in staging reads as "a draft exists", so writing one for a nonexistent draft would falsely offer it
    // for review.
    it(`refuses to write a staged index for a draft that does not exist, and says which flag was meant`, () => {
        const result = run(`check`, `--root`, root, `--from`, `staging`, `--write`);
        expect(result.status).toBe(1);
        expect(result.output).toContain(`--from published`);
        expect(existsSync(join(root, `.intentic/config/docs/root`))).toBe(false);
    });

    it(`writes the staged index once a draft is actually there`, () => {
        write(`${STATE_DIR}/config/docs/root/repo.json`, `{ "repo": "", "provenance": { "sourceRev": "x", "generatedAt": 1 } }\n`);
        expect(run(`check`, `--root`, root, `--from`, `staging`, `--write`).status).toBe(0);
        expect(existsSync(join(root, `.intentic/config/docs/root/index.json`))).toBe(true);
    });

    it(`leaves a nested repository's packages to that repository`, () => {
        write(`refs/openclaw/package.json`, `{ "name": "openclaw" }\n`);
        write(`refs/openclaw/pkg/package.json`, `{ "name": "openclaw-pkg" }\n`);
        execFileSync(`git`, [`init`, `-q`], { cwd: join(root, `refs/openclaw`), stdio: `ignore` });

        const result = check();
        const mentioned = [...result.entries.map((entry) => entry.dir), ...result.undocumented];
        expect(mentioned.filter((dir) => dir.startsWith(`refs/`))).toEqual([]);
    });

    // An absolute path used to be refused: it is read as the directory it names, and that names the repository holding it.
    it(`reads an absolute path as the repository holding it, and refuses one outside the workspace`, () => {
        expect(indexOf({}, `--repo`, join(root, `refs/openclaw/pkg`), `--from`, `published`).repo).toBe(`refs/openclaw`);
        // The nonsensical path a naive join(root, absoluteRepo) would have produced.
        expect(existsSync(join(root, root))).toBe(false);

        const outside = run(`check`, `--root`, root, `--repo`, tmpdir(), `--from`, `published`);
        expect(outside.status).toBe(2);
        expect(outside.output).toContain(`outside the workspace root`);
    });

    // An index with no packages, pages or orphans is never worth writing, whether from `--repo .` naming the workspace
    // or a genuinely package-less directory.
    it(`refuses to write an index that would say nothing, whichever way it was asked`, () => {
        write(`hollow/README.md`, `# hollow\n\nNot a repository, and nothing under it is a package.\n`);
        const result = run(`check`, `--root`, root, `--repo`, `hollow`, `--from`, `published`, `--write`);
        expect(result.status).toBe(1);
        expect(result.output).toContain(`nothing to document`);
        expect(existsSync(join(root, `hollow/docs/architecture/index.json`))).toBe(false);
    });
});

// The two flags an agent used to have to spell out: which repository (now the one it stands in, or the one a path is in)
// and which tree (now the repository's own documents, except inside a generation run, whose agents write the draft).
describe(`intentic-docs defaults`, () => {
    const inner = `tools/inner`;
    const pkg = (): string => join(root, inner, `pkg`);

    beforeAll(() => {
        write(`${inner}/package.json`, `{ "name": "inner" }\n`);
        write(`${inner}/pkg/package.json`, `{ "name": "@inner/pkg" }\n`);
        write(`${inner}/pkg/README.md`, `# @inner/pkg\n\nThe one package of a nested repository.\n`);
        write(`${inner}/docs/architecture/repo.json`, `{ "repo": "${inner}", "provenance": { "sourceRev": "x", "generatedAt": 1 } }\n`);
        write(`${inner}/docs/architecture/repo.md`, `# inner\n`);
        execFileSync(`git`, [`init`, `-q`], { cwd: join(root, inner), stdio: `ignore` });
    });

    it(`documents the repository it is run from when --repo is omitted`, () => {
        const index = indexOf({ cwd: pkg() }, `--from`, `published`);
        expect(index.repo).toBe(inner);
        expect(index.entries.map((entry) => entry.dir)).toEqual([`pkg`]);
        expect(indexOf({ cwd: root }, `--from`, `published`).repo).toBe(``);
    });

    it(`reads --repo . and a relative path as the repository holding that directory`, () => {
        expect(indexOf({ cwd: pkg() }, `--repo`, `.`, `--from`, `published`).repo).toBe(inner);
        expect(indexOf({ cwd: pkg() }, `--repo`, `..`, `--from`, `published`).repo).toBe(inner);
        expect(indexOf({ cwd: join(root, `tools`) }, `--repo`, `inner/pkg`, `--from`, `published`).repo).toBe(inner);
    });

    it(`still reads a bare name under the root, wherever it is run from`, () => {
        expect(indexOf({ cwd: pkg() }, `--repo`, inner, `--from`, `published`).repo).toBe(inner);
        expect(indexOf({}, `--repo`, inner, `--from`, `published`).repo).toBe(inner);
    });

    it(`validates and indexes the published documents by default, leaving the draft tree alone`, () => {
        const valid = runAt({ cwd: pkg() }, `validate`, `--root`, root);
        expect(valid.status).toBe(0);
        expect(valid.output).toContain(`${inner}, published documents`);

        expect(runAt({ cwd: pkg() }, `check`, `--root`, root, `--write`).status).toBe(0);
        expect(existsSync(join(root, inner, `docs/architecture/index.json`))).toBe(true);
        expect(existsSync(join(root, `.intentic/config/docs`, inner))).toBe(false);
    });

    it(`defaults to the draft inside a generation run's own conversation, and reaches it outside one when asked`, () => {
        const inRun = runAt({ cwd: pkg(), owner: `dg-r00000001-map` }, `check`, `--root`, root, `--write`);
        expect(inRun.status).toBe(1);
        expect(inRun.output).toContain(`no draft at`);

        write(`.intentic/config/docs/${inner}/repo.json`, `{ "repo": "${inner}", "provenance": { "sourceRev": "x", "generatedAt": 1 } }\n`);
        expect(runAt({ cwd: pkg() }, `check`, `--root`, root, `--from`, `staging`, `--write`).status).toBe(0);
        expect(existsSync(join(root, `.intentic/config/docs`, inner, `index.json`))).toBe(true);
    });

    it(`refuses a tree it does not know rather than reading the draft`, () => {
        const result = runAt({ cwd: pkg() }, `validate`, `--root`, root, `--from`, `publish`);
        expect(result.status).toBe(2);
        expect(result.output).toContain(`staging or published`);
    });
});
