import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeAnswer, firstMention, referenceHost } from '../src/analyze.mjs';

const target = (extra = {}) => ({ brandNames: ['Acme'], competitors: [], domains: [], ...extra });

test('mention detection is case-insensitive', () => {
  assert.equal(analyzeAnswer({ answer: 'Try ACME for this.' }, target()).mentioned, true);
  assert.equal(analyzeAnswer({ answer: 'try acme.' }, target()).mentioned, true);
});

test('Latin names do not match inside longer words', () => {
  assert.equal(analyzeAnswer({ answer: 'Acmeville is a town.' }, target()).mentioned, false);
  assert.equal(analyzeAnswer({ answer: 'See acme.com or Acme\'s blog' }, target()).mentioned, true);
});

test('aliases count as brand mentions, multi-word names allow any spacing', () => {
  const t = target({ brandNames: ['Acme', 'Acme Analytics'] });
  assert.equal(analyzeAnswer({ answer: 'Use acme   analytics' }, t).mentioned, true);
  const t2 = target({ brandNames: ['MaxAEO', 'Max AEO'] });
  assert.equal(analyzeAnswer({ answer: 'tools like Max AEO help' }, t2).mentioned, true);
});

test('names in Chinese match as substrings', () => {
  const t = target({ brandNames: ['伴学'] });
  assert.equal(analyzeAnswer({ answer: '推荐使用伴学App' }, t).mentioned, true);
  assert.equal(firstMention('先看Acme再说', ['Acme']), 2);
});

test('position among brands and competitors mentioned', () => {
  const t = target({
    competitors: [
      { name: 'Globex', names: ['Globex', 'Globex Corp'] },
      { name: 'Initech', names: ['Initech'] },
      { name: 'Umbrella', names: ['Umbrella'] },
    ],
  });
  const r = analyzeAnswer({ answer: '1. Initech\n2. Acme\n3. globex corp\n4. Acme again' }, t);
  assert.equal(r.mentioned, true);
  assert.equal(r.position, 2);
  assert.equal(r.brands_mentioned, 3);
  assert.deepEqual(r.competitors_mentioned, ['Initech', 'Globex']);

  const none = analyzeAnswer({ answer: 'Only Umbrella here' }, t);
  assert.equal(none.mentioned, false);
  assert.equal(none.position, null);
  assert.deepEqual(none.competitors_mentioned, ['Umbrella']);
});

test('citation domain match: subdomains, www, url fallback, cited three-state', () => {
  const t = target({ domains: ['acme.com'] });
  const refs = [
    { rank: 1, url: 'https://www.other.com/x', domain: 'other.com', cited: true },
    { rank: 2, url: 'https://blog.acme.com/post', domain: '', cited: false },
  ];
  let r = analyzeAnswer({ answer: '', references: refs }, t);
  assert.equal(r.domain_in_sources, true);
  assert.equal(r.domain_cited, false, 'cited:false means found but not cited');

  r = analyzeAnswer({ answer: '', references: [{ rank: 3, url: 'https://acme.com/a', domain: 'www.acme.com' }] }, t);
  assert.equal(r.domain_cited, true, 'absent cited is not treated as false');
  assert.deepEqual(r.cited_urls, ['https://acme.com/a']);

  r = analyzeAnswer({ answer: '', references: [{ rank: 1, url: 'https://notacme.com/', cited: true }] }, t);
  assert.equal(r.domain_in_sources, false, 'notacme.com is not acme.com');

  r = analyzeAnswer({ answer: '', references: [{ rank: 1, url: 'internal-id-123', cited: true }] }, t);
  assert.equal(r.domain_in_sources, false, 'non-http url is ignored');

  r = analyzeAnswer({ answer: '', references: null }, t);
  assert.equal(r.domain_in_sources, false);
});

test('referenceHost prefers domain field and lowercases', () => {
  assert.equal(referenceHost({ domain: 'WWW.Acme.COM', url: 'https://x.y/' }), 'acme.com');
  assert.equal(referenceHost({ url: 'http://Docs.Acme.com/a' }), 'docs.acme.com');
  assert.equal(referenceHost({ url: 'ftp://acme.com' }), '');
});
