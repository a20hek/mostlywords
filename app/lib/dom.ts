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

type ListedNode = Node & {
	_childNodes: Node[] | null;
	_firstChild: Node | null;
	_nextSibling: Node;
	_data: string;
	_remove(): void;
};

function collectText(node: ListedNode, into: string[]): void {
	for (let kid = firstChild(node); kid; kid = nextSibling(kid)) {
		if (kid.nodeType === 3) into.push(kid._data);
		else collectText(kid, into);
	}
}

function firstChild(node: ListedNode): ListedNode | null {
	return (node._childNodes ? (node._childNodes[0] ?? null) : node._firstChild) as ListedNode | null;
}

function nextSibling(node: ListedNode): ListedNode | null {
	const next = node._nextSibling as ListedNode;
	return next === firstChild(node.parentNode as unknown as ListedNode) ? null : next;
}

/** Same walk as domino's own, minus the getters that take up a third of a huge page's time. */
function nextElement(from: ListedNode, root?: ListedNode): ListedNode | null {
	const top = root ?? (from.ownerDocument!.documentElement as unknown as ListedNode);
	let kid = firstChild(from);
	for (let node = from; ; node = node.parentNode as unknown as ListedNode) {
		for (; kid; kid = nextSibling(kid)) if (kid.nodeType === 1) return kid;
		if (node === top || !node.parentNode) return null;
		kid = nextSibling(node);
	}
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
//
// Domino also keeps children in a linked list until something reads
// `childNodes`, then switches to an array where each removal scans every
// sibling. Reading text must not cause that switch, and a removal undoes it;
// otherwise a page with tens of thousands of siblings takes minutes.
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

	replaceMethod(elementProto, 'nextElement', function (this: ListedNode, root?: ListedNode) {
		return nextElement(this, root);
	});

	const queryAll = doc.body.querySelectorAll;
	replaceMethod(elementProto, 'querySelectorAll', function (this: Element, selector: string) {
		return Array.from(queryAll.call(this, selector));
	});

	Object.defineProperty(elementProto, 'textContent', {
		configurable: true,
		set: Object.getOwnPropertyDescriptor(locked, 'textContent')!.set,
		get() {
			const parts: string[] = [];
			collectText(this, parts);
			return parts.join('');
		},
	});

	for (const node of [doc.body, doc.createTextNode(''), doc.createComment('')]) {
		const remove = (node as unknown as ListedNode)._remove;
		replaceMethod(prototypeBelow(node, '_remove'), '_remove', function (this: ListedNode) {
			const parent = this.parentNode as ListedNode | null;
			if (parent?._childNodes) {
				parent._firstChild = parent._childNodes[0];
				parent._childNodes = null;
			}
			remove.call(this);
		});
	}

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
