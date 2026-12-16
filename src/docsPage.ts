import type { DocIndex, DocTopic, RepoDoc } from "./docModel.js";
import { CONTAINED_SCROLL, intoHead, PAGE_BASE_CSS, PAGE_BRIDGE, PAGE_THEME_VARIABLES, type PageTheme, pageThemeCss, SEALED_PAGE_POLICY } from "./pageSeal.js";
import { DOCS_DIR } from "./paths.js";

// A repository's interactive page (`docs/architecture/repo.html`), as the Overview draws it: sealed in a frame with an
// opaque origin and no network (`sandbox="allow-scripts"`, the chat's policy first in its head), wearing the host's
// theme, handed the documentation set's facts, and able to ask the view for exactly four things: open a package's page,
// open the overview, open a file, remember its own view state. Everything it says arrives here as a message and is read
// by `readDocsAsk`; anything else is nothing.

// What the page is handed: `window.intenticDocs.data` at load, and again through `onData` when the set changes.
export interface DocsPageData {
    readonly repo: string;
    readonly repoDoc: RepoDoc | undefined;
    // The generated index, with its entries' `inside` intact; its topics are lifted out to `topics`.
    readonly index: Omit<DocIndex, "topics"> | undefined;
    readonly topics: readonly DocTopic[];
    // What the page last gave `setState`, as the URL holds it; undefined for a page opened fresh.
    readonly state: unknown;
}

export const docsPageData = (repo: string, repoDoc: RepoDoc | undefined, index: DocIndex | undefined, state: unknown): DocsPageData => {
    if (index === undefined) {
        return { repo, repoDoc, index: undefined, topics: [], state };
    }
    const { topics, ...rest } = index;
    return { repo, repoDoc, index: rest, topics, state };
};

// The page's own methods, beside the two it shares with the chat's frame (PAGE_BRIDGE): ours are `intentic/docs/…`, as
// the chat's own are `intentic/…`.
export const DOCS_BRIDGE = {
    // The shell, once per load: hand me the page. Answered with `page`, built fresh, so a reload sees the newest set.
    ready: `intentic/docs/ready`,
    page: `intentic/docs/page`,
    data: `intentic/docs/data`,
    fonts: `intentic/docs/fonts`,
    openDoc: `intentic/docs/open-doc`,
    openOverview: `intentic/docs/open-overview`,
    openFile: `intentic/docs/open-file`,
    setState: `intentic/docs/set-state`,
} as const;

// The URL's room for a page's view state: a link carries it, so it stays a link's size.
export const STATE_MAX_CHARS = 2000;

// How tall the frame may be: never a sliver while the page lays out, and never a page that grows itself without end (a
// `100vh` that adds its own margin), which scrolls inside the frame past this.
export const FRAME_MIN_HEIGHT = 120;
export const FRAME_MAX_HEIGHT = 4000;

// How far the page may draw past its own edges, as the chat's frame allows (PAGE_BLEED there): the frame is this much
// wider than the column on each side and the page's root inset by as much, so a focus ring on a flush edge shows.
export const PAGE_BLEED = 6;

// The page's half, run first in its head, after the seal: `window.intenticDocs`, the theme as it changes, its height as
// it changes, and its links. A link to a place in the page scrolls there; to the internet, opens a tab (asked of the
// view); to a file beside the page, opens that file in the Workspace; nothing navigates the frame itself.
const HELPER = `(function(){
var init=__INIT__,names=${JSON.stringify(PAGE_THEME_VARIABLES)},base=${JSON.stringify(PAGE_BASE_CSS)},bleed=${PAGE_BLEED};
var style=document.getElementById("intentic-theme"),framed=window.parent!==window,data=init.data,theme=init.theme,dataCbs=[],themeCbs=[];
function post(method,params){if(framed)window.parent.postMessage({jsonrpc:"2.0",method:method,params:params||{}},"*");}
function call(list,value){list.slice().forEach(function(cb){try{cb(value);}catch(e){setTimeout(function(){throw e;});}});}
function on(list,cb){if(typeof cb!=="function")return function(){};list.push(cb);return function(){var at=list.indexOf(cb);if(at>=0)list.splice(at,1);};}
function css(t){var c=":root{color-scheme:"+t.appearance+";padding:"+bleed+"px;";for(var i=0;i<names.length;i++){var v=t.variables[names[i]];if(typeof v==="string")c+=names[i]+":"+v.replace(/[;{}<>]/g,"")+";";}return c+"}"+base;}
function applyTheme(t){if(!t||typeof t!=="object"||!t.variables||typeof t.variables!=="object")return;theme={appearance:t.appearance==="light"?"light":"dark",variables:t.variables};if(style)style.textContent=css(theme);document.dispatchEvent(new CustomEvent("intentic:theme",{detail:theme}));call(themeCbs,theme);}
function fonts(text){if(typeof text!=="string"||text==="")return;var el=document.getElementById("intentic-fonts");if(!el){el=document.createElement("style");el.id="intentic-fonts";(document.head||document.documentElement).appendChild(el);}el.textContent=text;}
var fixed=null,told=-1;
function size(){var r=document.documentElement,b=document.body,v=fixed!==null?fixed:Math.ceil(Math.max(r.scrollHeight>r.clientHeight?r.scrollHeight:r.getBoundingClientRect().height,b?b.getBoundingClientRect().bottom+bleed:0));if(v===told||v<=0)return;told=v;post(${JSON.stringify(PAGE_BRIDGE.sizeChanged)},{height:v});}
window.addEventListener("message",function(e){if(e.source!==window.parent)return;var d=e.data;if(!d||d.jsonrpc!=="2.0"||!d.params)return;
if(d.method===${JSON.stringify(PAGE_BRIDGE.hostContextChanged)}){applyTheme({appearance:d.params.theme,variables:d.params.styles&&d.params.styles.variables});return;}
if(d.method===${JSON.stringify(DOCS_BRIDGE.data)}&&d.params.data&&typeof d.params.data==="object"){data=d.params.data;api.data=data;call(dataCbs,data);return;}
if(d.method===${JSON.stringify(DOCS_BRIDGE.fonts)})fonts(d.params.css);});
function folded(path){var kept=[],out=false;path.split("/").forEach(function(s){if(s===""||s===".")return;if(s===".."){if(kept.pop()===undefined)out=true;}else kept.push(s);});return out?"":kept.join("/");}
document.addEventListener("click",function(e){var a=e.target&&e.target.closest?e.target.closest("a[href],area[href]"):null;if(!a||e.button!==0||e.defaultPrevented)return;var href=(a.getAttribute("href")||"").trim();e.preventDefault();
if(href.charAt(0)==="#"){var id=href.slice(1);try{id=decodeURIComponent(id);}catch(x){}var t=id&&(document.getElementById(id)||document.getElementsByName(id)[0]);if(t)t.scrollIntoView();return;}
if(/^https?:\\/\\//i.test(href)){post(${JSON.stringify(PAGE_BRIDGE.openLink)},{url:href});return;}
if(href===""||/^[a-z][a-z0-9+.-]*:/i.test(href)||href.charAt(0)==="/")return;
var path=href.split(/[?#]/)[0];try{path=decodeURIComponent(path);}catch(x){}path=folded(init.base+"/"+path);if(path!=="")post(${JSON.stringify(DOCS_BRIDGE.openFile)},{path:path});});
var api=window.intenticDocs={
data:data,
onData:function(cb){return on(dataCbs,cb);},
onTheme:function(cb){return on(themeCbs,cb);},
get theme(){return theme;},
openDoc:function(dir){post(${JSON.stringify(DOCS_BRIDGE.openDoc)},{dir:String(dir)});},
openOverview:function(){post(${JSON.stringify(DOCS_BRIDGE.openOverview)});},
openFile:function(path){post(${JSON.stringify(DOCS_BRIDGE.openFile)},{path:String(path)});},
setState:function(state){var s;try{s=state===undefined||state===null?null:JSON.parse(JSON.stringify(state));}catch(x){return;}data.state=s===null?undefined:s;post(${JSON.stringify(DOCS_BRIDGE.setState)},{state:s});},
setHeight:function(px){fixed=typeof px==="number"&&isFinite(px)&&px>0?Math.ceil(px):null;told=-1;size();}
};
if(framed){if(window.ResizeObserver){var o=new ResizeObserver(size);o.observe(document.documentElement);document.addEventListener("DOMContentLoaded",function(){if(document.body)o.observe(document.body);size();});}window.addEventListener("load",size);setTimeout(size,50);}
})();`;

// A script's JSON, safe inside a `<script>`: nothing in it can end the element.
const scriptJson = (value: unknown): string =>
    (JSON.stringify(value) ?? `null`).replace(/</g, `\\u003c`).replace(/\u2028/g, `\\u2028`).replace(/\u2029/g, `\\u2029`);

// The page as the frame writes it: the seal first in its head (nothing the page names is read before the policy that
// governs it), then the theme, the host's faces when they are already to hand, the scroll guard and the helper, all
// ahead of the page's own head, so its first script already finds `window.intenticDocs.data`.
export const buildDocsPage = (html: string, theme: PageTheme, data: DocsPageData, fonts = ``): string =>
    intoHead(
        html,
        `<meta http-equiv="Content-Security-Policy" content="${SEALED_PAGE_POLICY}">` +
            `<meta name="referrer" content="no-referrer">` +
            `<style id="intentic-theme">${pageThemeCss(theme).replace(`:root{`, `:root{padding:${PAGE_BLEED}px;`)}</style>` +
            (fonts === `` ? `` : `<style id="intentic-fonts">${fonts.replace(/<\/style/gi, `<\\/style`)}</style>`) +
            `<script>${CONTAINED_SCROLL}${HELPER.replace(`__INIT__`, () => scriptJson({ data, theme, base: DOCS_DIR }))}</script>`,
    );

// The frame's `srcdoc`: a shell that asks for the page and writes it into itself, once the frame has a width (a page
// that measures itself as it loads would otherwise draw into 0×0; `sizedFirst` in the contract, which this follows).
// Asking rather than carrying it is what lets a page that reloads itself on `onData` come back with the new set, the
// current theme and its saved state: the frame's own `srcdoc` never changes while the page lives.
export const DOCS_SHELL =
    `<!DOCTYPE html><script>(function(){var page=null,done=false;` +
    `function go(){if(done||page===null||window.innerWidth===0)return;done=true;removeEventListener("resize",go);document.open();document.write(page);document.close();}` +
    `addEventListener("message",function(e){if(e.source!==window.parent||done)return;var d=e.data;` +
    `if(d&&d.jsonrpc==="2.0"&&d.method===${JSON.stringify(DOCS_BRIDGE.page)}&&d.params&&typeof d.params.html==="string"){page=d.params.html;go();}});` +
    `addEventListener("resize",go);function frame(){if(!done){go();if(!done)requestAnimationFrame(frame);}}requestAnimationFrame(frame);` +
    `window.parent.postMessage({jsonrpc:"2.0",method:${JSON.stringify(DOCS_BRIDGE.ready)},params:{}},"*");})()</script>`;

// What the page may ask of the view. Every one is read whole here, from a message the view has already checked came
// from this frame's own window.
export type DocsAsk =
    | { readonly kind: "ready" }
    // The height it needs now: measured, or what it fixed with `setHeight`.
    | { readonly kind: "size"; readonly height: number }
    | { readonly kind: "openDoc"; readonly dir: string }
    | { readonly kind: "openOverview" }
    | { readonly kind: "openFile"; readonly path: string }
    | { readonly kind: "openLink"; readonly url: string }
    // `undefined` clears it; otherwise the JSON text the URL keeps.
    | { readonly kind: "setState"; readonly state: string | undefined };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === `object` && value !== null && !Array.isArray(value);

// A repository-relative path the view may open: no climbing out, no absolute path, no scheme, nothing empty.
export const repoPath = (value: unknown): string | undefined => {
    if (typeof value !== `string`) {
        return undefined;
    }
    const path = value.trim().replace(/^\.\/+/, ``).replace(/\/+$/, ``);
    if (path === `` || path.startsWith(`/`) || path.includes(`\\`) || /^[a-z][a-z0-9+.-]*:/i.test(path) || path.split(`/`).some((part) => part === `..` || part === `.` || part === ``)) {
        return undefined;
    }
    return path;
};

// The state as the URL keeps it, or why not: undefined to clear, the JSON text otherwise; `false` for a value that is
// not JSON or would not fit a link.
const stateText = (value: unknown): string | undefined | false => {
    if (value === null || value === undefined) {
        return undefined;
    }
    let text: string | undefined;
    try {
        text = JSON.stringify(value);
    } catch {
        return false;
    }
    return text === undefined || text.length > STATE_MAX_CHARS ? false : text;
};

// One message, as the ask it is, or undefined for anything that is not one: the page's own scripts can post anything.
export const readDocsAsk = (data: unknown): DocsAsk | undefined => {
    if (!isRecord(data) || data[`jsonrpc`] !== `2.0` || typeof data[`method`] !== `string`) {
        return undefined;
    }
    const params = isRecord(data[`params`]) ? data[`params`] : {};
    switch (data[`method`]) {
        case DOCS_BRIDGE.ready:
            return { kind: `ready` };
        case PAGE_BRIDGE.sizeChanged: {
            const height = params[`height`];
            return typeof height === `number` && Number.isFinite(height) && height > 0 ? { kind: `size`, height } : undefined;
        }
        case DOCS_BRIDGE.openDoc: {
            const dir = repoPath(params[`dir`]);
            return dir === undefined ? undefined : { kind: `openDoc`, dir };
        }
        case DOCS_BRIDGE.openOverview:
            return { kind: `openOverview` };
        case DOCS_BRIDGE.openFile: {
            const path = repoPath(params[`path`]);
            return path === undefined ? undefined : { kind: `openFile`, path };
        }
        case PAGE_BRIDGE.openLink: {
            const url = params[`url`];
            return typeof url === `string` && /^https?:\/\/[^\s]+$/i.test(url.trim()) ? { kind: `openLink`, url: url.trim() } : undefined;
        }
        case DOCS_BRIDGE.setState: {
            if (!(`state` in params)) {
                return undefined;
            }
            const text = stateText(params[`state`]);
            return text === false ? undefined : { kind: `setState`, state: text };
        }
        default:
            return undefined;
    }
};

// The URL's state key back into the value the page saved; anything that is not JSON reads as no state.
export const readViewState = (text: string | undefined): unknown => {
    if (text === undefined || text === ``) {
        return undefined;
    }
    try {
        return JSON.parse(text) as unknown;
    } catch {
        return undefined;
    }
};

// What the view posts into the frame.
export const pageMessage = (html: string) => ({ jsonrpc: `2.0`, method: DOCS_BRIDGE.page, params: { html } }) as const;
export const dataMessage = (data: DocsPageData) => ({ jsonrpc: `2.0`, method: DOCS_BRIDGE.data, params: { data } }) as const;
export const fontsMessage = (css: string) => ({ jsonrpc: `2.0`, method: DOCS_BRIDGE.fonts, params: { css } }) as const;
// The theme in the chat bridge's own words (`hostContextOf` there), which the page's helper applies.
export const themeMessage = (theme: PageTheme) =>
    ({ jsonrpc: `2.0`, method: PAGE_BRIDGE.hostContextChanged, params: { theme: theme.appearance, styles: { variables: { ...theme.variables } } } }) as const;
