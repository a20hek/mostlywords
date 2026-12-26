type Range = { offset: number; length: number };

type Block = {
	type: string;
	text: string;
	entityRanges: (Range & { key: number })[];
	inlineStyleRanges: (Range & { style: string })[];
};

type Entity = {
	type: string;
	data: {
		url?: string;
		caption?: string;
		markdown?: string;
		tweetId?: string;
		mediaItems?: { mediaId: string }[];
	};
};

type XImage = {
	original_img_url: string;
	original_img_width: number;
	original_img_height: number;
};

type XMedia = {
	media_id: string;
	media_info?: Partial<XImage> & {
		preview_image?: XImage;
		variants?: { url: string; bit_rate?: number; content_type?: string }[];
	};
};

export type XPost = {
	url: string;
	author: { name: string; avatar_url?: string };
	article?: {
		title: string;
		created_at: string;
		cover_media?: XMedia;
		media_entities: XMedia[];
		content: { blocks: Block[]; entityMap: { key: string; value: Entity }[] };
	};
};

export type XArticle = NonNullable<XPost['article']>;

const BLOCK_TAGS: Record<string, string> = {
	'header-one': 'h1',
	'header-two': 'h2',
	'header-three': 'h3',
	'header-four': 'h4',
	'header-five': 'h5',
	'header-six': 'h6',
	blockquote: 'blockquote',
	'code-block': 'pre',
};

const LIST_TAGS: Record<string, string> = {
	'ordered-list-item': 'ol',
	'unordered-list-item': 'ul',
};

const STYLE_TAGS: Record<string, string> = {
	bold: 'strong',
	italic: 'em',
	strikethrough: 's',
	underline: 'u',
	code: 'code',
};

function escapeHtml(text: string): string {
	return text
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;');
}

/** Without a size, X's image server shrinks pictures to 1200px. */
export function largeImage(url: string | undefined): string | undefined {
	return url && `${url}?name=large`;
}

function renderInline(block: Block, entities: Map<string, Entity>): string {
	// X counts offsets in code points, so an emoji is one character here, not two.
	const chars = [...block.text];

	const styled = (from: number, to: number): string => {
		const cuts = new Set([from, to]);
		for (const { offset, length } of block.inlineStyleRanges) {
			for (const cut of [offset, offset + length]) if (cut > from && cut < to) cuts.add(cut);
		}
		const edges = [...cuts].sort((a, b) => a - b);

		return edges
			.slice(0, -1)
			.map((start, index) => {
				const tags = block.inlineStyleRanges
					.filter(({ offset, length }) => offset <= start && start < offset + length)
					.map(({ style }) => STYLE_TAGS[style.toLowerCase()])
					.filter(Boolean);
				const text = escapeHtml(chars.slice(start, edges[index + 1]).join(''));
				return tags.reduce((html, tag) => `<${tag}>${html}</${tag}>`, text);
			})
			.join('');
	};

	let html = '';
	let at = 0;
	for (const { key, offset, length } of block.entityRanges.toSorted((a, b) => a.offset - b.offset)) {
		const entity = entities.get(String(key));
		if (entity?.type !== 'LINK' || !entity.data.url || offset < at) continue;
		const end = offset + length;
		html += `${styled(at, offset)}<a href="${escapeHtml(entity.data.url)}">${styled(offset, end)}</a>`;
		at = end;
	}
	html += styled(at, chars.length);
	return block.type === 'code-block' ? html : html.replaceAll('\n', '<br>');
}

function renderMedia(media: XMedia | undefined): string {
	const info = media?.media_info;
	if (!info) return '';

	const video = info.variants
		?.filter(({ content_type }) => content_type === 'video/mp4')
		.toSorted((a, b) => (b.bit_rate ?? 0) - (a.bit_rate ?? 0))[0];
	if (video) {
		const poster = info.preview_image?.original_img_url ?? '';
		return `<video src="${escapeHtml(video.url)}" poster="${escapeHtml(poster)}" controls></video>`;
	}

	const image = info.original_img_url ? info : info.preview_image;
	const src = largeImage(image?.original_img_url);
	if (!image || !src) return '';
	return `<img src="${escapeHtml(src)}" width="${image.original_img_width}" height="${image.original_img_height}" alt="">`;
}

function renderMarkdown(markdown: string): string {
	const fenced = markdown.trim().match(/^(`{3,})[^\n]*\n([\s\S]*?)\s*\1$/);
	if (fenced) return `<pre><code>${escapeHtml(fenced[2])}</code></pre>`;

	const lines = markdown.trim().split('\n');
	if (lines.length < 2 || !/^[\s|:-]*-[\s|:-]*$/.test(lines[1])) {
		return `<pre>${escapeHtml(markdown)}</pre>`;
	}

	const row = (line: string, tag: string) => {
		const cells = line
			.trim()
			.replace(/^\||(?<!\\)\|$/g, '')
			.split(/(?<!\\)\|/)
			.map((cell) => `<${tag}>${escapeHtml(cell.trim().replaceAll('\\|', '|'))}</${tag}>`);
		return `<tr>${cells.join('')}</tr>`;
	};
	const rows = lines.slice(2).map((line) => row(line, 'td'));
	return `<table><thead>${row(lines[0], 'th')}</thead><tbody>${rows.join('')}</tbody></table>`;
}

function renderEmbed(entity: Entity | undefined, media: Map<string, XMedia>): string {
	if (!entity) return '';
	const { caption, markdown, mediaItems, tweetId } = entity.data;

	if (entity.type === 'DIVIDER') return '<hr>';
	if (markdown) return renderMarkdown(markdown);
	if (tweetId) {
		const href = escapeHtml(`https://x.com/i/status/${tweetId}`);
		return `<p><a href="${href}">${href}</a></p>`;
	}

	const pictures = mediaItems?.map(({ mediaId }) => renderMedia(media.get(mediaId))).join('');
	if (!pictures) return '';
	const figcaption = caption ? `<figcaption>${escapeHtml(caption)}</figcaption>` : '';
	return `<figure>${pictures}${figcaption}</figure>`;
}

export function renderXArticle({ content, media_entities }: XArticle): string {
	const entities = new Map(content.entityMap.map(({ key, value }) => [String(key), value]));
	const media = new Map(media_entities.map((item) => [item.media_id, item]));

	let html = '';
	let openList: string | undefined;
	for (const block of content.blocks) {
		const list = LIST_TAGS[block.type];
		if (list !== openList) {
			if (openList) html += `</${openList}>`;
			if (list) html += `<${list}>`;
			openList = list;
		}

		if (block.type === 'atomic') {
			for (const { key } of block.entityRanges) html += renderEmbed(entities.get(String(key)), media);
		} else if (block.text.trim()) {
			const tag = list ? 'li' : (BLOCK_TAGS[block.type] ?? 'p');
			html += `<${tag}>${renderInline(block, entities)}</${tag}>`;
		}
	}
	return openList ? `${html}</${openList}>` : html;
}
