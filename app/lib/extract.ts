import { ExtractError, type Article } from './article';
import type { SubstackPost } from './parse';
import { startWorker, typeset } from './typeset';
import type { XPost } from './x-article';

export { ExtractError };

const FETCH_TIMEOUT_MS = 25_000;
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const USER_AGENT =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36 mostlywords/0.1';

/**
 * SSRF guard: refuse URLs that target loopback, private, link-local, or
 * otherwise non-public hosts. Checked on the requested URL and on every
 * redirect hop before it is followed. (Hostname-level only — no DNS
 * resolution — which is proportionate for a locally run tool fetching
 * user-pasted links.)
 */
function assertPublicHost(url: URL): void {
	// Strip any trailing dot (FQDN form): "localhost." resolves like
	// "localhost" but would otherwise slip past the suffix checks below.
	const host = url.hostname.toLowerCase().replace(/\.$/, '');

	const v4Literal = /^\d{1,3}(\.\d{1,3}){3}$/.test(host);
	if (!v4Literal && /^([^.]+|.+\.(local|localhost|internal|home\.arpa))$/i.test(host)) {
		throw new ExtractError('Refusing to fetch a local or internal address.');
	}

	// Bracketed IPv6 literals: never needed for public articles; too many ways
	// to encode loopback/private ranges, so reject them wholesale.
	if (host.includes(':')) {
		throw new ExtractError('Refusing to fetch a raw IPv6 address.');
	}

	const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (v4) {
		const [a, b] = [Number(v4[1]), Number(v4[2])];
		const nonPublic =
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) ||
			(a === 169 && b === 254) ||
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			(a === 198 && (b === 18 || b === 19)) ||
			a >= 224;
		if (nonPublic) {
			throw new ExtractError('Refusing to fetch a private or reserved address.');
		}
	}
}

// Not AbortSignal.any() with AbortSignal.timeout(): on older Node 22 the pair
// can be garbage collected mid-fetch, and then the timeout never fires.
function withTimeout(abort: AbortSignal): AbortSignal {
	const controller = new AbortController();
	const stop = () => controller.abort();
	abort.addEventListener('abort', stop, { once: true });
	setTimeout(stop, FETCH_TIMEOUT_MS).unref();
	return controller.signal;
}

const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Fetch with redirects followed manually so assertPublicHost runs on every
 * hop *before* it is requested — automatic following would let a public URL
 * redirect us into a private address.
 */
async function fetchRaw(
	url: URL,
	abort: AbortSignal
): Promise<{ response: Response; finalUrl: URL }> {
	let current = url;

	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		let response: Response;
		try {
			response = await fetch(current, {
				headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
				signal: withTimeout(abort),
				cache: 'no-store',
				redirect: 'manual',
			});
		} catch {
			throw new ExtractError('Could not reach that URL. Check the address and try again.');
		}

		const location = response.headers.get('location');
		if (REDIRECT_STATUSES.has(response.status) && location) {
			void response.body?.cancel();
			let next: URL;
			try {
				next = new URL(location, current);
			} catch {
				throw new ExtractError('The site sent an invalid redirect for that URL.');
			}
			assertPublicHost(next);
			current = next;
			continue;
		}

		if (!response.ok) {
			throw new ExtractError(`The site responded with ${response.status} for that URL.`);
		}

		return { response, finalUrl: current };
	}

	throw new ExtractError('Too many redirects for that URL.');
}

async function readBody(response: Response): Promise<Buffer> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	const reader = response.body?.getReader();
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		size += value.byteLength;
		if (size > MAX_BODY_BYTES) {
			void reader.cancel();
			throw new ExtractError('That page is too large.');
		}
		chunks.push(value);
	}
	return Buffer.concat(chunks);
}

/** Decode a response body honoring its declared charset (old sites are often windows-1252). */
async function decodeHtml(response: Response): Promise<string> {
	const buffer = await readBody(response);
	const headerCharset = response.headers.get('content-type')?.match(/charset=([\w-]+)/i)?.[1];
	const sniffed = new TextDecoder('latin1')
		.decode(buffer.slice(0, 2048))
		.match(/<meta[^>]+charset=["']?([\w-]+)/i)?.[1];

	const declared = headerCharset ?? sniffed;
	if (declared) {
		try {
			return new TextDecoder(declared).decode(buffer);
		} catch {}
	}

	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
	} catch {
		return new TextDecoder('windows-1252').decode(buffer);
	}
}

async function trySubstack(url: URL, abort: AbortSignal): Promise<Article | null> {
	const slug = url.pathname.match(/^\/p\/([^/]+)\/?$/)?.[1];
	if (!slug) return null;

	let post: SubstackPost;
	try {
		// redirect: "error" — the Substack API answers directly; a redirecting
		// response is not it, and following one blindly would skip the SSRF guard.
		const response = await fetch(`${url.origin}/api/v1/posts/${slug}`, {
			headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
			signal: withTimeout(abort),
			cache: 'no-store',
			redirect: 'error',
		});
		if (!response.ok) return null;
		// SAFETY: every field of SubstackPost is optional, so any JSON object
		// satisfies the shape; the two load-bearing fields (title, body_html)
		// are checked below before use.
		post = JSON.parse(new TextDecoder().decode(await readBody(response))) as SubstackPost;
	} catch {
		return null;
	}

	const { title, body_html } = post;
	if (!title || !body_html) return null;

	return typeset({ post: { ...post, title, body_html }, url: url.toString() });
}

function findXPostId(url: URL): string | undefined {
	if (!/^((www|mobile)\.)?(x|twitter)\.com$/i.test(url.hostname)) return undefined;
	if (/^\/i\/article\//.test(url.pathname)) {
		throw new ExtractError('Paste the link to the post that shares this article instead.');
	}
	return url.pathname.match(/^\/(?:i\/web|[^/]+)\/(?:status|article)\/(\d+)/)?.[1];
}

// X shows articles only to logged-in readers, and its own pages arrive empty.
// FxTwitter is a public service that returns the same post as JSON.
async function extractXPost(id: string, url: URL): Promise<Article> {
	let xPost: XPost | undefined;
	try {
		const response = await fetch(`https://api.fxtwitter.com/status/${id}`, {
			headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
			signal: withTimeout(new AbortController().signal),
			cache: 'no-store',
			redirect: 'error',
		});
		const body = JSON.parse(new TextDecoder().decode(await readBody(response)));
		if (response.status !== 404 && !body.tweet) throw new Error(`FxTwitter: ${response.status}`);
		xPost = body.tweet ?? undefined;
	} catch {
		throw new ExtractError("Couldn't load that post from X. Try again in a moment.");
	}

	if (!xPost) throw new ExtractError("That post doesn't exist or isn't public.");
	return typeset({ xPost, url: url.toString() });
}

// A wrong "yes" silently costs the cleaner API copy, so any mention of Substack
// (its pages always load assets from substackcdn.com) or a cut-short page is a "no".
function isClearlyNotSubstack(html: string): boolean {
	return html.includes('</html>') && !html.includes('substack');
}

function normalizeUrl(rawUrl: string): URL {
	const trimmed = rawUrl.trim();
	let url: URL;
	try {
		url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
	} catch {
		throw new ExtractError("That doesn't look like a valid URL.");
	}

	if (url.protocol !== 'http:' && url.protocol !== 'https:') {
		throw new ExtractError('Only http(s) URLs are supported.');
	}

	const openMatch = url.href.match(/^https:\/\/open\.substack\.com\/pub\/([^/]+)(\/p\/[^/?#]+)/i);
	if (openMatch) {
		url = new URL(`https://${openMatch[1]}.substack.com${openMatch[2]}`);
	}

	assertPublicHost(url);
	return url;
}

async function extractFrom(url: URL): Promise<Article> {
	startWorker();

	const xPostId = findXPostId(url);
	if (xPostId) return extractXPost(xPostId, url);

	// Substack posts (any custom domain) expose a clean JSON API at /api/v1/posts/<slug>.
	// Probe it in parallel with the page fetch so a miss costs no extra round
	// trip; the page fetch's outcome only matters when the probe misses, so its
	// rejection is deferred (and swallowed on a hit) rather than surfaced here.
	const substackAbort = new AbortController();
	const pageAbort = new AbortController();
	const substackPromise = trySubstack(url, substackAbort.signal);
	const pagePromise = fetchRaw(url, pageAbort.signal).then(async ({ response, finalUrl }) => ({
		html: await decodeHtml(response),
		finalUrl,
	}));

	const substack = await Promise.race([
		substackPromise,
		pagePromise.then(
			({ html }) => (isClearlyNotSubstack(html) ? null : substackPromise),
			() => substackPromise
		),
	]);
	if (substack) {
		pageAbort.abort();
		return substack;
	}
	substackAbort.abort();

	const { html, finalUrl } = await pagePromise;

	return typeset({ html, url: finalUrl.toString() });
}

const REUSE_MS = 5 * 60_000;
const MAX_KEPT = 200;
const MAX_KEPT_BYTES = 32 * 1024 * 1024;

const inFlight = new Map<string, Promise<Article>>();
const kept = new Map<string, { article: Article; bytes: number; expires: number }>();
let keptBytes = 0;

function forget(key: string): void {
	keptBytes -= kept.get(key)?.bytes ?? 0;
	kept.delete(key);
}

function keep(key: string, article: Article, expires: number): void {
	forget(key);
	const bytes = 2 * JSON.stringify(article).length;
	if (bytes > MAX_KEPT_BYTES) return;

	kept.set(key, { article, bytes, expires });
	keptBytes += bytes;
	for (const oldest of kept.keys()) {
		if (kept.size <= MAX_KEPT && keptBytes <= MAX_KEPT_BYTES) break;
		forget(oldest);
	}
}

export async function extractArticle(rawUrl: string): Promise<Article> {
	const url = normalizeUrl(rawUrl);
	const key = url.href;

	const hit = kept.get(key);
	if (hit && hit.expires > Date.now()) return hit.article;

	let extraction = inFlight.get(key);
	if (!extraction) {
		const expires = Date.now() + REUSE_MS;
		extraction = extractFrom(url)
			.then((article) => {
				keep(key, article, expires);
				return article;
			})
			.finally(() => inFlight.delete(key));
		inFlight.set(key, extraction);
	}
	return extraction;
}
