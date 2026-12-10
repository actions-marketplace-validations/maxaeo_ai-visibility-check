// Finds brand mentions and cited domains in one AI answer.

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Case-insensitive. Latin names must not be part of a longer word ("Acme" does not match "Acmeville").
// Names in scripts without spaces (Chinese, Japanese) match as plain substrings.
export function nameRegex(name) {
  const body = escapeRegex(name.trim()).replace(/\s+/g, '\\s+');
  const pre = /^[A-Za-z0-9]/.test(name.trim()) ? '(?<![A-Za-z0-9])' : '';
  const post = /[A-Za-z0-9]$/.test(name.trim()) ? '(?![A-Za-z0-9])' : '';
  return new RegExp(pre + body + post, 'i');
}

// Index of the earliest match of any of the names, or -1.
export function firstMention(text, names) {
  let best = -1;
  for (const name of names) {
    const m = nameRegex(name).exec(text);
    if (m && (best === -1 || m.index < best)) best = m.index;
  }
  return best;
}

export function referenceHost(ref) {
  let host = String(ref?.domain || '').trim().toLowerCase();
  if (!host && isHttpUrl(ref?.url)) {
    try {
      host = new URL(ref.url).hostname.toLowerCase();
    } catch {
      host = '';
    }
  }
  return host.replace(/^www\./, '').replace(/\.$/, '');
}

export function isHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}

export function domainMatches(host, domain) {
  return host === domain || host.endsWith('.' + domain);
}

/**
 * @param {{answer: string, references: object[]}} result
 * @param {{brandNames: string[], competitors: {name: string, names: string[]}[], domains: string[]}} target
 */
export function analyzeAnswer({ answer, references }, { brandNames, competitors, domains }) {
  const text = String(answer || '');
  const brandAt = firstMention(text, brandNames);
  const mentionedCompetitors = competitors
    .map((c) => ({ name: c.name, at: firstMention(text, c.names) }))
    .filter((c) => c.at >= 0);

  let position = null;
  let brandsMentioned = mentionedCompetitors.length;
  if (brandAt >= 0) {
    brandsMentioned += 1;
    position = 1 + mentionedCompetitors.filter((c) => c.at < brandAt).length;
  }

  const refs = Array.isArray(references) ? references : [];
  const matching = domains.length
    ? refs.filter((r) => {
        const host = referenceHost(r);
        return host && domains.some((d) => domainMatches(host, d));
      })
    : [];
  // cited is three-state: true, false, or absent (platform does not tell). Only false means "not cited".
  const cited = matching.filter((r) => r.cited !== false);

  return {
    mentioned: brandAt >= 0,
    position,
    brands_mentioned: brandsMentioned,
    competitors_mentioned: mentionedCompetitors.sort((a, b) => a.at - b.at).map((c) => c.name),
    domain_cited: cited.length > 0,
    domain_in_sources: matching.length > 0,
    cited_urls: cited.map((r) => r.url).filter(isHttpUrl),
  };
}
