import { describe, it, expect } from 'vitest';
import {
  renderEmailTextMerge,
  renderEmailHtmlMerge,
  sanitizeEmailHeaderValue,
  sanitizeSingleLine,
  wrapEmailHtml,
  renderEmailTemplate,
} from '@/lib/email/template-renderer';

describe('TASK-0097: Dual-Mode Email Renderer & Merge Engine (AC-1, AC-2)', () => {
  describe('AC-1: renderEmailTextMerge & sanitizeEmailHeaderValue', () => {
    it('AC-1: renders Emma & Liam without HTML entity escaping in subject and text/plain and strips CRLF header injection', () => {
      const mergeData = {
        client: { name: 'Emma & Liam' },
        project: {
          title: 'Summer\r\nBcc: evil@example.com',
          stage: 'Booked',
        },
        questionnaire: {
          title: "Bride & Groom's Timeline",
          due_date: '2026-08-01',
        },
      };

      const subjectResult = renderEmailTextMerge(
        '{{client.name}} — {{project.title}} ({{project.stage}})',
        mergeData,
      );
      const safeSubject = sanitizeEmailHeaderValue(subjectResult.renderedText, 200);

      expect(safeSubject).toBe('Emma & Liam — Summer Bcc: evil@example.com (Booked)');
      expect(safeSubject).not.toContain('&amp;');
      expect(safeSubject).not.toContain('&#39;');
      expect(safeSubject).not.toMatch(/[\r\n\x00]/);

      const bodyResult = renderEmailTextMerge(
        'Hello {{client.name}},\n\nPlease complete {{questionnaire.title}} by {{questionnaire.due_date}}.\nUnknown: {{unknown.foo}} | Proto: {{client.__proto__}} | Ctor: {{constructor.prototype}}',
        mergeData,
      );

      expect(bodyResult.renderedText).toContain('Hello Emma & Liam,');
      expect(bodyResult.renderedText).toContain(
        "Please complete Bride & Groom's Timeline by 2026-08-01.",
      );
      expect(bodyResult.renderedText).not.toContain('&amp;');
      expect(bodyResult.renderedText).not.toContain('&#39;');
      expect(bodyResult.renderedText).toContain('Unknown:  | Proto:  | Ctor: ');
      expect(bodyResult.unmappedTokens).toEqual([
        'unknown.foo',
        'client.__proto__',
        'constructor.prototype',
      ]);
    });

    it('AC-1: flags unmapped tokens on author preview when keepUnmappedTokens is true without leaking prototype properties', () => {
      const polluted = JSON.parse(
        '{"client":{"name":"A & B","__proto__":{"polluted":"YES"}}}',
      ) as Record<string, unknown>;
      const result = renderEmailTextMerge(
        'Hi {{client.name}}, {{client.__proto__}}, {{__proto__.polluted}}, {{toString}}, {{missing.token}}',
        polluted,
        { keepUnmappedTokens: true },
      );

      expect(result.renderedText).toContain('Hi A & B');
      expect(result.renderedText).toContain('{{client.__proto__}}');
      expect(result.renderedText).toContain('{{__proto__.polluted}}');
      expect(result.renderedText).toContain('{{toString}}');
      expect(result.renderedText).toContain('{{missing.token}}');
      expect(result.renderedText).not.toContain('YES');
      expect(result.unmappedTokens).toEqual([
        'client.__proto__',
        '__proto__.polluted',
        'toString',
        'missing.token',
      ]);
    });

    it('AC-1: sanitizeEmailHeaderValue collapses whitespace, strips control chars, and enforces maxLength', () => {
      expect(sanitizeEmailHeaderValue(null)).toBe('');
      expect(sanitizeEmailHeaderValue(undefined)).toBe('');
      expect(sanitizeEmailHeaderValue('  Hello\r\n\x00\tWorld   Test  ', 15)).toBe(
        'Hello World Tes',
      );
      expect(sanitizeEmailHeaderValue('Short', 200)).toBe('Short');
      expect(sanitizeSingleLine(null, 'Fallback')).toBe('Fallback');
      expect(sanitizeSingleLine('   ', 'Fallback')).toBe('Fallback');
      expect(sanitizeSingleLine('Line 1\r\nLine 2\x00', 'Fallback')).toBe('Line 1 Line 2');
    });

    it('AC-1: handles flat keys, numeric/boolean/object values, null/undefined data, and whitespace in tokens safely', () => {
      const resEmpty = renderEmailTextMerge('Hi {{client.name}}', null);
      expect(resEmpty.renderedText).toBe('Hi ');
      expect(resEmpty.unmappedTokens).toEqual(['client.name']);

      const resFlat = renderEmailTextMerge(
        'Count: {{ project.price }} | Active: {{project.stage}} | Empty: {{client.company}} | Obj: {{project.notes}}',
        {
          'project.price': 1200,
          'project.stage': true,
          'client.company': '',
          'project.notes': ['not-scalar'],
          __proto__: 'bad',
          constructor: { prototype: 'bad' },
          client: { constructor: 'bad', prototype: 'bad' },
        },
      );
      expect(resFlat.renderedText).toBe('Count: 1200 | Active: true | Empty:  | Obj: ');
      expect(resFlat.evaluatedValues['project.price']).toBe('1200');
      expect(resFlat.evaluatedValues['project.stage']).toBe('true');
      expect(resFlat.evaluatedValues['client.company']).toBe('');
      expect(resFlat.evaluatedValues['project.notes']).toBe('');

      const previewMissingEmpty = renderEmailTextMerge(
        'Empty: {{client.company}} | Missing: {{client.name}}',
        { client: { company: null } },
        { keepUnmappedTokens: true },
      );
      expect(previewMissingEmpty.renderedText).toBe(
        'Empty: {{client.company}} | Missing: {{client.name}}',
      );
    });
  });

  describe('AC-2: renderEmailHtmlMerge tracking-free Markdown-to-HTML', () => {
    it('AC-2: renders semantic HTML with escaped entities, valid https links, neutralized javascript links, and zero img/script tags', () => {
      const markdown = [
        '**Hello {{client.name}}**',
        '',
        'Your *session* is on {{shoot.date}}.',
        'Second line in same paragraph.',
        '',
        '- Bring rings',
        '- Arrive 10 minutes early',
        '',
        '[Portal](https://studio.example/p)',
        '[HTTP](http://studio.example/info_(de))',
        '',
        '<script>alert(1)</script>',
        '',
        '<img src="https://tracker.example/px.gif">',
        '',
        '[bad](javascript:alert(1))',
        '[empty]()',
        '[data](data:text/html,<script>alert(1)</script>)',
      ].join('\n');

      const result = renderEmailHtmlMerge(
        markdown,
        {
          client: { name: 'Emma & Liam' },
          shoot: { date: '2026-09-12' },
        },
        {
          locale: 'en',
          subject: 'Session Info & Details',
          studioName: 'Lumière & Co',
          footer: 'Automated studio notification',
        },
      );

      expect(result.renderedHtml).toContain('<!DOCTYPE html>');
      expect(result.renderedHtml).toContain('lang="en"');
      expect(result.renderedHtml).toContain('<strong>Hello Emma &amp; Liam</strong>');
      expect(result.renderedHtml).toContain('<em>session</em>');
      expect(result.renderedHtml).toContain('<br>');
      expect(result.renderedHtml).toContain('<ul ');
      expect(result.renderedHtml).toContain('<li ');
      expect(result.renderedHtml).toContain('Bring rings</li>');
      expect(result.renderedHtml).toContain('<a href="https://studio.example/p"');
      expect(result.renderedHtml).toContain('<a href="http://studio.example/info_(de)"');
      expect(result.renderedHtml).toContain('>Portal</a>');

      // Zero raw HTML tags / zero tracking
      expect(result.renderedHtml).not.toContain('<img');
      expect(result.renderedHtml).not.toContain('<script');
      expect(result.renderedHtml).not.toContain('javascript:');
      expect(result.renderedHtml).not.toContain('data:text/html');
      expect(result.renderedHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(result.renderedHtml).toContain(
        '&lt;img src=&quot;https://tracker.example/px.gif&quot;&gt;',
      );

      // Unsafe links rejected to plain text
      expect(result.renderedHtml).toContain('bad');
      expect(result.renderedHtml).toContain('data');
    });

    it('AC-2: handles malformed/unclosed Markdown syntax, empty bodies, and max inline depth cleanly', () => {
      const edgeMarkdown = [
        '**** **unclosed bold *and italic*',
        '',
        '** *unclosed italic',
        '',
        '[unclosed bracket and [label](unclosed paren and [plain]',
        '',
        '**a *b **c *d **e** d* c** b* a**',
      ].join('\n');

      const res = renderEmailHtmlMerge(edgeMarkdown, {});
      expect(res.renderedHtml).toContain('<em>and italic</em>');
      expect(res.renderedHtml).toContain('unclosed bracket');
      expect(res.renderedHtml).toContain('<strong>a ');

      const emptyRes = renderEmailHtmlMerge('   \n  ', {});
      expect(emptyRes.bodyHtml).toBe('');
      expect(emptyRes.renderedHtml).toContain('<!DOCTYPE html>');
    });

    it('AC-2: prevents merged client PII containing Markdown or HTML from injecting tags or links', () => {
      const result = renderEmailHtmlMerge(
        'Hello {{client.name}}',
        {
          client: {
            name: '[phish](https://evil.example) **bold** <script>xss</script>',
          },
        },
        { locale: 'de', studioName: 'Studio' },
      );

      expect(result.renderedHtml).not.toContain('<a ');
      expect(result.renderedHtml).not.toContain('<strong>');
      expect(result.renderedHtml).not.toContain('<script>');
      expect(result.renderedHtml).toContain('&lt;script&gt;xss&lt;/script&gt;');
    });

    it('AC-2: handles adversarial ReDoS-like inputs in linear time without crashing', () => {
      const adversarialMarkdown = '['.repeat(5000) + '*'.repeat(5000) + '](' + 'a'.repeat(5000);
      const start = Date.now();
      const result = renderEmailHtmlMerge(adversarialMarkdown, {});
      const elapsedMs = Date.now() - start;

      expect(elapsedMs).toBeLessThan(500);
      expect(result.renderedHtml).toContain('<!DOCTYPE html>');
    });

    it('I1-S01 regression: handles pathological unclosed merge-token and Markdown inputs up to 20,000 chars in linear time', () => {
      const unclosedSpaces = '{{' + ' '.repeat(20000);
      const repeatedOpenTokens = '{{   '.repeat(5000);
      const unclosedBoldSpaces = '**' + ' '.repeat(20000);
      const unclosedBracketChars = '[' + 'a'.repeat(20000);

      const start = Date.now();
      const textSpaces = renderEmailTextMerge(unclosedSpaces, { client: { name: 'Emma & Liam' } });
      const textRepeated = renderEmailTextMerge(repeatedOpenTokens, {
        client: { name: 'Emma & Liam' },
      });
      const htmlSpaces = renderEmailHtmlMerge(unclosedSpaces, {});
      const htmlRepeated = renderEmailHtmlMerge(repeatedOpenTokens, {});
      const htmlBold = renderEmailHtmlMerge(unclosedBoldSpaces, {});
      const htmlBracket = renderEmailHtmlMerge(unclosedBracketChars, {});
      const elapsedMs = Date.now() - start;

      expect(elapsedMs).toBeLessThan(500);
      expect(textSpaces.renderedText).toBe(unclosedSpaces);
      expect(textSpaces.unmappedTokens).toEqual([]);
      expect(textRepeated.renderedText).toBe(repeatedOpenTokens);
      expect(textRepeated.unmappedTokens).toEqual([]);
      expect(htmlSpaces.bodyHtml).toContain(unclosedSpaces);
      expect(htmlRepeated.bodyHtml).toContain('{{');
      expect(htmlBold.bodyHtml).toContain('**');
      expect(htmlBracket.bodyHtml).toContain(unclosedBracketChars);
    });

    it('AC-2: wrapEmailHtml and renderEmailTemplate support includeHtmlPart true/false and unmapped token tracking', () => {
      const wrapped = wrapEmailHtml({
        locale: 'de',
        subject: 'Betreff & Test',
        studioName: 'Fotostudio',
        bodyHtml: '<p>Hallo</p>',
        footer: 'Hinweis',
      });
      expect(wrapped).toContain('lang="de"');
      expect(wrapped).toContain('<title>Betreff &amp; Test</title>');
      expect(wrapped).toContain('Hinweis');

      const withoutHtml = renderEmailTemplate({
        subjectTemplate: 'Hello {{client.name}}',
        bodyTemplate: '**Hi {{client.name}}**',
        data: { client: { name: 'Emma & Liam' } },
        includeHtmlPart: false,
        locale: 'en',
      });
      expect(withoutHtml.subject).toBe('Hello Emma & Liam');
      expect(withoutHtml.text).toBe('**Hi Emma & Liam**');
      expect(withoutHtml.html).toBeUndefined();

      const withHtmlAndUnmapped = renderEmailTemplate({
        subjectTemplate: 'Hello {{unknown.subj}}',
        bodyTemplate: 'Body {{unknown.body}}',
        data: {},
        includeHtmlPart: true,
        keepUnmappedTokens: true,
      });
      expect(withHtmlAndUnmapped.html).toContain('Body {{unknown.body}}');
      expect(withHtmlAndUnmapped.unmappedTokens).toEqual(['unknown.subj', 'unknown.body']);
    });
  });
});
