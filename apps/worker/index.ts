import { claimArticle, getArticle, failArticle, recoverJobs, settings, nextUnsummarized, nextWithoutThumbnail, patchArticle } from '@redread/core/db';
import { updateThumbnail } from '@redread/core/thumbnail';
import { processArticle, summarizeArticle } from '@redread/core/pipeline';

recoverJobs();
const initial = settings();
console.log(`redread worker ready: ${initial.articleConcurrency} articles, ${initial.llmConcurrency} LLM / ${initial.ttsConcurrency} TTS requests globally (one worker process supported)`);
let stopping = false;
process.on('SIGTERM', () => { stopping = true; });
process.on('SIGINT', () => { stopping = true; });
// Library card teasers, one at a time and newest first. Also fills in older
// articles. Failures are retried after the next worker restart.
const summaryFailures = new Set<string>();
const summaries = (async () => {
  while (!stopping) {
    const s = settings();
    const article = s.llmModel ? nextUnsummarized(summaryFailures) : undefined;
    if (!article) { await new Promise(resolve => setTimeout(resolve, 2000)); continue; }
    try {
      const summary = await summarizeArticle(s, article.original, undefined, article.language);
      if (getArticle(article.id)?.summary === '') patchArticle(article.id, {summary});
    } catch (error) {
      summaryFailures.add(article.id);
      console.error('Summary failed:', article.id, error instanceof Error ? error.message : error);
    }
  }
})();
// Library card images from the pages' preview images, newest first, including
// older articles. Failures are retried after the next worker restart.
const thumbnailFailures = new Set<string>();
const thumbnails = (async () => {
  while (!stopping) {
    const article = nextWithoutThumbnail(thumbnailFailures);
    if (!article) { await new Promise(resolve => setTimeout(resolve, 2000)); continue; }
    try { await updateThumbnail(article); }
    catch (error) {
      thumbnailFailures.add(article.id);
      console.error('Thumbnail failed:', article.id, error instanceof Error ? error.message : error);
    }
  }
})();
const active = new Set<Promise<void>>();
while (!stopping) {
  while (!stopping && active.size < settings().articleConcurrency) {
    const article = claimArticle();
    if (!article) break;
    const job = (async () => {
      const controller = new AbortController();
      const checkCancellation = () => {
        if (getArticle(article.id)?.status === 'cancelling') controller.abort();
      };
      const cancellation = setInterval(checkCancellation, 100);
      try { checkCancellation(); await processArticle(article, controller.signal); }
      catch (error) {
        // Never persist upstream response bodies or headers: they can contain credentials.
        const message = error instanceof Error ? error.message : 'Processing failed.';
        failArticle(article.id, message.slice(0,1000));
        if (getArticle(article.id)?.status === 'failed') console.error('Article failed:', article.id);
      } finally { clearInterval(cancellation); }
    })();
    active.add(job);
    void job.then(() => active.delete(job));
  }
  await new Promise(resolve => setTimeout(resolve, 250));
}
await Promise.all([...active, summaries, thumbnails]);
