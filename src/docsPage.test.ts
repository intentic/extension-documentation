import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import type { DocIndex, RepoDoc } from "./docModel.js";
import {
    buildDocsPage,
    dataMessage,
    DOCS_BRIDGE,
    DOCS_SHELL,
    docsPageData,
    type DocsPageData,
    pageMessage,
    readDocsAsk,
    readViewState,
    STATE_MAX_CHARS,
    themeMessage,
} from "./docsPage.js";
import { PAGE_BRIDGE, PAGE_FALLBACK_THEMES, SEALED_PAGE_POLICY } from "./pageSeal.js";

const rpc = (method: string, params?: unknown) => ({ jsonrpc: `2.0`, method, ...(params === undefined ? {} : { params }) });

const repoDoc: RepoDoc = {
    repo: `intentic`,
    components: [{ id: `editor`, name: `The editor`, oneLiner: `What you look at.`, packages: [`_editor/web`], accent: `1` }],
    glossary: [{ term: `turn`, means: `one request and its answer` }],
    reading: [`_editor/web`],
    provenance: { generatedAt: 1, sourceRev: `abc` },
};
const index: DocIndex = {
    repo: `intentic`,
    generatedAt: 2,
    entries: [
        {
            dir: `_editor/web`,
            oneLiner: `The editor.`,
            anchors: [{ path: `_editor/web/src/App.vue`, what: `the shell` }],
            files: 3,
            loc: 40,
            hasTests: true,
            readmeRev: `r`,
            updatedAt: 1,
            stale: false,
            behind: 0,
            inside: { layers: [{ name: `foundation`, about: `` }], units: [], imports: [[`a`, `b`, 2]], packages: [] },
        },
    ],
    edges: [],
    orphans: [],
    undocumented: [],
    topics: [{ file: `topology.md`, title: `Topology`, oneLiner: `Where things run.`, packages: [{ dir: `_editor/web`, mentions: 3 }] }],
};

// The page's own messages, read the way the view reads them: anything that is not exactly one of these is nothing.
describe(`readDocsAsk`, () => {
    it(`reads each ask the page's helper makes`, () => {
        expect(readDocsAsk(rpc(DOCS_BRIDGE.ready))).toEqual({ kind: `ready` });
        expect(readDocsAsk(rpc(PAGE_BRIDGE.sizeChanged, { height: 612.4 }))).toEqual({ kind: `size`, height: 612.4 });
        expect(readDocsAsk(rpc(DOCS_BRIDGE.openDoc, { dir: `_editor/web` }))).toEqual({ kind: `openDoc`, dir: `_editor/web` });
        expect(readDocsAsk(rpc(DOCS_BRIDGE.openOverview))).toEqual({ kind: `openOverview` });
        expect(readDocsAsk(rpc(DOCS_BRIDGE.openFile, { path: `docs/architecture/topology.md` }))).toEqual({
            kind: `openFile`,
            path: `docs/architecture/topology.md`,
        });
        expect(readDocsAsk(rpc(PAGE_BRIDGE.openLink, { url: `https://example.com/x` }))).toEqual({ kind: `openLink`, url: `https://example.com/x` });
        expect(readDocsAsk(rpc(DOCS_BRIDGE.setState, { state: { focus: `sandbox`, lens: undefined } }))).toEqual({
            kind: `setState`,
            state: `{"focus":"sandbox"}`,
        });
        expect(readDocsAsk(rpc(DOCS_BRIDGE.setState, { state: null }))).toEqual({ kind: `setState`, state: undefined });
    });

    it(`ignores anything that is not a bridge message`, () => {
        for (const junk of [undefined, null, 4, `ready`, [], {}, { method: DOCS_BRIDGE.ready }, { jsonrpc: `1.0`, method: DOCS_BRIDGE.ready }, rpc(`ui/message`), rpc(`intentic/submit`)]) {
            expect(readDocsAsk(junk)).toBeUndefined();
        }
    });

    it(`refuses a path that climbs out of the repository, is absolute, or names a scheme`, () => {
        for (const path of [`../secrets`, `docs/../../x`, `/etc/passwd`, `C:\\x`, `javascript:alert(1)`, ``, `  `, `a//b`, 5, undefined]) {
            expect(readDocsAsk(rpc(DOCS_BRIDGE.openFile, { path }))).toBeUndefined();
            expect(readDocsAsk(rpc(DOCS_BRIDGE.openDoc, { dir: path }))).toBeUndefined();
        }
    });

    it(`opens only web addresses in a tab`, () => {
        for (const url of [`javascript:alert(1)`, `file:///etc/passwd`, `//example.com`, `data:text/html,x`, 3]) {
            expect(readDocsAsk(rpc(PAGE_BRIDGE.openLink, { url }))).toBeUndefined();
        }
    });

    it(`refuses a height that is not one`, () => {
        for (const height of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, `600`, undefined]) {
            expect(readDocsAsk(rpc(PAGE_BRIDGE.sizeChanged, { height }))).toBeUndefined();
        }
    });

    it(`keeps a state only if it is JSON that fits a link`, () => {
        expect(readDocsAsk(rpc(DOCS_BRIDGE.setState, {}))).toBeUndefined();
        expect(readDocsAsk(rpc(DOCS_BRIDGE.setState, { state: 1n }))).toBeUndefined();
        const cyclic: Record<string, unknown> = {};
        cyclic[`self`] = cyclic;
        expect(readDocsAsk(rpc(DOCS_BRIDGE.setState, { state: cyclic }))).toBeUndefined();
        expect(readDocsAsk(rpc(DOCS_BRIDGE.setState, { state: { long: `x`.repeat(STATE_MAX_CHARS) } }))).toBeUndefined();
    });

    it(`reads the URL's state back, and junk as none`, () => {
        expect(readViewState(`{"focus":"sandbox"}`)).toEqual({ focus: `sandbox` });
        expect(readViewState(`{not json`)).toBeUndefined();
        expect(readViewState(``)).toBeUndefined();
        expect(readViewState(undefined)).toBeUndefined();
    });
});

describe(`docsPageData`, () => {
    it(`is the shape the page reads, with topics lifted out of the index and each entry's inside intact`, () => {
        const data = docsPageData(`intentic`, repoDoc, index, { focus: `editor` });
        expect(Object.keys(data).toSorted()).toEqual([`index`, `repo`, `repoDoc`, `state`, `topics`]);
        expect(data.topics).toEqual(index.topics);
        expect(data.index).not.toHaveProperty(`topics`);
        expect(data.index?.entries[0]?.inside?.imports).toEqual([[`a`, `b`, 2]]);
        expect(data.state).toEqual({ focus: `editor` });
    });

    it(`answers an empty set for a repository with no index yet`, () => {
        expect(docsPageData(``, undefined, undefined, undefined)).toEqual({ repo: ``, repoDoc: undefined, index: undefined, topics: [], state: undefined });
    });
});

const data = docsPageData(`intentic`, repoDoc, index, undefined);
const theme = PAGE_FALLBACK_THEMES.dark;

describe(`buildDocsPage`, () => {
    it(`puts the seal first in the head, ahead of anything the page names`, () => {
        const page = buildDocsPage(`<!doctype html><html><head><script src="https://cdn.example/x.js"></script></head><body>map</body></html>`, theme, data);
        const policy = page.indexOf(`Content-Security-Policy`);
        expect(policy).toBeGreaterThan(page.indexOf(`<head>`));
        expect(policy).toBeLessThan(page.indexOf(`cdn.example`));
        expect(page).toContain(SEALED_PAGE_POLICY);
        expect(SEALED_PAGE_POLICY).toContain(`default-src 'none'`);
        expect(page.indexOf(`window.intenticDocs`)).toBeLessThan(page.indexOf(`cdn.example`));
    });

    it(`gives a page written without a head one`, () => {
        const page = buildDocsPage(`<div>bare</div>`, theme, data);
        expect(page.startsWith(`<!doctype html><head><meta http-equiv="Content-Security-Policy"`)).toBe(true);
        expect(page.endsWith(`<div>bare</div>`)).toBe(true);
    });

    it(`starts the page in the host's theme`, () => {
        const page = buildDocsPage(`<p>x</p>`, theme, data);
        expect(page).toContain(`--background:${theme.variables[`--background`]}`);
        expect(page).toContain(`color-scheme:dark`);
    });

    it(`carries data that cannot end the script it sits in`, () => {
        const hostile = docsPageData(`x`, { ...repoDoc, glossary: [{ term: `</script><script>alert(1)</script>`, means: `y` }] }, undefined, undefined);
        const page = buildDocsPage(`<p>x</p>`, theme, hostile);
        expect(page).not.toContain(`</script><script>alert(1)`);
        expect(page.match(/<\/script>/g)?.length).toBe(1);
    });

    it(`keeps host faces from closing their style element early`, () => {
        const page = buildDocsPage(`<p>x</p>`, theme, data, `@font-face{src:url(data:font/woff2;base64,AAAA)}</style><script>x()</script>`);
        expect(page).toContain(`<style id="intentic-fonts">`);
        expect(page).not.toContain(`</style><script>x()`);
    });
});

// The page's half of the bridge, run as it runs in the frame (a stand-in window whose parent records what it is told),
// so the helper and the view's parser are proven to speak the same words.
const runHelper = (initial: DocsPageData) => {
    const page = buildDocsPage(`<p>x</p>`, theme, initial);
    const script = /<script>([\s\S]*?)<\/script>/.exec(page)?.[1] ?? ``;
    const posted: unknown[] = [];
    const parent = { postMessage: (message: unknown) => posted.push(message) };
    const listeners: Record<string, ((event: unknown) => void)[]> = {};
    const on = (type: string, listener: (event: unknown) => void): void => {
        (listeners[type] ??= []).push(listener);
    };
    const events: { type: string; detail: unknown }[] = [];
    const style = { textContent: `` };
    const window: Record<string, unknown> = { parent, addEventListener: on };
    const document = {
        getElementById: (id: string) => (id === `intentic-theme` ? style : null),
        addEventListener: on,
        dispatchEvent: (event: { type: string; detail: unknown }) => events.push(event),
        documentElement: { scrollHeight: 700, clientHeight: 700, getBoundingClientRect: () => ({ height: 700 }) },
        body: null,
    };
    class CustomEvent {
        constructor(
            readonly type: string,
            init: { detail: unknown },
        ) {
            this.detail = init.detail;
        }
        readonly detail: unknown;
    }
    runInNewContext(script, { window, document, CustomEvent, Element: function Element() {}, navigator: {}, setTimeout: () => 0 });
    const docs = window[`intenticDocs`] as {
        data: DocsPageData;
        theme: unknown;
        onData: (cb: (data: unknown) => void) => () => void;
        onTheme: (cb: (theme: unknown) => void) => () => void;
        openDoc: (dir: string) => void;
        openOverview: () => void;
        openFile: (path: string) => void;
        setState: (state: unknown) => void;
        setHeight: (px: number | undefined) => void;
    };
    const fromParent = (data: unknown): void => listeners[`message`]?.forEach((listener) => listener({ source: parent, data }));
    const click = (href: string): void => {
        const anchor = { getAttribute: () => href };
        listeners[`click`]?.forEach((listener) =>
            listener({ target: { closest: () => anchor }, button: 0, defaultPrevented: false, preventDefault: () => undefined }),
        );
    };
    return { docs, posted, style, events, listeners, parent, fromParent, click };
};

describe(`the page's helper`, () => {
    it(`has the set synchronously at load, and its asks are ones the view reads`, () => {
        const { docs, posted } = runHelper({ ...data, state: { focus: `editor` } });
        expect(docs.data.repo).toBe(`intentic`);
        expect(docs.data.index?.entries[0]?.inside?.imports).toEqual([[`a`, `b`, 2]]);
        expect(docs.data.state).toEqual({ focus: `editor` });

        docs.openDoc(`_editor/web`);
        docs.openOverview();
        docs.openFile(`_editor/web/src/App.vue`);
        docs.setState({ focus: `sandbox`, pkg: undefined });
        docs.setHeight(900);
        expect(posted.map(readDocsAsk)).toEqual([
            { kind: `openDoc`, dir: `_editor/web` },
            { kind: `openOverview` },
            { kind: `openFile`, path: `_editor/web/src/App.vue` },
            { kind: `setState`, state: `{"focus":"sandbox"}` },
            { kind: `size`, height: 900 },
        ]);
        // What it saved is what it reads back, without waiting for a reload.
        expect(docs.data.state).toEqual({ focus: `sandbox` });
        docs.setHeight(undefined);
        expect(readDocsAsk(posted.at(-1))).toEqual({ kind: `size`, height: 700 });
    });

    it(`takes a new set and a new theme from its own parent only, without reloading`, () => {
        const { docs, style, events, listeners, fromParent } = runHelper(data);
        const seen: unknown[] = [];
        const themes: unknown[] = [];
        const off = docs.onData((next) => seen.push(next));
        docs.onTheme((next) => themes.push(next));

        const next = docsPageData(`intentic`, repoDoc, { ...index, generatedAt: 3 }, undefined);
        listeners[`message`]?.forEach((listener) => listener({ source: {}, data: dataMessage(next) }));
        expect(seen).toEqual([]);
        fromParent(dataMessage(next));
        expect(seen).toEqual([next]);
        expect(docs.data).toEqual(next);
        off();
        fromParent(dataMessage(data));
        expect(seen).toHaveLength(1);

        fromParent(themeMessage(PAGE_FALLBACK_THEMES.light));
        expect(style.textContent).toContain(`color-scheme:light`);
        expect(style.textContent).toContain(`--background:${PAGE_FALLBACK_THEMES.light.variables[`--background`]}`);
        expect(themes).toEqual([{ appearance: `light`, variables: PAGE_FALLBACK_THEMES.light.variables }]);
        // Pages written for the chat's frame listen for the same event.
        expect(events.map((event) => event.type)).toEqual([`intentic:theme`]);
    });

    it(`sends a page's links where the view opens them, and never navigates the frame`, () => {
        const { posted, click } = runHelper(data);
        click(`topology.md`);
        click(`../../_editor/web/README.md#key-files`);
        click(`https://example.com/a`);
        click(`../../../outside.md`);
        click(`/absolute.md`);
        click(`mailto:x@y.z`);
        expect(posted.map(readDocsAsk)).toEqual([
            { kind: `openFile`, path: `docs/architecture/topology.md` },
            { kind: `openFile`, path: `_editor/web/README.md` },
            { kind: `openLink`, url: `https://example.com/a` },
        ]);
    });
});

// The frame's srcdoc holds no page: it asks for one each time it loads, which is what brings a reloading page the newest
// set, theme and state.
describe(`DOCS_SHELL`, () => {
    const runShell = (width: number) => {
        const script = /<script>([\s\S]*)<\/script>/.exec(DOCS_SHELL)?.[1] ?? ``;
        const posted: unknown[] = [];
        const written: string[] = [];
        const parent = { postMessage: (message: unknown) => posted.push(message) };
        const listeners: Record<string, ((event: unknown) => void)[]> = {};
        const window = { parent, innerWidth: width };
        const document = { open: () => undefined, write: (html: string) => written.push(html), close: () => undefined };
        runInNewContext(script, {
            window,
            document,
            addEventListener: (type: string, listener: (event: unknown) => void) => (listeners[type] ??= []).push(listener),
            removeEventListener: () => undefined,
            requestAnimationFrame: () => 0,
        });
        const say = (source: unknown, data: unknown): void => listeners[`message`]?.forEach((listener) => listener({ source, data }));
        return { posted, written, parent, say, window, listeners };
    };

    it(`asks for its page, and writes only what its own parent sends`, () => {
        const { posted, written, parent, say } = runShell(800);
        expect(posted.map(readDocsAsk)).toEqual([{ kind: `ready` }]);
        say({}, pageMessage(`<p>from elsewhere</p>`));
        expect(written).toEqual([]);
        say(parent, pageMessage(`<p>the map</p>`));
        expect(written).toEqual([`<p>the map</p>`]);
        say(parent, pageMessage(`<p>again</p>`));
        expect(written).toHaveLength(1);
    });

    it(`waits for a width before writing`, () => {
        const { written, parent, say, window, listeners } = runShell(0);
        say(parent, pageMessage(`<p>the map</p>`));
        expect(written).toEqual([]);
        window.innerWidth = 640;
        listeners[`resize`]?.forEach((listener) => listener({}));
        expect(written).toEqual([`<p>the map</p>`]);
    });
});
