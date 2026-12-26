declare module '@mixmark-io/domino/lib/HTMLParser.js' {
	export default class HTMLParser {
		constructor(address?: string, fragmentContext?: Element | null, options?: object);
		parse(html: string, end?: boolean): void;
		document(): Document;
	}
}
