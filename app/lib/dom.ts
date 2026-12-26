import HTMLParser from '@mixmark-io/domino/lib/HTMLParser.js';

export function parseHtml(html: string, url?: string): Document {
	const parser = new HTMLParser(url, null, { scripting_enabled: false });
	parser.parse(html, true);
	const doc = parser.document();
	if (url) {
		let base = url;
		try {
			base = new URL(doc.querySelector('base[href]')?.getAttribute('href') ?? '', url).toString();
		} catch {}
		Object.defineProperty(doc, 'documentURI', { value: url });
		Object.defineProperty(doc, 'baseURI', { value: base });
	}
	return doc;
}

// Domino's own properties are locked, so overrides go one prototype below them.
function prototypeBelow(node: object, name: string): object {
	let proto = Object.getPrototypeOf(node);
	while (!Object.hasOwn(Object.getPrototypeOf(proto), name)) proto = Object.getPrototypeOf(proto);
	return proto;
}

function replaceMethod(proto: object, name: string, value: unknown): void {
	Object.defineProperty(proto, name, { value, configurable: true, writable: true });
}

// Readability relies on browser behaviour domino lacks: a live `children`, a
// static `querySelectorAll`, and iterable node lists.
{
	const doc = parseHtml('<p>a<b></b></p>');
	const elementProto = prototypeBelow(doc.body, 'children');
	const locked = Object.getPrototypeOf(elementProto);

	const children = Object.getOwnPropertyDescriptor(locked, 'children')!.get!;
	Object.defineProperty(elementProto, 'children', {
		configurable: true,
		get() {
			const live = children.call(this);
			live.updateCache();
			return live;
		},
	});

	const queryAll = doc.body.querySelectorAll;
	replaceMethod(elementProto, 'querySelectorAll', function (this: Element, selector: string) {
		return Array.from(queryAll.call(this, selector));
	});

	for (const list of [
		doc.body.childNodes,
		doc.getElementsByTagName('p'),
		doc.body.children,
		doc.body.attributes,
	]) {
		const proto = Object.getPrototypeOf(list);
		if (!proto[Symbol.iterator]) {
			Object.defineProperty(proto, Symbol.iterator, { value: Array.prototype[Symbol.iterator] });
		}
	}
}
