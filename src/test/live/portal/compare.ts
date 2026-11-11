// Shared by the portal runner (no `vscode`, no Node): how a portal-made sample's exports
// differ from its API twin's, for the run's report.
import { type CapturedFixture } from '../fixtures/module';

type Members = CapturedFixture['members'];

export interface MemberDifference {
  /** `py`, `ipynb`, an environment part's path… */
  member: string;
  /** Same, in one only, or different. */
  status: 'same' | 'portal only' | 'API only' | 'different';
  /** For `different`: the lines that differ, and the first of them on each side (1-based). */
  differentLines?: number;
  first?: { line: number; portal: string; api: string };
}

/** Each member as text; an environment's parts by path. */
function texts(members: Members): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(members)) {
    if (typeof value === 'string') {
      out.set(key, value);
    } else if (value) {
      for (const [p, t] of Object.entries(value)) {
        out.set(p, t);
      }
    }
  }
  return out;
}

/**
 * An `.ipynb` laid out one key per line (it's exported on one line), so the differences are
 * readable; any other text as it is.
 */
function lines(member: string, text: string): string[] {
  if (member === 'ipynb') {
    try {
      return JSON.stringify(JSON.parse(text), undefined, 1).split('\n');
    } catch {
      // Not JSON: as it is.
    }
  }
  return text.split('\n');
}

/** How each member of the portal's sample differs from the API twin's. */
export function compareExports(portal: Members, api: Members): MemberDifference[] {
  const a = texts(portal);
  const b = texts(api);
  const members = [...new Set([...a.keys(), ...b.keys()])];
  return members.map((member): MemberDifference => {
    const p = a.get(member);
    const q = b.get(member);
    if (p === undefined) {
      return { member, status: 'API only' };
    }
    if (q === undefined) {
      return { member, status: 'portal only' };
    }
    if (p === q) {
      return { member, status: 'same' };
    }
    const pl = lines(member, p);
    const ql = lines(member, q);
    let differentLines = 0;
    let first: MemberDifference['first'];
    for (let i = 0; i < Math.max(pl.length, ql.length); i++) {
      if (pl[i] !== ql[i]) {
        differentLines++;
        first ??= { line: i + 1, portal: pl[i] ?? '(none)', api: ql[i] ?? '(none)' };
      }
    }
    return { member, status: 'different', differentLines, first };
  });
}

/** The report's section for one sample. */
export function reportSection(portalName: string, apiName: string, differences: readonly MemberDifference[], kept: boolean): string {
  const rows = differences.map((d) => {
    const detail = d.first ? `${d.differentLines} lines differ; first, line ${d.first.line}: portal \`${d.first.portal.trim()}\`, API \`${d.first.api.trim()}\`` : '';
    return `| \`${d.member}\` | ${d.status} | ${detail.replace(/\|/g, '\\|')} |`;
  });
  return [
    `### ${portalName}`,
    '',
    `API twin: \`${apiName}\`${kept ? ' (kept as a fixture: its Git-format file differs)' : ''}.`,
    '',
    '| Member | Portal vs API | Details |',
    '| --- | --- | --- |',
    ...rows,
    '',
  ].join('\n');
}

/** Whether an API twin is kept as a fixture of its own: only when its Git-format file, or an environment part, differs. */
export function keepTwin(differences: readonly MemberDifference[]): boolean {
  return differences.some((d) => d.member !== 'ipynb' && d.status !== 'same');
}
