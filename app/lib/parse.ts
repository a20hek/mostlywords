import { Readability } from '@mozilla/readability';
import sanitizeHtml from 'sanitize-html';
import { ExtractError, type Article } from './article';
import { parseHtml } from './dom';
import { largeImage, renderXArticle, type XPost } from './x-article';

/**
 * Resolve an untrusted URL (remote JSON, meta tags, link elements) against a
 * base and allow only http(s) — anything else (javascript:, data:, …) becomes
 * undefined. Every URL that ends up in an href/src must pass through here.
 */
function safeUrl(value: string | null | undefined, base: string): string | undefined {
	if (!value) return undefined;
	try {
		const resolved = new URL(value, base);
		return resolved.protocol === 'http:' || resolved.protocol === 'https:'
			? resolved.toString()
			: undefined;
	} catch {
		return undefined;
	}
}

const JUNK_CLASS_PATTERN =
	/subscription-widget|button-wrapper|captioned-button|subscribe-widget|install-substack-app|digest-post-embed|poll-embed|community-chat|embedded-post-wrap|image-link-expand|paywall/;

function cleanBodyHtml(html: string, baseUrl: string): string {
	return sanitizeHtml(html, {
		allowedTags: [
			'p',
			'br',
			'hr',
			'h1',
			'h2',
			'h3',
			'h4',
			'h5',
			'h6',
			'blockquote',
			'pre',
			'code',
			'em',
			'i',
			'strong',
			'b',
			'u',
			's',
			'a',
			'img',
			'figure',
			'figcaption',
			'picture',
			'source',
			'ul',
			'ol',
			'li',
			'table',
			'thead',
			'tbody',
			'tr',
			'th',
			'td',
			'span',
			'div',
			'sup',
			'sub',
			'iframe',
			'video',
			'audio',
		],
		allowedAttributes: {
			a: ['href', 'id', 'class'],
			img: ['src', 'srcset', 'sizes', 'alt', 'width', 'height', 'loading'],
			source: ['src', 'srcset', 'sizes', 'type', 'media'],
			iframe: ['src', 'width', 'height', 'allowfullscreen'],
			video: ['src', 'poster', 'controls'],
			audio: ['src', 'controls'],
			td: ['colspan', 'rowspan'],
			th: ['colspan', 'rowspan'],
			ol: ['start'],
			'*': ['id'],
			span: ['class'],
			div: ['class'],
			p: ['class'],
		},
		allowedIframeHostnames: ['www.youtube.com', 'www.youtube-nocookie.com', 'player.vimeo.com'],
		exclusiveFilter: (frame) => JUNK_CLASS_PATTERN.test(frame.attribs.class ?? ''),
		transformTags: {
			a: (tagName, attribs) => ({
				tagName,
				// Keep in-page fragment links (footnotes) working inside our page.
				attribs: {
					...attribs,
					href: attribs.href?.startsWith('#')
						? attribs.href
						: (safeUrl(attribs.href, baseUrl) ?? ''),
				},
			}),
			img: (tagName, attribs) => {
				const src = safeUrl(attribs.src, baseUrl);
				return src
					? { tagName, attribs: { ...attribs, src, loading: 'lazy' } }
					: { tagName: 'span', attribs: {} };
			},
		},
	});
}

/**
 * True when the first meaningful content in the body (in document order,
 * before any text) is an image. Authors often upload the same artwork twice —
 * inline at the top and again as the post cover — under different asset URLs,
 * so URL comparison can't catch the duplicate; position is the only signal.
 */
function bodyLeadsWithImage(document: Document): boolean {
	const SHOW_ELEMENT = 1;
	const SHOW_TEXT = 4;
	const walker = document.createTreeWalker(document.body, SHOW_ELEMENT | SHOW_TEXT);
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		if (node.nodeName === 'IMG') return true;
		if (node.nodeType === node.TEXT_NODE && node.textContent?.trim()) return false;
	}
	return false;
}

function formatDisplayDate(value: string | undefined): string | undefined {
	if (!value) return undefined;
	const parsed = new Date(value);
	if (Number.isNaN(parsed.getTime())) return undefined;
	return new Intl.DateTimeFormat('en-US', { dateStyle: 'long' }).format(parsed);
}

/** CDN-wrapped image URLs (substackcdn) embed the original URL as the last path segment. */
function imageKey(url: string): string {
	const segment = url.split('/').pop() ?? url;
	try {
		return decodeURIComponent(segment);
	} catch {
		return segment;
	}
}

function faviconFor(origin: string): string {
	return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(origin)}&sz=64`;
}

/** One parse serves all the finishing passes: peeling single-div wrappers
 * (Readability nests them) so house paragraph styles apply, wrapping tables
 * so they can scroll sideways, hero-image dedup, and word counting. */
function finishArticle(
	partial: Omit<Article, 'wordCount' | 'heroImage'> & { heroImage?: string }
): Article {
	const document = parseHtml(`<body>${partial.bodyHtml}</body>`);
	const body = document.body;

	let root: Element = body;
	while (root.children.length === 1 && root.children[0].tagName === 'DIV') {
		const inner = root.children[0];
		const start = inner.firstChild;
		while (root.firstChild !== inner) inner.insertBefore(root.firstChild!, start);
		while (inner.nextSibling) inner.appendChild(inner.nextSibling);
		root = inner;
	}

	for (const table of body.querySelectorAll('table')) {
		if (table.parentElement?.closest('table')) continue;
		const wrapper = document.createElement('div');
		wrapper.className = 'table-scroll';
		const rows = [...table.querySelectorAll('tr')].filter(
			(row) => row.closest('table') === table
		);
		wrapper.style.setProperty('--rows', String(rows.length));
		table.replaceWith(wrapper);
		wrapper.appendChild(table);
	}

	const imageKeys = new Set<string>();
	for (const img of body.querySelectorAll('img')) {
		const src = img.getAttribute('src');
		if (src) imageKeys.add(imageKey(src));
	}

	const hero =
		partial.heroImage &&
		!imageKeys.has(imageKey(partial.heroImage)) &&
		!bodyLeadsWithImage(document)
			? partial.heroImage
			: undefined;

	const wordCount = (body.textContent ?? '').split(/\s+/).filter(Boolean).length;

	return { ...partial, bodyHtml: root.innerHTML, heroImage: hero, wordCount };
}

type SubstackPublication = {
	name?: string;
	logo_url?: string;
};

type SubstackByline = {
	name?: string;
	photo_url?: string;
	publicationUsers?: { publication?: SubstackPublication & { id?: number } }[];
};

export type SubstackPost = {
	title?: string;
	subtitle?: string;
	post_date?: string;
	canonical_url?: string;
	cover_image?: string;
	body_html?: string | null;
	publication_id?: number;
	publishedBylines?: SubstackByline[];
};

export type ReadablePost = SubstackPost & { title: string; body_html: string };

export function parseSubstack(post: ReadablePost, url: URL): Article {
	const byline = post.publishedBylines?.[0];
	const publication =
		byline?.publicationUsers
			?.map((pu) => pu.publication)
			.find((pub) => pub && (pub.id === post.publication_id || !post.publication_id)) ??
		byline?.publicationUsers?.[0]?.publication;

	return finishArticle({
		canonicalUrl: safeUrl(post.canonical_url, url.origin) ?? url.toString(),
		source: 'substack',
		publication: publication?.name ?? url.hostname,
		publicationLogo: safeUrl(publication?.logo_url, url.origin) ?? faviconFor(url.origin),
		author: byline?.name,
		authorImage: safeUrl(byline?.photo_url, url.origin),
		title: post.title,
		subtitle: post.subtitle || undefined,
		published: formatDisplayDate(post.post_date),
		heroImage: safeUrl(post.cover_image, url.origin),
		bodyHtml: cleanBodyHtml(post.body_html, url.origin),
	});
}

export function parseXPost({ url: postUrl, author, article }: XPost, url: URL): Article {
	if (!article) throw new ExtractError("That post isn't an article.");

	return finishArticle({
		canonicalUrl: safeUrl(postUrl, url.origin) ?? url.toString(),
		source: 'x',
		publication: 'X',
		publicationLogo: faviconFor('https://x.com'),
		author: author.name,
		authorImage: safeUrl(author.avatar_url, url.origin),
		title: article.title.trim() || 'Untitled',
		published: formatDisplayDate(article.created_at),
		heroImage: safeUrl(largeImage(article.cover_media?.media_info?.original_img_url), url.origin),
		bodyHtml: cleanBodyHtml(renderXArticle(article), url.origin),
	});
}

const MONTH_YEAR =
	/^(January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{4}$/;

function parsePaulGraham(html: string, url: URL): Article {
	const doc = parseHtml(html);

	// Essay text lives in the largest <font> block, paragraphs split by <br><br>.
	let essay: HTMLElement | null = null;
	for (const font of doc.querySelectorAll('font')) {
		if (!essay || (font.textContent?.length ?? 0) > (essay.textContent?.length ?? 0)) {
			essay = font;
		}
	}
	if (!essay || (essay.textContent?.trim().length ?? 0) < 200) {
		throw new ExtractError("Couldn't find the essay text on that page.");
	}

	const paragraphs = essay.innerHTML
		.split(/<br\s*\/?>\s*<br\s*\/?>/i)
		.map((chunk) => chunk.trim())
		.filter(Boolean);

	let published: string | undefined;
	const first = paragraphs[0]?.replace(/<[^>]+>/g, '').trim();
	if (first && MONTH_YEAR.test(first)) {
		published = first;
		paragraphs.shift();
	}

	return finishArticle({
		canonicalUrl: url.toString(),
		source: 'paulgraham',
		publication: 'Paul Graham',
		publicationLogo: faviconFor('https://ycombinator.com'),
		author: 'Paul Graham',
		title: doc.title.trim() || 'Untitled',
		published,
		bodyHtml: cleanBodyHtml(paragraphs.map((p) => `<p>${p}</p>`).join('\n'), url.toString()),
	});
}

function metaContent(doc: Document, ...selectors: string[]): string | undefined {
	for (const selector of selectors) {
		const content = doc.querySelector(selector)?.getAttribute('content')?.trim();
		if (content) return content;
	}
	return undefined;
}

function findIcon(doc: Document, base: URL): string {
	const link =
		doc.querySelector('link[rel="apple-touch-icon"]') ??
		doc.querySelector('link[rel="icon"]') ??
		doc.querySelector('link[rel="shortcut icon"]');
	return safeUrl(link?.getAttribute('href'), base.toString()) ?? faviconFor(base.origin);
}

function parseGeneric(html: string, url: URL): Article {
	const doc = parseHtml(html, url.toString());

	const canonical =
		safeUrl(doc.querySelector('link[rel="canonical"]')?.getAttribute('href'), url.toString()) ??
		url.toString();
	const publication =
		metaContent(doc, 'meta[property="og:site_name"]') ?? url.hostname.replace(/^www\./, '');
	const author = metaContent(
		doc,
		'meta[name="author"]',
		'meta[property="article:author"]',
		'meta[name="twitter:creator"]'
	)?.replace(/^@/, '');
	const published = formatDisplayDate(
		metaContent(doc, 'meta[property="article:published_time"]', 'meta[name="date"]')
	);
	const heroImage = safeUrl(
		metaContent(doc, 'meta[property="og:image"]', 'meta[name="twitter:image"]'),
		url.toString()
	);
	const publicationLogo = findIcon(doc, url);

	const parsed = new Readability(doc).parse();
	if (!parsed?.content) {
		throw new ExtractError("Couldn't extract a readable article from that page.");
	}

	return finishArticle({
		canonicalUrl: canonical,
		source: 'web',
		publication,
		publicationLogo,
		author: author ?? parsed.byline?.trim() ?? undefined,
		title: parsed.title?.trim() || doc.title.trim() || 'Untitled',
		published: published ?? formatDisplayDate(parsed.publishedTime ?? undefined),
		heroImage,
		bodyHtml: cleanBodyHtml(parsed.content, url.toString()),
	});
}

export function parsePage(html: string, url: URL): Article {
	return /(^|\.)paulgraham\.com$/i.test(url.hostname)
		? parsePaulGraham(html, url)
		: parseGeneric(html, url);
}
