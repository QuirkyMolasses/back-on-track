import { z } from 'zod';
import { parseFeed, validFeedUrl } from '../../../packages/ilias/src/feed';
import { identifyLink, KIT_ORIGIN } from '../../../packages/ilias/src/index';
import { unseal } from '../../../packages/push/src/index';
import { syncBatchSchema } from '../../../packages/domain/src/index';
import { applyBatch } from './sync';
import { adminClient, result, ensure, type Env } from './env';
const feedSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  course_source_id: z.string(),
  url_ciphertext: z.string(),
  etag: z.string().nullable(),
  last_modified: z.string().nullable(),
  failures: z.number(),
  last_error: z.string().nullable(),
});
export async function pollFeeds(env: Env, fetcher: typeof fetch = fetch) {
  if (!env.SOURCE_ENCRYPTION_KEY) return;
  const db = adminClient(env);
  const feeds = z
    .array(feedSchema)
    .parse(result(await db.rpc('claim_feed_jobs')));
  for (const source of feeds) {
    const now = new Date().toISOString();
    let serverRetryMs = 0;
    try {
      const url = await unseal(
        source.url_ciphertext,
        env.SOURCE_ENCRYPTION_KEY,
      );
      if (!validFeedUrl(url)) throw new Error('Unsupported source');
      const headers: Record<string, string> = {
        Accept: 'application/rss+xml, application/atom+xml, application/xml',
      };
      if (source.etag) headers['If-None-Match'] = source.etag;
      if (source.last_modified)
        headers['If-Modified-Since'] = source.last_modified;
      const response = await fetcher(url, {
        headers,
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 304) {
        ensure(
          await db
            .from('ilias_feed_sources')
            .update({
              last_checked_at: now,
              last_success_at: now,
              last_error: source.last_error,
              failures: 0,
              next_check_at: new Date(Date.now() + 3600000).toISOString(),
              lease_until: null,
            })
            .eq('id', source.id),
        );
        continue;
      }
      if (!response.ok) {
        const value = response.headers.get('Retry-After');
        if (value) {
          const seconds = Number(value);
          serverRetryMs = Math.min(
            86400000,
            Math.max(
              0,
              Number.isFinite(seconds)
                ? seconds * 1000
                : Date.parse(value) - Date.now(),
            ),
          );
        }
        throw new Error(
          [401, 403].includes(response.status)
            ? 'Feed-Zugriff abgelaufen.'
            : response.status === 429
              ? 'Feed begrenzt Anfragen.'
              : 'Feed nicht erreichbar.',
        );
      }
      const reader = response.body?.getReader();
      if (!reader) throw new Error('Leerer Feed');
      const chunks: Uint8Array[] = [];
      let length = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        length += value.length;
        if (length > 1_000_000) {
          await reader.cancel();
          throw new Error('Feed zu groß');
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(length);
      let at = 0;
      for (const c of chunks) {
        bytes.set(c, at);
        at += c.length;
      }
      const entries = parseFeed(new TextDecoder().decode(bytes));
      const course = z
        .object({ title: z.string(), url: z.string(), available: z.boolean() })
        .parse(
          result(
            await db
              .from('ilias_courses')
              .select('title,url,available')
              .eq('user_id', source.user_id)
              .eq('source_id', source.course_source_id)
              .single(),
          ),
        );
      let supportedEntries = 0;
      if (course.available) {
        const docs = entries.flatMap((entry) => {
          const identity = identifyLink(entry.url, KIT_ORIGIN);
          if (
            !identity ||
            !['file', 'lm', 'sahs', 'htlm', 'tst'].includes(identity.type)
          )
            return [];
          return [
            {
              id: identity.id,
              title: entry.title,
              url: identity.url,
              objectType: identity.type,
              objectId: null,
              documentId: null,
              folderPath: [],
              format: entry.title.match(/\.([a-z0-9]{2,8})$/i)?.[1] ?? null,
              description: '',
              uploadedOn: null,
              modifiedOn: null,
              detectedAt: now,
            },
          ];
        });
        supportedEntries = docs.length;
        // Feed publication dates are news timestamps, never original file upload dates.
        await applyBatch(
          db,
          source.user_id,
          syncBatchSchema.parse({
            version: 2,
            sourceKey: `feed:${source.id}`,
            checkedAt: now,
            courses: [
              {
                id: source.course_source_id,
                title: course.title,
                url: course.url,
                complete: true,
                inventoryComplete: false,
                documents: docs,
                warnings: [
                  'Feed-Publikationszeiten sind keine verifizierten Upload-Zeiten.',
                ],
              },
            ],
          }),
        );
      }
      ensure(
        await db
          .from('ilias_feed_sources')
          .update({
            last_checked_at: now,
            last_success_at: now,
            last_error: supportedEntries
              ? null
              : 'Feed gelesen, aber keine auswertbaren Materiallinks gefunden. Material-Abdeckung nicht bestätigt.',
            failures: 0,
            etag: response.headers.get('etag'),
            last_modified: response.headers.get('last-modified'),
            next_check_at: new Date(Date.now() + 3600000).toISOString(),
            lease_until: null,
          })
          .eq('id', source.id),
      );
    } catch {
      ensure(
        await db
          .from('ilias_feed_sources')
          .update({
            last_checked_at: now,
            last_error:
              'Feed nicht erfolgreich gelesen. URL, Freigabe und KIT-Erreichbarkeit prüfen.',
            failures: source.failures + 1,
            next_check_at: new Date(
              Date.now() +
                Math.max(
                  serverRetryMs,
                  Math.min(
                    86400000,
                    3600000 * 2 ** Math.min(source.failures, 5),
                  ),
                ),
            ).toISOString(),
            lease_until: null,
          })
          .eq('id', source.id),
      );
    }
  }
}
