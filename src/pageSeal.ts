// The seal and the theme an agent-written page wears, COPIED from `@intentic/sandbox-contract/text/pages` (1.453.0)
// under the same names, so a page written for the chat's frame and one written for this one style against the same
// variables. Copied rather than imported because the contract this bundle inlines is 1.281.0, which predates
// `text/pages`, and 1.453.0 no longer re-exports the schemas the rest of this extension parses the daemon's routes with
// (WorkspaceChildrenSchema, GitStatusSchema, AgentsListSchema): bumping would have moved publishing and the runs list
// onto a newer wire for the sake of a few constants. Only what this frame uses is here; the next contract bump should
// replace this file with the import.

// Everything a sealed page may load is already inside it: its own inline scripts and styles, and pictures and fonts
// carried in as data. Nothing reaches the network, another frame, or a form target (`sealedPagePolicy()` there, with no
// media addresses).
export const SEALED_PAGE_POLICY = [
    `default-src 'none'`,
    `script-src 'unsafe-inline' 'unsafe-eval'`,
    `style-src 'unsafe-inline'`,
    `img-src data: blob:`,
    `font-src data:`,
    `media-src data: blob:`,
    `connect-src data: blob:`,
    `frame-src 'none'`,
    `worker-src 'none'`,
    `object-src 'none'`,
    `form-action 'none'`,
    `base-uri 'none'`,
    `manifest-src 'none'`,
].join(`; `);

// The bridge methods this frame shares with the chat's (the MCP Apps extension's own JSON-RPC names): the theme the
// host posts, the height the page says it needs, and an address the page asks to open in a tab.
export const PAGE_BRIDGE = {
    sizeChanged: `ui/notifications/size-changed`,
    hostContextChanged: `ui/notifications/host-context-changed`,
    openLink: `ui/open-link`,
} as const;

export type PageAppearance = "dark" | "light";

// The variables a page styles against, resolved from the host's own look and followed as it changes.
export const PAGE_THEME_VARIABLES = [
    `--background`,
    `--foreground`,
    `--card`,
    `--card-foreground`,
    `--muted`,
    `--muted-foreground`,
    `--border`,
    `--input`,
    `--ring`,
    `--primary`,
    `--primary-foreground`,
    `--accent`,
    `--accent-foreground`,
    `--success`,
    `--warning`,
    `--danger`,
    `--info`,
    `--chart-1`,
    `--chart-2`,
    `--chart-3`,
    `--chart-4`,
    `--chart-5`,
    `--code-background`,
    `--radius`,
    `--font-sans`,
    `--font-mono`,
] as const;
export type PageThemeVariable = (typeof PAGE_THEME_VARIABLES)[number];

export interface PageTheme {
    readonly appearance: PageAppearance;
    readonly variables: Readonly<Record<PageThemeVariable, string>>;
}

const FONTS = {
    "--font-sans": `"Public Sans", ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`,
    "--font-mono": `"JetBrains Mono", ui-monospace, "SF Mono", "Cascadia Code", Menlo, Consolas, monospace`,
    "--radius": `8px`,
} as const;

// The two looks as fixed colours: what a role the host does not resolve falls back to.
export const PAGE_FALLBACK_THEMES: Readonly<Record<PageAppearance, PageTheme>> = {
    dark: {
        appearance: `dark`,
        variables: {
            "--background": `#14110e`,
            "--foreground": `#e9e1d3`,
            "--card": `#1d1915`,
            "--card-foreground": `#e9e1d3`,
            "--muted": `#2a241e`,
            "--muted-foreground": `#a59885`,
            "--border": `#2e2822`,
            "--input": `#3a332b`,
            "--ring": `#e2a65a`,
            "--primary": `#e2a65a`,
            "--primary-foreground": `#1a140e`,
            "--accent": `#e2a65a`,
            "--accent-foreground": `#1a140e`,
            "--success": `#4fbf7a`,
            "--warning": `#e3b341`,
            "--danger": `#ef7a62`,
            "--info": `#6aa8ef`,
            "--chart-1": `#e2a65a`,
            "--chart-2": `#5fb3a8`,
            "--chart-3": `#a98be6`,
            "--chart-4": `#ef7a8a`,
            "--chart-5": `#9cc75a`,
            "--code-background": `#1d1915`,
            ...FONTS,
        },
    },
    light: {
        appearance: `light`,
        variables: {
            "--background": `#f4efe7`,
            "--foreground": `#2b2119`,
            "--card": `#fdfaf5`,
            "--card-foreground": `#2b2119`,
            "--muted": `#ece5da`,
            "--muted-foreground": `#6b5c4d`,
            "--border": `#e2d9cc`,
            "--input": `#d6cbbb`,
            "--ring": `#a3591a`,
            "--primary": `#b8651d`,
            "--primary-foreground": `#ffffff`,
            "--accent": `#a3591a`,
            "--accent-foreground": `#ffffff`,
            "--success": `#1f7a43`,
            "--warning": `#8a5a00`,
            "--danger": `#b42f1e`,
            "--info": `#1f5fa8`,
            "--chart-1": `#b8651d`,
            "--chart-2": `#1f8a7e`,
            "--chart-3": `#6e4fc2`,
            "--chart-4": `#c2405a`,
            "--chart-5": `#5a8a1f`,
            "--code-background": `#f7f2ea`,
            ...FONTS,
        },
    },
};

// The base every page starts from: the theme's colours and fonts, no margin, no scrollbar (the frame fits the page), and
// a transparent canvas, so the page sits on the view's own background.
export const PAGE_BASE_CSS =
    `html{background:transparent;color:var(--foreground);font-family:var(--font-sans);` +
    `font-size:14px;line-height:1.5;-webkit-font-smoothing:antialiased;-webkit-text-size-adjust:100%;scrollbar-width:none;accent-color:var(--primary)}` +
    `html::-webkit-scrollbar{display:none}body{margin:0}code,kbd,pre,samp{font-family:var(--font-mono)}`;

// The theme as one `:root` rule; a value can hold nothing that ends the rule.
export const pageThemeCss = (theme: PageTheme): string =>
    `:root{color-scheme:${theme.appearance};${PAGE_THEME_VARIABLES.map((name) => `${name}:${theme.variables[name].replace(/[;{}<>]/g, ``)};`).join(``)}}${PAGE_BASE_CSS}`;

// A script that scrolls something into view, or focuses something, moves every scroller around it, and a sandboxed
// frame's edge does not stop it (Chromium 156 scrolled the chat around a page by 2000px). Run first inside the frame,
// this keeps both to the page unless the reader just pressed something in it. Verbatim from the contract.
export const CONTAINED_SCROLL = `(function(){if(window.parent===window)return;
var E=Element.prototype,into=E.scrollIntoView,needed=E.scrollIntoViewIfNeeded;
function pressed(){var a=navigator.userActivation;return !!(a&&a.isActive);}
function px(v){return parseFloat(v)||0;}
function shift(a,z,lo,hi,how){var inside=a>=lo&&z<=hi;if(how==="start")return a-lo;if(how==="end")return z-hi;if(how==="center"||(how==="if-needed"&&!inside))return (a+z-lo-hi)/2;if(inside||how==="if-needed"||(a<lo&&z>hi))return 0;var big=z-a>hi-lo;return a<lo?(big?z-hi:a-lo):(big?a-lo:z-hi);}
function contain(el,block,inline,behavior){var g=getComputedStyle(el),r=el.getBoundingClientRect(),top=r.top-px(g.scrollMarginTop),bottom=r.bottom+px(g.scrollMarginBottom),left=r.left-px(g.scrollMarginLeft),right=r.right+px(g.scrollMarginRight),dx=0,dy=0,root=document.scrollingElement||document.documentElement,fixed=g.position==="fixed",e=el;
function move(c,s,at,by){var y=shift(top-dy,bottom-dy,at.top+px(s.scrollPaddingTop),at.top+c.clientHeight-px(s.scrollPaddingBottom),block),x=shift(left-dx,right-dx,at.left+px(s.scrollPaddingLeft),at.left+c.clientWidth-px(s.scrollPaddingRight),inline),n=s.direction==="rtl"?c.clientWidth-c.scrollWidth:0;y=Math.max(-c.scrollTop,Math.min(c.scrollHeight-c.clientHeight-c.scrollTop,y));x=Math.max(n-c.scrollLeft,Math.min(n+c.scrollWidth-c.clientWidth-c.scrollLeft,x));if(x||y)by({left:x,top:y,behavior:behavior});dx+=x;dy+=y;}
while(!fixed){e=e.parentElement||(e.getRootNode&&e.getRootNode().host);if(!e||e===root||e===document.documentElement)break;var s=getComputedStyle(e),h=getComputedStyle(document.documentElement);if(!(e===document.body&&h.overflowX+h.overflowY==="visiblevisible")&&/auto|scroll|hidden/.test(s.overflowX+s.overflowY)){var b=e.getBoundingClientRect();move(e,s,{top:b.top+e.clientTop,left:b.left+e.clientLeft},e.scrollBy.bind(e));}fixed=s.position==="fixed";}
if(!fixed)move(root,getComputedStyle(root),{top:0,left:0},window.scrollBy.bind(window));}
E.scrollIntoView=function(v){if(pressed())return into.apply(this,arguments);var o=v!==null&&typeof v==="object"?v:{block:v===false?"end":"start"};contain(this,o.block||"start",o.inline||"nearest",o.behavior||"auto");};
if(needed)E.scrollIntoViewIfNeeded=function(c){if(pressed())return needed.apply(this,arguments);var how=c===false?"nearest":"if-needed";contain(this,how,how,"auto");};
function guard(P){var f=P&&P.focus;if(!f)return;P.focus=function(o){if(pressed())return f.apply(this,arguments);var p={},k;if(o&&typeof o==="object")for(k in o)p[k]=o[k];var wants=!p.preventScroll;p.preventScroll=true;f.call(this,p);var at=this.getRootNode&&this.getRootNode();if(wants&&at&&at.activeElement===this)contain(this,"if-needed","if-needed","auto");};}
guard(window.HTMLElement&&HTMLElement.prototype);guard(window.SVGElement&&SVGElement.prototype);})();`;

// Where in a document its head's contents begin: just inside `<head>`, else a head made for it. Only the opening of the
// document is scanned, and a comment or script holding something tag-shaped there is skipped over.
const HEAD_OPEN = /<head(?:\s[^>]*)?>/i;
const HTML_OPEN = /<html(?:\s[^>]*)?>/i;
const DOCTYPE = /^\s*<!doctype[^>]*>/i;

// Blanks comments and raw-text elements to the same length, so a tag written inside one is never taken for the real one.
const blanked = (html: string): string =>
    html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|textarea|title|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, (match) =>
        ` `.repeat(match.length),
    );

// `inner` placed first inside the document's head, making the head (and the html) where the page wrote none.
export const intoHead = (html: string, inner: string): string => {
    const scan = blanked(html);
    const head = HEAD_OPEN.exec(scan);
    if (head !== null) {
        const at = head.index + head[0].length;
        return html.slice(0, at) + inner + html.slice(at);
    }
    const root = HTML_OPEN.exec(scan);
    if (root !== null) {
        const at = root.index + root[0].length;
        return `${html.slice(0, at)}<head>${inner}</head>${html.slice(at)}`;
    }
    const doctype = DOCTYPE.exec(html);
    if (doctype !== null) {
        const at = doctype[0].length;
        return `${html.slice(0, at)}<head>${inner}</head>${html.slice(at)}`;
    }
    return `<!doctype html><head>${inner}</head>${html}`;
};
