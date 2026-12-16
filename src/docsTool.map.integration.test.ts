import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseDocIndex } from "./docModel.js";

// What `intentic-docs` measures for the interactive page, run against a real repository: the topic pages its lenses
// come from, a layered package's inside, and the lint that keeps repo.html sealed and small.

const BIN = join(import.meta.dirname, `..`, `bin`, `intentic-docs`);

let root: string;
const git = (...args: string[]): void => void execFileSync(`git`, args, { cwd: root, stdio: `ignore` });
const write = (path: string, content: string): void => {
    mkdirSync(join(root, path, `..`), { recursive: true });
    writeFileSync(join(root, path), content);
};
const run = (...args: string[]): { status: number; stdout: string; stderr: string } => {
    try {
        const stdout = execFileSync(`node`, [BIN, ...args, `--root`, root, `--from`, `published`], {
            encoding: `utf8`,
            cwd: root,
            env: { ...process.env, INTENTIC_TURN_OWNER: `` },
            stdio: [`ignore`, `pipe`, `pipe`],
        });
        return { status: 0, stdout, stderr: `` };
    } catch (error) {
        const failure = error as { status: number; stdout: string; stderr: string };
        return { status: failure.status, stdout: failure.stdout, stderr: failure.stderr };
    }
};
const index = () => {
    const parsed = parseDocIndex(run(`check`).stdout);
    if (parsed === undefined) {
        throw new Error(`check printed no index`);
    }
    return parsed;
};
const page = (title: string): string => `# ${title}\n\nWhat ${title} is, in one sentence.\n`;

beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), `intentic-docs-map-`));
    git(`init`, `-q`);
    git(`config`, `user.email`, `t@t.t`);
    git(`config`, `user.name`, `t`);
    write(`package.json`, `{ "name": "root" }\n`);
    write(`docs/architecture/repo.json`, `{ "repo": "", "provenance": { "sourceRev": "x", "generatedAt": 1 } }\n`);
    write(`docs/architecture/repo.md`, `# root\n\nThe repository, mentioning _app/web which must not become a topic.\n`);

    write(`_deploy/graph/package.json`, `{ "name": "@t/graph" }\n`);
    write(`_deploy/graph/src/index.ts`, `export const graph = 1;\n`);
    write(`_deploy/graph/README.md`, page(`@t/graph`));
    write(`_deploy/graph-kit/package.json`, `{ "name": "@t/graph-kit" }\n`);
    write(`_deploy/graph-kit/README.md`, page(`@t/graph-kit`));
    write(`server/package.json`, `{ "name": "@t/server" }\n`);
    write(`server/README.md`, page(`@t/server`));

    // A layered package: a surface file, a foundation unit, and a shelf whose subdirectories are units of their own.
    write(`_app/web/package.json`, `{ "name": "@t/web", "dependencies": { "@t/graph": "*" } }\n`);
    write(`_app/web/README.md`, page(`@t/web`));
    write(
        `_app/web/layers.json`,
        JSON.stringify({
            root: `src`,
            shelves: [`features`],
            layers: [
                { name: `foundation`, about: `plumbing`, units: [`lib`] },
                { name: `features`, about: `what the reader sees`, units: [`features`] },
            ],
        }),
    );
    write(`_app/web/src/main.ts`, `import { a } from "./lib/a.js";\nimport { chat } from "./features/chat/chat";\nexport { a, chat };\n`);
    write(`_app/web/src/lib/a.ts`, `export const a = 1;\nexport type A = number;\n`);
    write(`_app/web/src/lib/b.ts`, `export const b = 2;\n`);
    write(
        `_app/web/src/features/chat/chat.ts`,
        [
            `import { a } from "../../lib/a.js";`,
            `import type { A } from "../../lib/a";`,
            `import { b } from "../../lib/b";`,
            `import { graph } from "@t/graph";`,
            `import { ref } from "vue";`,
            `export const chat: A = a + b + graph;`,
            `export const later = () => import("../files/list");`,
            ``,
        ].join(`\n`),
    );
    write(`_app/web/src/features/files/list.ts`, `import { a } from "../../lib/a";\nexport const list = a;\n`);
    // Tests and their helpers are not what the package runs, whatever they import.
    write(`_app/web/src/lib/a.test.ts`, `import { chat } from "../features/chat/chat";\nimport { b } from "./b";\n`);
    write(`_app/web/src/lib/a.testing.ts`, `import { list } from "../features/files/list";\n`);

    write(
        `docs/architecture/topology.md`,
        [
            `# Where things run`,
            ``,
            `Every part, and the machine it is on. More after the first sentence.`,
            ``,
            `The editor is [_app/web](../../_app/web/README.md), and it reads \`_deploy/graph\` through _app/web/src/main.ts.`,
            `_deploy/graph-kit is a different package from _deploy/graph, and a server is not \`server\` unless it is a path: server/src.`,
            ``,
        ].join(`\n`),
    );
    write(`docs/architecture/glossary-notes.md`, `No heading here, so the file names it.\n`);
    git(`add`, `-A`);
    git(`commit`, `-qm`, `initial`);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe(`topics`, () => {
    it(`records every topic page beside the map, but not the map's own page`, () => {
        expect(index().topics.map((topic) => topic.file)).toEqual([`glossary-notes.md`, `topology.md`]);
    });

    it(`takes the title from the H1 and the one-liner from the lead sentence, as a README's`, () => {
        const topology = index().topics.find((topic) => topic.file === `topology.md`);
        expect(topology).toMatchObject({ title: `Where things run`, oneLiner: `Every part, and the machine it is on.` });
        expect(index().topics.find((topic) => topic.file === `glossary-notes.md`)?.title).toBe(`glossary-notes`);
    });

    it(`counts each documented package's mentions as paths, most-mentioned first`, () => {
        expect(index().topics.find((topic) => topic.file === `topology.md`)?.packages).toEqual([
            // The link, its label, and a file inside it.
            { dir: `_app/web`, mentions: 3 },
            // Not inside `_deploy/graph-kit`.
            { dir: `_deploy/graph`, mentions: 2 },
            // A one-word dir counts where it reads as a path, not as the word.
            { dir: `server`, mentions: 2 },
            { dir: `_deploy/graph-kit`, mentions: 1 },
        ]);
    });
});

describe(`a layered package's inside`, () => {
    const inside = () => index().entries.find((entry) => entry.dir === `_app/web`)?.inside;

    it(`is measured only for a package that declares layers`, () => {
        expect(index().entries.find((entry) => entry.dir === `_deploy/graph`)?.inside).toBeUndefined();
        expect(inside()?.layers).toEqual([
            { name: `foundation`, about: `plumbing` },
            { name: `features`, about: `what the reader sees` },
        ]);
    });

    it(`makes the root's files one unit and each shelf subdirectory its own, sized without tests`, () => {
        expect(inside()?.units).toEqual([
            { id: `features/chat`, layer: `features`, loc: 8, files: 1, entries: [{ file: `src/features/chat/chat.ts`, count: 1 }] },
            { id: `lib`, layer: `foundation`, loc: 5, files: 2, entries: [{ file: `src/lib/a.ts`, count: 3 }, { file: `src/lib/b.ts`, count: 1 }] },
            { id: `(surface)`, layer: `surface`, loc: 4, files: 1, entries: [] },
            { id: `features/files`, layer: `features`, loc: 3, files: 1, entries: [{ file: `src/features/files/list.ts`, count: 1 }] },
        ]);
    });

    it(`counts value imports between units, dynamic ones included and type-only ones not, as triples`, () => {
        // features/chat → lib: `a` and `b`, not the type import; tests and *.testing.ts import nothing here.
        expect(inside()?.imports).toEqual([
            [`features/chat`, `lib`, 2],
            [`(surface)`, `features/chat`, 1],
            [`(surface)`, `lib`, 1],
            [`features/chat`, `features/files`, 1],
            [`features/files`, `lib`, 1],
        ]);
    });

    it(`counts imports of other documented packages by their npm name, recorded by dir`, () => {
        expect(inside()?.packages).toEqual([[`features/chat`, `_deploy/graph`, 1]]);
    });

    it(`writes an import as one line of the index`, () => {
        expect(run(`check`, `--write`).status).toBe(0);
        const text = readFileSync(join(root, `docs/architecture/index.json`), `utf8`);
        expect(text).toContain(`["features/chat", "lib", 2]`);
        expect(parseDocIndex(text)?.entries.find((entry) => entry.dir === `_app/web`)?.inside?.imports[0]).toEqual([`features/chat`, `lib`, 2]);
    });
});

describe(`repo.html`, () => {
    const SEALED = `<!doctype html><html><head><style>.map{color:var(--foreground)}</style></head><body><div class="map"></div><img src="data:image/png;base64,AAAA"><script>const d = window.intenticDocs?.data; document.createElementNS("http://www.w3.org/2000/svg", "svg"); const u = \`<img src="\${d}">\`;</script><a href="https://example.com">a link is no load</a></body></html>`;

    it(`passes a self-contained page`, () => {
        write(`docs/architecture/repo.html`, SEALED);
        expect(run(`validate`).stderr).not.toContain(`repo.html`);
        expect(run(`check`).status).toBe(0);
    });

    it(`refuses anything the page would load from outside itself, and names each`, () => {
        write(
            `docs/architecture/repo.html`,
            [
                `<link rel="stylesheet" href="https://fonts.example/css">`,
                `<script src="vendor/d3.js"></script>`,
                `<style>@import url("theme.css"); .x { background: url(//cdn.example/bg.png) }</style>`,
                `<img srcset="data:image/png;base64,AA 1x, https://img.example/b.png 2x">`,
                `<script type="module">import * as d3 from "https://cdn.example/d3.js"; fetch("https://api.example/x"); new WebSocket("wss://x.example");</script>`,
            ].join(`\n`),
        );
        const result = run(`validate`);
        expect(result.status).toBe(1);
        for (const named of [`fonts.example/css`, `vendor/d3.js`, `theme.css`, `//cdn.example/bg.png`, `img.example/b.png`, `cdn.example/d3.js`, `api.example/x`, `wss://x.example`]) {
            expect(result.stderr).toContain(named);
        }
        // Still indexed, since the index is facts; but the run fails and says why.
        const checked = run(`check`);
        expect(checked.status).toBe(1);
        expect(parseDocIndex(checked.stdout)?.entries.length).toBeGreaterThan(0);
        expect(checked.stderr).toContain(`repo.html`);
    });

    it(`refuses a page past the size budget`, () => {
        write(`docs/architecture/repo.html`, `<p>${`x`.repeat(300 * 1024)}</p>`);
        const result = run(`validate`);
        expect(result.status).toBe(1);
        expect(result.stderr).toMatch(/repo\.html is \d+ KB, past the 256 KB budget/);
    });
});
