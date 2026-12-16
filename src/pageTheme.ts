import type { IntenticApi } from "@intentic/extension-api";
import { onScopeDispose, shallowRef, type ShallowRef } from "vue";
import { PAGE_FALLBACK_THEMES, PAGE_THEME_VARIABLES, type PageAppearance, type PageTheme, type PageThemeVariable } from "./pageSeal.js";

// The theme an interactive page wears: the host's own look, read off the roles its stylesheet defines on the document
// this extension renders into, resolved to concrete values, since the sealed frame has none of the host's variables to
// resolve them against. The same reading the chat's frame makes (the editor's chat/transcript/pages/pageTheme.ts), with
// light or dark taken from the published `api.theme`; a role that does not resolve keeps the fallback colour, so a
// host that renames one degrades to a close match instead of a blank.

// Each page variable, by the host role it is read from (the editor's ui/styles/semantic-colors.css), as the chat reads it.
const ROLES: Partial<Readonly<Record<PageThemeVariable, string>>> = {
    "--background": `--color-canvas`,
    "--foreground": `--color-content`,
    "--card": `--color-card`,
    "--card-foreground": `--color-content`,
    "--muted": `--color-overlay`,
    "--muted-foreground": `--color-muted`,
    "--border": `--color-line`,
    "--input": `--color-line-strong`,
    "--ring": `--color-link`,
    "--primary": `--color-primary-fill`,
    "--primary-foreground": `--color-fill-content`,
    "--accent": `--color-link`,
    "--accent-foreground": `--color-fill-content`,
    "--success": `--color-success`,
    "--warning": `--color-warning`,
    "--danger": `--color-danger`,
    "--info": `--color-info`,
    "--chart-1": `--color-series-1`,
    "--chart-2": `--color-series-2`,
    "--chart-3": `--color-series-3`,
    "--chart-4": `--color-series-4`,
    "--chart-5": `--color-series-5`,
    "--code-background": `--color-overlay`,
};

// Read straight off the root, as the host sets them.
const FONTS: Partial<Readonly<Record<PageThemeVariable, string>>> = {
    "--font-sans": `--font-sans`,
    "--font-mono": `--font-mono`,
};

// The theme as the host stands now.
export const currentPageTheme = (appearance: PageAppearance): PageTheme => {
    const variables: Record<PageThemeVariable, string> = { ...PAGE_FALLBACK_THEMES[appearance].variables };
    if (typeof document === `undefined`) {
        return { appearance, variables };
    }
    const probe = document.createElement(`span`);
    probe.style.display = `none`;
    document.body.append(probe);
    try {
        for (const [name, role] of Object.entries(ROLES) as [PageThemeVariable, string][]) {
            probe.style.color = ``;
            // Transparent when the role is missing, which the line below skips: a bare `var()` of an unset role is
            // invalid, so `color` would inherit the body's and every renamed role would read as the text colour.
            probe.style.color = `var(${role}, rgba(0, 0, 0, 0))`;
            const colour = getComputedStyle(probe).color;
            if (colour !== `` && colour !== `rgba(0, 0, 0, 0)`) {
                variables[name] = colour;
            }
        }
    } finally {
        probe.remove();
    }
    const root = getComputedStyle(document.documentElement);
    for (const [name, property] of Object.entries(FONTS) as [PageThemeVariable, string][]) {
        const value = root.getPropertyValue(property).trim();
        if (value !== ``) {
            variables[name] = value;
        }
    }
    return { appearance, variables };
};

// The same theme, compared by value: a re-read that changed nothing posts nothing.
export const sameTheme = (left: PageTheme, right: PageTheme): boolean =>
    left.appearance === right.appearance && PAGE_THEME_VARIABLES.every((name) => left.variables[name] === right.variables[name]);

// The live theme: read again when the host says light or dark changed, and when the document's root changes what the
// roles resolve to (an accent or a skin, which `api.theme` does not announce). A frame later than the event, since the
// host may restyle the root after telling its listeners.
export const usePageTheme = (api: IntenticApi): ShallowRef<PageTheme> => {
    const theme = shallowRef(currentPageTheme(api.theme.mode()));
    let pending = 0;
    const reread = (): void => {
        if (pending !== 0 || typeof requestAnimationFrame === `undefined`) {
            return;
        }
        pending = requestAnimationFrame(() => {
            pending = 0;
            const next = currentPageTheme(api.theme.mode());
            if (!sameTheme(next, theme.value)) {
                theme.value = next;
            }
        });
    };
    const subscription = api.theme.onDidChange(reread);
    const observer =
        typeof MutationObserver === `undefined` || typeof document === `undefined`
            ? undefined
            : new MutationObserver(reread);
    observer?.observe(document.documentElement, { attributes: true, attributeFilter: [`data-mode`, `style`, `class`, `data-skin`, `data-look`] });
    onScopeDispose(() => {
        subscription.dispose();
        observer?.disconnect();
        if (pending !== 0) {
            cancelAnimationFrame(pending);
        }
    });
    return theme;
};

// The host's own faces for the page's two families, carried in as data, since the sealed frame can fetch nothing: a
// page set in `var(--font-sans)` then reads in the face the host does instead of the system's. Read from the host's
// `@font-face` rules for the first family each variable names, fetched once per window from the host's own origin.
// Past the budget, or on any failure, the page keeps the system fallback the variables already name.
const FONT_BUDGET_BYTES = 768 * 1024;
let fontsCss: Promise<string> | undefined;

const firstFamily = (stack: string): string | undefined =>
    stack
        .split(`,`)[0]
        ?.trim()
        .replace(/^["']|["']$/g, ``) || undefined;

const asDataUrl = async (url: string): Promise<{ readonly url: string; readonly bytes: number } | undefined> => {
    const answer = await fetch(url);
    if (!answer.ok) {
        return undefined;
    }
    const blob = await answer.blob();
    const reader = new FileReader();
    const read = new Promise<string>((done, fail) => {
        reader.onload = () => done(String(reader.result));
        reader.onerror = () => fail(reader.error);
    });
    reader.readAsDataURL(blob);
    return { url: await read, bytes: blob.size };
};

const faceRules = (families: ReadonlySet<string>): CSSFontFaceRule[] =>
    [...document.styleSheets].flatMap((sheet) => {
        let rules: CSSRuleList;
        try {
            rules = sheet.cssRules;
        } catch {
            // Another origin's stylesheet keeps its rules to itself; the host's own faces are never one.
            return [];
        }
        return [...rules].filter(
            (rule): rule is CSSFontFaceRule =>
                rule instanceof CSSFontFaceRule && families.has(rule.style.getPropertyValue(`font-family`).trim().replace(/^["']|["']$/g, ``)),
        );
    });

const readHostFonts = async (theme: PageTheme): Promise<string> => {
    const families = new Set([firstFamily(theme.variables[`--font-sans`]), firstFamily(theme.variables[`--font-mono`])].filter((family) => family !== undefined));
    let spent = 0;
    const faces = await Promise.all(
        faceRules(families).map(async (rule) => {
            const base = rule.parentStyleSheet?.href ?? document.baseURI;
            const urls = [...rule.style.getPropertyValue(`src`).matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g)].map((match) => match[2] ?? ``);
            let css = rule.cssText;
            for (const raw of urls) {
                const carried = await asDataUrl(new URL(raw, base).href).catch(() => undefined);
                if (carried === undefined || spent + carried.bytes > FONT_BUDGET_BYTES) {
                    return ``;
                }
                spent += carried.bytes;
                css = css.split(raw).join(carried.url);
            }
            return css;
        }),
    );
    return faces.join(``);
};

// The faces as CSS, read once per window; empty where they cannot be carried.
export const hostFontsCss = (theme: PageTheme): Promise<string> => {
    if (typeof document === `undefined` || typeof fetch === `undefined`) {
        return Promise.resolve(``);
    }
    fontsCss ??= readHostFonts(theme).catch(() => ``);
    return fontsCss;
};
