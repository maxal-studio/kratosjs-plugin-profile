import fs from 'fs';
import path from 'path';
import { createRequire } from 'module';
import { describe, expect, it } from 'vitest';

/**
 * The admin panel ships a prebuilt stylesheet that Tailwind built from kratosjs-react's own
 * code: it never scans this plugin. A utility class used here and nowhere in the panel has
 * no CSS, and the UI silently loses that style. Every class must exist in the stylesheet
 * (or be one of core's `.k-*` contract classes).
 */
const require = createRequire(import.meta.url);
const sheet = fs.readFileSync(require.resolve('@maxal_studio/kratosjs-react/styles.css'), 'utf8');
const escape = (cls: string) => cls.replace(/[:./[\]%()#,!=]/g, (c) => `\\${c}`);

describe('client styles', () => {
	const dir = path.dirname(new URL(import.meta.url).pathname);
	for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.tsx') && !f.endsWith('.test.tsx'))) {
		it(`${file} uses only classes the panel stylesheet has`, () => {
			const source = fs.readFileSync(path.join(dir, file), 'utf8');
			const literals = [
				...[...source.matchAll(/className=(?:"([^"]+)"|\{'([^']+)'|\? '([^']+)' : '([^']+)')/g)].flatMap((m) =>
					m.slice(1).filter(Boolean),
				),
				// Every string inside className={cn(...)} (base classes, `cond && '...'`, ternaries)
				...[...source.matchAll(/className=\{cn\(([\s\S]*?)\)\}/g)].flatMap((m) =>
					[...m[1].matchAll(/'([^']*)'/g)].map((l) => l[1]),
				),
			];
			const classes = literals
				.flatMap((l) => l.split(/\s+/))
				.filter((c) => c && !c.startsWith('k-'));
			const missing = [...new Set(classes)].filter((c) => !sheet.includes(`.${escape(c)}`));
			expect(missing).toEqual([]);
		});
	}
});
