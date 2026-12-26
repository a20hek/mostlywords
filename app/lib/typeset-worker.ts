import { parentPort } from 'node:worker_threads';
import { ExtractError } from './article';
import { parsePage, parseSubstack } from './parse';
import type { Job, Reply } from './typeset';

parentPort?.on('message', (job: Job) => {
	let reply: Reply;
	try {
		const url = new URL(job.url);
		reply = { article: 'post' in job ? parseSubstack(job.post, url) : parsePage(job.html, url) };
	} catch (error) {
		reply = { message: error instanceof ExtractError ? error.message : undefined };
	}
	parentPort?.postMessage(reply);
});
