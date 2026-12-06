import type { Finding } from './types';

/** The structured findings a review stage reported. Blocking is spelled out, not only coloured. */
export function Findings({ findings }: { findings: Finding[] }) {
  return (
    <ul className="findings" aria-label="Review findings">
      {findings.map((finding, index) => (
        <li key={index} className={`finding${finding.blocking ? ' finding-blocking' : ''}`}>
          <span className="finding-head">
            <span className="finding-category">{finding.category.replaceAll('_', ' ')}</span>
            <span className="finding-flag">{finding.blocking ? 'blocking' : 'suggestion'}</span>
          </span>
          <span className="finding-rule">{finding.rule}</span>
          {finding.paths?.length ? (
            <span className="finding-paths">
              {finding.paths.map((path) => (
                <code key={path}>{path}</code>
              ))}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
