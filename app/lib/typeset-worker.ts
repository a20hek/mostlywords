import { parentPort } from 'node:worker_threads';
import { ExtractError } from './article';
import { parsePage, parseSubstack, parseXPost } from './parse';
import type { Job, Reply } from './typeset';

parentPort?.on('message', (job: Job) => {
	let reply: Reply;
	try {
		const url = new URL(job.url);
		if ('post' in job) reply = { article: parseSubstack(job.post, url) };
		else if ('xPost' in job) reply = { article: parseXPost(job.xPost, url) };
		else reply = { article: parsePage(job.html, url) };
	} catch (error) {
		reply = { message: error instanceof ExtractError ? error.message : undefined };
	}
	parentPort?.postMessage(reply);
});
