import { describe, expect, it } from 'vitest';
import { renderMarkdown } from './ai-markdown';

describe('renderMarkdown', () => {
  it.each([
    'The tool is written in C# by a small team',
    'Issue ## 4 and F# are not headings',
    'See item # 12 in the list',
  ])('leaves a # inside a sentence alone: %s', (text) => expect(renderMarkdown(text)).toBe(text));

  it.each([['# One', 'h2'], ['## Two', 'h3'], ['### Three', 'h4'], ['#### Four', 'h4']])('%s is a heading', (text, tag) => {
    expect(renderMarkdown(`before\n${text}\nafter`)).toMatch(new RegExp(`before<br /><${tag} [^>]*>${text.replace(/^#+ /, '')}</${tag}><br />after`));
  });

  it('keeps C# inside a heading', () => expect(renderMarkdown('## Built in C# by us')).toMatch(/>Built in C# by us<\/h3>$/));

  it('escapes HTML', () => expect(renderMarkdown('# <img src=x onerror=1>')).not.toContain('<img'));
});
