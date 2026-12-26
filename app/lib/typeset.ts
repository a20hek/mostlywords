import { totalmem } from 'node:os';
import { Worker } from 'node:worker_threads';
import { ExtractError, type Article } from './article';
import type { ReadablePost } from './parse';
import type { XPost } from './x-article';

export type Job = { url: string } & ({ html: string } | { post: ReadablePost } | { xPost: XPost });
export type Reply = { article: Article } | { message?: string };

const JOB_TIMEOUT_MS = 45_000;
// A 16 MB page needs about 1 GB. On smaller servers the worker gets half the
// memory, so a page that doesn't fit fails alone instead of taking them down.
const SERVER_MB = Math.min(totalmem(), process.constrainedMemory() || Infinity) / 1024 ** 2;
const WORKER_HEAP_MB = Math.round(Math.min(1536, Math.max(512, SERVER_MB / 2)));
const HUGE_PAGE_LENGTH = 1024 * 1024;

let worker: Worker | undefined;
let queue: Promise<void> = Promise.resolve();

export function startWorker(): Worker {
	if (worker) return worker;
	const started = new Worker(new URL('./typeset-worker.ts', import.meta.url), {
		resourceLimits: { maxOldGenerationSizeMb: WORKER_HEAP_MB },
	});
	started.unref();
	// Without an error listener, a worker running out of memory takes the server down with it.
	started.on('error', console.error);
	started.on('exit', () => {
		if (worker === started) worker = undefined;
	});
	worker = started;
	return started;
}

function run(job: Job): Promise<Article> {
	return new Promise((resolve, reject) => {
		const current = startWorker();
		const stop = () => {
			if (worker === current) worker = undefined;
			void current.terminate();
		};
		const timer = setTimeout(stop, JOB_TIMEOUT_MS);
		const onMessage = (reply: Reply) => {
			clearTimeout(timer);
			current.off('exit', onExit);
			// V8 holds on to the heap a huge page needed; only ending the thread gives it back.
			if ('html' in job && job.html.length > HUGE_PAGE_LENGTH) stop();
			if ('article' in reply) resolve(reply.article);
			else reject(reply.message ? new ExtractError(reply.message) : new Error('Parsing failed.'));
		};
		const onExit = () => {
			clearTimeout(timer);
			reject(new Error('The parsing worker stopped.'));
		};
		current.once('message', onMessage);
		current.once('exit', onExit);
		current.postMessage(job);
	});
}

export function typeset(job: Job): Promise<Article> {
	const result = queue.then(() => run(job));
	queue = result.then(
		() => {},
		() => {}
	);
	return result;
}
